'use strict';

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ASSETS_PUBLIC_DIR = path.resolve(
  __dirname,
  '../android/app/src/main/assets/public'
);

const MANIFEST_FILENAME = 'android-webp-assets.json';
const CONCURRENCY = 8;

// Directories that are 100% unused at runtime and safe to exclude from the Android bundle.
// Note: public/ in the web repo is NEVER modified by this script.
const REMOVE_DIRS = ['images/thumbnails'];

// Legacy/web-only root files that Android WebView never loads locally.
const REMOVE_FILES = [
  'landing-hero.png',
  'landing-hero-dhaka.jpg',
  'landing-hero-optimized.png',
  'landing-hero.webp',
  'sitemap.xml',
  'robots.txt',
  'humans.txt',
  '404.html',
  'apple-touch-icon.png',
  'google8f6882c6e597e2ab.html',
  'wnssy3nao8tr32u02hcc65ek4q1qmt.html',
];

// Folders whose PNG/JPG assets should be converted to WebP inside android/app/src/main/assets/public/.
const CONVERT_DIRS = [
  { relDir: 'blog-images', maxWidth: 960, quality: 82, alphaQuality: 90 },
  { relDir: 'images/desi-breeds', maxWidth: 960, quality: 82, alphaQuality: 90 },
  { relDir: 'adopt', maxWidth: 960, quality: 82, alphaQuality: 90 },
];

// Individual root images to convert to WebP inside android/app/src/main/assets/public/.
const CONVERT_FILES = [
  { relPath: 'blog-hero.png', maxWidth: 1200, quality: 82, alphaQuality: 90 },
  { relPath: 'petbhai-logo.png', maxWidth: 512, quality: 90, alphaQuality: 100 },
];

function assertSafeTargetDir(dir) {
  const normalized = path.normalize(dir);
  const expectedSuffix = path.normalize(
    path.join('android', 'app', 'src', 'main', 'assets', 'public')
  );
  if (!normalized.endsWith(expectedSuffix)) {
    throw new Error(`Refusing to operate outside Android assets dir: ${normalized}`);
  }
  if (!fs.existsSync(normalized)) {
    throw new Error(
      `Android assets directory not found: ${normalized}. Run "npx cap sync" first.`
    );
  }
}

function getDirStats(dir) {
  let bytes = 0;
  let files = 0;
  if (!fs.existsSync(dir)) return { bytes, files };
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        files += 1;
        bytes += fs.statSync(full).size;
      }
    }
  }
  return { bytes, files };
}

function collectRasterImages(absDir, relPrefix) {
  const results = [];
  if (!fs.existsSync(absDir)) return results;
  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  for (const entry of entries) {
    const absPath = path.join(absDir, entry.name);
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectRasterImages(absPath, relPath));
    } else if (entry.isFile() && /\.(png|jpe?g)$/i.test(entry.name)) {
      results.push({ absPath, relPath });
    }
  }
  return results;
}

async function runPool(items, concurrency, worker) {
  let index = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index++];
      await worker(current);
    }
  });
  await Promise.all(runners);
}

