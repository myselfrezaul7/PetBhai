package com.petbhai.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final String WEBP_MANIFEST_ASSET = "public/android-webp-assets.json";
    private static final int LIGHT_BG_COLOR = Color.parseColor("#FDFBF7");
    private static final int DARK_BG_COLOR = Color.parseColor("#161514");
    private static final long SPLASH_FALLBACK_TIMEOUT_MS = 1500L;
    private final AtomicBoolean isAppReady = new AtomicBoolean(false);
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Runnable splashTimeoutRunnable = () -> isAppReady.set(true);
    private String pendingDeepLink = null;
    private boolean lastKeyboardVisible = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        SplashScreen splashScreen = SplashScreen.installSplashScreen(this);
        splashScreen.setKeepOnScreenCondition(() -> !isAppReady.get());
        mainHandler.postDelayed(splashTimeoutRunnable, SPLASH_FALLBACK_TIMEOUT_MS);

        Set<String> webpAssets = loadWebpAssetManifest();
        registerPlugin(NativeGoogleAuthPlugin.class);
        super.onCreate(savedInstanceState);

        // Transparently serve Android-optimized WebP assets & cleanly route external intents
        if (getBridge() != null) {
            getBridge().setWebViewClient(new WebpAssetBridgeWebViewClient(getBridge(), webpAssets));
        }

        // Match initial window & WebView surface color to app theme (prevents black/white flashes)
        boolean isNightMode =
            (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES;
        applySystemTheme(isNightMode);

        // Observe IME visibility WITHOUT adding duplicate padding (Capacitor 8 SystemBars already handles
        // DecorView systemBars + IME insets) and WITHOUT consuming insets (preserves Chromium env() updates).
        View contentView = findViewById(android.R.id.content);
        if (contentView != null) {
            ViewCompat.setOnApplyWindowInsetsListener(contentView, (v, windowInsets) -> {
                boolean imeVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime());
                if (imeVisible != lastKeyboardVisible) {
                    lastKeyboardVisible = imeVisible;
                    notifyKeyboardVisibility(imeVisible);
                }
                return windowInsets;
            });
        }

        // Tune WebView for 120Hz smoothness & consistent layout scaling
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
            WebSettings settings = webView.getSettings();
            settings.setTextZoom(100);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
            settings.setMediaPlaybackRequiresUserGesture(false);
            webView.addJavascriptInterface(new DeepLinkBridge(), "PetBhaiNative");
        }

        handleDeepLinkIntent(getIntent(), false);

        // Handle Android hardware back button & predictive back gesture smoothly with React Router
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge() == null || getBridge().getWebView() == null) {
                    moveTaskToBack(true);
                    return;
                }
                WebView webView = getBridge().getWebView();
                webView.evaluateJavascript(
                    "(function(){ try { return typeof window.__petbhaiHandleBack === 'function' ? window.__petbhaiHandleBack() : 'default'; } catch(e) { return 'default'; } })()",
                    result -> {
                        if (result != null && result.contains("handled")) {
                            return;
                        }
                        if (result != null && result.contains("default") && webView.canGoBack()) {
                            webView.goBack();
                        } else {
                            moveTaskToBack(true);
                        }
                    }
                );
            }
        });
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleDeepLinkIntent(intent, true);
    }

    @Override
    public void onDestroy() {
        mainHandler.removeCallbacks(splashTimeoutRunnable);
        super.onDestroy();
    }

    private void handleDeepLinkIntent(Intent intent, boolean dispatchImmediately) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) {
            return;
        }
        Uri data = intent.getData();
        if (data == null) {
            return;
        }
        String host = data.getHost();
        if (host == null || (!"www.petbhai.com".equalsIgnoreCase(host) && !"petbhai.com".equalsIgnoreCase(host))) {
            return;
        }

        String path = data.getEncodedPath();
        if (path == null || path.isEmpty()) {
            path = "/";
        }
        String query = data.getEncodedQuery();
        String fragment = data.getEncodedFragment();
        StringBuilder routeBuilder = new StringBuilder(path);
        if (query != null && !query.isEmpty()) {
            routeBuilder.append('?').append(query);
        }
        if (fragment != null && !fragment.isEmpty()) {
            routeBuilder.append('#').append(fragment);
        }
        final String targetRoute = routeBuilder.toString();
        pendingDeepLink = targetRoute;

        if (dispatchImmediately && getBridge() != null && getBridge().getWebView() != null) {
            final WebView webView = getBridge().getWebView();
            final String quotedRoute = JSONObject.quote(targetRoute);
            webView.post(() -> webView.evaluateJavascript(
                "(function(){ var r=" + quotedRoute + "; window.__petbhaiDeepLink=r; if(typeof window.__petbhaiNavigate==='function'){ window.__petbhaiNavigate(r); window.__petbhaiDeepLink=null; } })()",
                null
            ));
            pendingDeepLink = null;
        }
    }

    public class DeepLinkBridge {
        @JavascriptInterface
        public String consumeDeepLink() {
            String link = pendingDeepLink;
            pendingDeepLink = null;
            return link != null ? link : "";
        }

        @JavascriptInterface
        public void triggerHaptic(String style) {
            if (getBridge() == null || getBridge().getWebView() == null) {
                return;
            }
            final WebView webView = getBridge().getWebView();
            final String hapticStyle = style != null ? style.toUpperCase() : "LIGHT";
            webView.post(() -> {
                int constant = HapticFeedbackConstants.CLOCK_TICK;
                switch (hapticStyle) {
                    case "MEDIUM":
                    case "CONTEXT_CLICK":
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                            constant = HapticFeedbackConstants.CONTEXT_CLICK;
                        }
                        break;
                    case "HEAVY":
                    case "LONG_PRESS":
                        constant = HapticFeedbackConstants.LONG_PRESS;
                        break;
                    case "SUCCESS":
                    case "CONFIRM":
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                            constant = HapticFeedbackConstants.CONFIRM;
                        } else {
                            constant = HapticFeedbackConstants.VIRTUAL_KEY;
                        }
                        break;
                    case "ERROR":
                    case "REJECT":
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                            constant = HapticFeedbackConstants.REJECT;
                        } else {
                            constant = HapticFeedbackConstants.LONG_PRESS;
                        }
                        break;
                    case "LIGHT":
                    case "CLOCK_TICK":
                    default:
                        constant = HapticFeedbackConstants.CLOCK_TICK;
                        break;
                }
                webView.performHapticFeedback(constant);
            });
        }

        @JavascriptInterface
        public void setSystemTheme(boolean isDark) {
            runOnUiThread(() -> applySystemTheme(isDark));
        }

        @JavascriptInterface
        public void onAppReady() {
            isAppReady.set(true);
            mainHandler.removeCallbacks(splashTimeoutRunnable);
        }

        @JavascriptInterface
        public void openExternalUrl(String rawUrl) {
            if (rawUrl == null || rawUrl.trim().isEmpty()) {
                return;
            }
            Uri uri = Uri.parse(rawUrl.trim());
            String scheme = uri.getScheme();
            if (scheme == null) {
                return;
            }
            String lower = scheme.toLowerCase(Locale.ROOT);
            if ("https".equals(lower)
                    || "http".equals(lower)
                    || "tel".equals(lower)
                    || "mailto".equals(lower)
                    || "sms".equals(lower)
                    || "whatsapp".equals(lower)) {
                runOnUiThread(() -> launchExternalIntent(uri));
            }
        }
    }

    private void launchExternalIntent(Uri uri) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException ignored) {
            // No handler installed on device; fail gracefully
        }
    }

    private void applySystemTheme(boolean isDark) {
        int bgColor = isDark ? DARK_BG_COLOR : LIGHT_BG_COLOR;
        Window window = getWindow();
        if (window != null) {
            View decorView = window.getDecorView();
            decorView.setBackgroundColor(bgColor);
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decorView);
            controller.setAppearanceLightStatusBars(!isDark);
            controller.setAppearanceLightNavigationBars(!isDark);
        }
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().setBackgroundColor(bgColor);
        }
    }

    private void notifyKeyboardVisibility(boolean visible) {
        if (getBridge() == null || getBridge().getWebView() == null) {
            return;
        }
        WebView webView = getBridge().getWebView();
        String script =
            "(function(){try{var r=document.documentElement;if(r){r.classList.toggle('keyboard-open',"
                + visible
                + ");}}catch(e){}})()";
        webView.post(() -> webView.evaluateJavascript(script, null));
    }

    private Set<String> loadWebpAssetManifest() {
        try (InputStream is = getAssets().open(WEBP_MANIFEST_ASSET);
             BufferedReader reader = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line);
            }
            JSONArray array = new JSONArray(sb.toString());
            Set<String> result = new HashSet<>(array.length());
            for (int i = 0; i < array.length(); i++) {
                String entry = array.optString(i, "");
                if (!entry.isEmpty()) {
                    result.add(entry);
                }
            }
            return Collections.unmodifiableSet(result);
        } catch (Exception ignored) {
            return Collections.emptySet();
        }
    }

    private final class WebpAssetBridgeWebViewClient extends BridgeWebViewClient {
        private final String localHost;
        private final Set<String> convertedWebpAssets;

        WebpAssetBridgeWebViewClient(Bridge bridge, Set<String> convertedWebpAssets) {
            super(bridge);
            String host = null;
            if (bridge.getLocalUrl() != null) {
                host = Uri.parse(bridge.getLocalUrl()).getHost();
            }
            this.localHost = host != null ? host : "localhost";
            this.convertedWebpAssets = convertedWebpAssets;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (request == null) {
                return false;
            }
            Uri uri = request.getUrl();
            if (uri != null) {
                String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
                if ("tel".equals(scheme)
                        || "mailto".equals(scheme)
                        || "sms".equals(scheme)
                        || "smsto".equals(scheme)
                        || "whatsapp".equals(scheme)
                        || "geo".equals(scheme)
                        || "market".equals(scheme)) {
                    launchExternalIntent(uri);
                    return true;
                }
                if (("https".equals(scheme) || "http".equals(scheme)) && request.isForMainFrame()) {
                    String host = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.ROOT) : "";
                    boolean isLocalOrAuthHost =
                        host.equalsIgnoreCase(localHost)
                            || "127.0.0.1".equals(host)
                            || "accounts.google.com".equals(host)
                            || host.endsWith(".firebaseapp.com")
                            || host.endsWith(".web.app");
                    if (!isLocalOrAuthHost && !host.isEmpty()) {
                        if ("www.petbhai.com".equals(host) || "petbhai.com".equals(host)) {
                            Intent deepLinkIntent = new Intent(Intent.ACTION_VIEW, uri);
                            handleDeepLinkIntent(deepLinkIntent, true);
                            return true;
                        }
                        launchExternalIntent(uri);
                        return true;
                    }
                }
            }
            return super.shouldOverrideUrlLoading(view, request);
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (!convertedWebpAssets.isEmpty() && request != null && "GET".equalsIgnoreCase(request.getMethod())) {
                Uri uri = request.getUrl();
                if (uri != null && localHost.equalsIgnoreCase(uri.getHost())) {
                    String webpRelPath = resolveConvertedWebpPath(uri.getPath());
                    if (webpRelPath != null) {
                        try {
                            InputStream stream = getAssets().open("public/" + webpRelPath);
                            Map<String, String> headers = new HashMap<>();
                            headers.put("Cache-Control", "public, max-age=31536000, immutable");
                            return new WebResourceResponse("image/webp", null, 200, "OK", headers, stream);
                        } catch (IOException ignored) {
                            // Fall back to default Capacitor local asset server
                        }
                    }
                }
            }
            return super.shouldInterceptRequest(view, request);
        }

        private String resolveConvertedWebpPath(String rawPath) {
            if (rawPath == null || rawPath.isEmpty() || rawPath.contains("..")) {
                return null;
            }
            String normalized = rawPath;
            while (normalized.startsWith("/")) {
                normalized = normalized.substring(1);
            }
            String lower = normalized.toLowerCase(Locale.ROOT);
            int extLen;
            if (lower.endsWith(".png") || lower.endsWith(".jpg")) {
                extLen = 4;
            } else if (lower.endsWith(".jpeg")) {
                extLen = 5;
            } else {
                return null;
            }
            String candidate = normalized.substring(0, normalized.length() - extLen) + ".webp";
            return convertedWebpAssets.contains(candidate) ? candidate : null;
        }
    }
}