function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function main() {
  const startMs = Date.now();
  assertSafeTargetDir(ASSETS_PUBLIC_DIR);

  const beforeStats = getDirStats(ASSETS_PUBLIC_DIR);
  console.log(
    `[optimize-android-assets] Starting: ${beforeStats.files} files (${formatMB(beforeStats.bytes)})`
  );

  // 1. Remove unused directories
  let removedFilesCount = 0;
  let removedBytes = 0;
  for (const relDir of REMOVE_DIRS) {
    const absDir = path.join(ASSETS_PUBLIC_DIR, relDir);
    if (fs.existsSync(absDir)) {
      const stats = getDirStats(absDir);
      fs.rmSync(absDir, { recursive: true, force: true });
      removedFilesCount += stats.files;
      removedBytes += stats.bytes;
      console.log(
        `[optimize-android-assets] Removed unused dir "${relDir}": ${stats.files} files (${formatMB(stats.bytes)})`
      );
    }
  }

  // 2. Remove unused/web-only root files
  for (const relFile of REMOVE_FILES) {
    const absFile = path.join(ASSETS_PUBLIC_DIR, relFile);
    if (fs.existsSync(absFile)) {
      const size = fs.statSync(absFile).size;
      fs.unlinkSync(absFile);
      removedFilesCount += 1;
      removedBytes += size;
    }
  }

  // 3. Build conversion job list
  const jobs = [];
  for (const cfg of CONVERT_DIRS) {
    const absDir = path.join(ASSETS_PUBLIC_DIR, cfg.relDir);
    const files = collectRasterImages(absDir, cfg.relDir);
    for (const file of files) {
      jobs.push({
        absPath: file.absPath,
        relPath: file.relPath.replace(/\\/g, '/'),
        maxWidth: cfg.maxWidth,
        quality: cfg.quality,
        alphaQuality: cfg.alphaQuality,
      });
    }
  }

  for (const cfg of CONVERT_FILES) {
    const absPath = path.join(ASSETS_PUBLIC_DIR, cfg.relPath);
    if (fs.existsSync(absPath)) {
      jobs.push({
        absPath,
        relPath: cfg.relPath.replace(/\\/g, '/'),
        maxWidth: cfg.maxWidth,
        quality: cfg.quality,
        alphaQuality: cfg.alphaQuality,
      });
    }
  }

  // 4. Convert PNG/JPG -> WebP safely (keep original if conversion fails or isn't smaller)
  const convertedWebpPaths = [];
  let convertedCount = 0;
  let originalBytes = 0;
  let webpBytes = 0;
  let skippedCount = 0;

  await runPool(jobs, CONCURRENCY, async (job) => {
    const srcSize = fs.statSync(job.absPath).size;
    const destAbsPath = job.absPath.replace(/\.(png|jpe?g)$/i, '.webp');
    const destRelPath = job.relPath.replace(/\.(png|jpe?g)$/i, '.webp');

    try {
      await sharp(job.absPath)
        .rotate()
        .resize({ width: job.maxWidth, withoutEnlargement: true })
        .webp({
          quality: job.quality,
          alphaQuality: job.alphaQuality,
          effort: 5,
        })
        .toFile(destAbsPath);

      const destSize = fs.existsSync(destAbsPath) ? fs.statSync(destAbsPath).size : 0;
      if (destSize > 0 && destSize < srcSize) {
        fs.unlinkSync(job.absPath);
        convertedWebpPaths.push(destRelPath);
        convertedCount += 1;
        originalBytes += srcSize;
        webpBytes += destSize;
      } else {
        if (fs.existsSync(destAbsPath)) fs.unlinkSync(destAbsPath);
        skippedCount += 1;
      }
    } catch (err) {
      if (fs.existsSync(destAbsPath)) {
        try {
          fs.unlinkSync(destAbsPath);
        } catch {
          // ignore cleanup failure
        }
      }
      skippedCount += 1;
      console.warn(`[optimize-android-assets] Skipped ${job.relPath}: ${err.message}`);
    }
  });

  // 5. Write deterministic sorted manifest for O(1) lookup in MainActivity.java
  convertedWebpPaths.sort();
  const manifestPath = path.join(ASSETS_PUBLIC_DIR, MANIFEST_FILENAME);
  fs.writeFileSync(manifestPath, JSON.stringify(convertedWebpPaths), 'utf8');

  const afterStats = getDirStats(ASSETS_PUBLIC_DIR);
  const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);

  console.log(
    `[optimize-android-assets] Converted ${convertedCount} images: ${formatMB(originalBytes)} -> ${formatMB(webpBytes)} (skipped: ${skippedCount})`
  );
  console.log(
    `[optimize-android-assets] Removed ${removedFilesCount} unused files (${formatMB(removedBytes)})`
  );
  console.log(
    `[optimize-android-assets] Done in ${elapsedSec}s: ${afterStats.files} files (${formatMB(afterStats.bytes)}), saved ${formatMB(beforeStats.bytes - afterStats.bytes)}`
  );
}

main().catch((err) => {
  console.error('[optimize-android-assets] Failed:', err);
  process.exit(1);
});
