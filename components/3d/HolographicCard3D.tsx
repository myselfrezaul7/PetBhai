import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useHaptics } from '../../hooks/useHaptics';

interface HolographicCard3DProps {
  memberName?: string;
  memberId?: string;
  tier?: string;
  expiry?: string;
  className?: string;
}

// Deterministic barcode bar widths for the card back (avoids render flicker)
const BARCODE_BARS = [
  2, 1, 3, 1, 2, 2, 1, 1, 3, 2, 1, 2, 1, 3, 1, 1, 2, 3, 1, 2, 1, 1, 3, 1, 2, 2, 1, 3, 1, 2, 1, 2, 3,
  1, 1, 2, 2, 1, 3, 1, 2, 1, 1, 2, 3, 1, 2, 1,
];

export const HolographicCard3D: React.FC<HolographicCard3DProps> = ({
  memberName = 'Valued Member',
  memberId = 'PB-PLUS-2026',
  tier = 'VIP PASS',
  expiry = '12/27',
  className = '',
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isFlipped, setIsFlipped] = useState(false);
  const [tilt, setTilt] = useState({ rx: 0, ry: 0, gx: 50, gy: 50, active: false });
  const { hapticLight } = useHaptics();

  const updateTilt = useCallback((clientX: number, clientY: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const nx = Math.max(-1, Math.min(1, ((clientX - rect.left) / rect.width) * 2 - 1));
    const ny = Math.max(-1, Math.min(1, ((clientY - rect.top) / rect.height) * 2 - 1));

    setTilt({
      rx: -ny * 12,
      ry: nx * 14,
      gx: Math.round((nx * 0.5 + 0.5) * 100),
      gy: Math.round((ny * 0.5 + 0.5) * 100),
      active: true,
    });
  }, []);

  const resetTilt = useCallback(() => {
    setTilt({ rx: 0, ry: 0, gx: 50, gy: 50, active: false });
  }, []);

  const handleToggleFlip = useCallback(() => {
    hapticLight();
    setIsFlipped((prev) => !prev);
  }, [hapticLight]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handleToggleFlip();
      }
    },
    [handleToggleFlip]
  );

  // Subtle passive gyroscope tilt on mobile when card is visible
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof window === 'undefined') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const orientationCtor = window.DeviceOrientationEvent as
      | (typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> })
      | undefined;
    if (!orientationCtor || typeof orientationCtor.requestPermission === 'function') {
      return;
    }

    let isVisible = true;
    const observer = new IntersectionObserver(
      (entries) => {
        isVisible = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.1 }
    );
    observer.observe(el);

    let rafId: number | null = null;
    const handleOrientation = (e: DeviceOrientationEvent) => {
      if (!isVisible || e.gamma === null || e.beta === null) return;
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const tx = Math.max(-25, Math.min(25, e.gamma || 0)) / 25;
        const ty = (Math.max(15, Math.min(65, e.beta || 40)) - 40) / 25;
        setTilt({
          rx: -ty * 8,
          ry: tx * 10,
          gx: Math.round((tx * 0.5 + 0.5) * 100),
          gy: Math.round((ty * 0.5 + 0.5) * 100),
          active: false,
        });
      });
    };

    window.addEventListener('deviceorientation', handleOrientation, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('deviceorientation', handleOrientation);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, []);

  const transformStyle: React.CSSProperties = {
    transformStyle: 'preserve-3d',
    transform: `rotateX(${tilt.rx}deg) rotateY(${tilt.ry + (isFlipped ? 180 : 0)}deg)`,
    transition: tilt.active
      ? 'transform 120ms cubic-bezier(0.22, 1, 0.36, 1)'
      : 'transform 620ms cubic-bezier(0.22, 1, 0.36, 1)',
  };

  const foilStyle: React.CSSProperties = {
    background: `radial-gradient(circle at ${tilt.gx}% ${tilt.gy}%, rgba(251, 146, 60, 0.34), rgba(56, 189, 248, 0.16) 38%, transparent 72%)`,
  };

  return (
    <div
      className={`relative mx-auto flex flex-col items-center justify-center select-none group ${className}`}
    >
      <div
        ref={containerRef}
        role="button"
        tabIndex={0}
        aria-label={`Interactive 3D VIP Membership Card for ${memberName}. Tap to flip.`}
        aria-pressed={isFlipped}
        onClick={handleToggleFlip}
        onKeyDown={handleKeyDown}
        onPointerMove={(e) => {
          if (e.pointerType === 'mouse') {
            updateTilt(e.clientX, e.clientY);
          }
        }}
        onPointerLeave={resetTilt}
        onTouchMove={(e) => {
          if (e.touches.length === 1) {
            updateTilt(e.touches[0].clientX, e.touches[0].clientY);
          }
        }}
        onTouchEnd={resetTilt}
        className="w-full max-w-[390px] aspect-[1.586/1] cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-orange-500 rounded-3xl"
        style={{ perspective: '1100px' }}
      >
        <div className="relative h-full w-full rounded-3xl" style={transformStyle}>
          {/* FRONT FACE */}
          <div
            className="absolute inset-0 overflow-hidden rounded-3xl border border-amber-400/35 bg-gradient-to-br from-stone-900 via-stone-800 to-orange-950 p-5 sm:p-6 text-white shadow-[0_22px_50px_rgba(0,0,0,0.45)] flex flex-col justify-between"
            style={{ backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }}
          >
            {/* Subtle decorative wave lines + paw watermark */}
            <svg
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full opacity-20"
              viewBox="0 0 400 252"
              preserveAspectRatio="none"
            >
              <path
                d="M-20 40 C 80 90, 180 -10, 420 70"
                fill="none"
                stroke="#fb923c"
                strokeWidth="1.2"
              />
              <path
                d="M-20 110 C 110 160, 210 50, 420 140"
                fill="none"
                stroke="#fb923c"
                strokeWidth="1.2"
              />
              <path
                d="M-20 185 C 120 225, 240 120, 420 205"
                fill="none"
                stroke="#fb923c"
                strokeWidth="1.2"
              />
              <g fill="#f97316" fillOpacity="0.28">
                <circle cx="322" cy="145" r="44" />
                <circle cx="282" cy="92" r="17" />
                <circle cx="315" cy="72" r="17" />
                <circle cx="350" cy="80" r="16" />
                <circle cx="374" cy="106" r="15" />
              </g>
            </svg>

            {/* Holographic iridescent foil sheen */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 mix-blend-screen transition-opacity duration-300"
              style={foilStyle}
            />

            {/* Header: Brand + Tier */}
            <div className="relative z-10 flex items-center justify-between">
              <span className="font-extrabold tracking-tight text-orange-400 text-lg sm:text-xl">
                🐾 PetBhai
              </span>
              <span className="px-3 py-1 rounded-full text-[11px] font-bold tracking-wider uppercase bg-white/10 border border-orange-400/40 text-orange-100">
                {tier}
              </span>
            </div>

            {/* EMV Chip + Contactless Waves */}
            <div className="relative z-10 flex items-center gap-3 my-1">
              <div className="relative h-9 w-12 rounded-lg bg-gradient-to-br from-yellow-300 via-amber-400 to-yellow-600 border border-yellow-700/60 shadow-inner">
                <span className="absolute inset-y-0 left-3.5 right-3.5 border-x border-amber-900/40" />
                <span className="absolute inset-x-0 top-1/2 h-px bg-amber-900/40" />
              </div>
              <svg
                aria-hidden="true"
                className="h-6 w-6 text-white/45"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
              >
                <path d="M8.5 8.5a5 5 0 0 1 0 7" />
                <path d="M12 6a8.5 8.5 0 0 1 0 12" />
                <path d="M15.5 3.5a12 12 0 0 1 0 17" />
              </svg>
            </div>

            {/* Member ID */}
            <div className="relative z-10 font-mono text-base sm:text-lg font-bold tracking-[0.18em] text-orange-200 drop-shadow">
              {memberId}
            </div>

            {/* Footer: Member Name + Expiry */}
            <div className="relative z-10 flex items-end justify-between gap-4 pb-1">
              <div className="min-w-0">
                <p className="text-[10px] tracking-widest text-stone-400 uppercase">MEMBER NAME</p>
                <p className="truncate font-bold text-sm sm:text-base tracking-wide text-white uppercase">
                  {memberName}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className="text-[10px] tracking-widest text-stone-400 uppercase">VALID THRU</p>
                <p className="font-mono font-bold text-sm sm:text-base text-white">{expiry}</p>
              </div>
            </div>

            {/* Bottom Golden Ribbon */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-2 bg-gradient-to-r from-orange-500 via-amber-400 to-orange-600"
            />
          </div>

          {/* BACK FACE */}
          <div
            className="absolute inset-0 overflow-hidden rounded-3xl border border-amber-400/30 bg-zinc-900 text-white shadow-[0_22px_50px_rgba(0,0,0,0.45)] flex flex-col justify-between py-4"
            style={{
              transform: 'rotateY(180deg)',
              backfaceVisibility: 'hidden',
              WebkitBackfaceVisibility: 'hidden',
            }}
          >
            {/* Magnetic Stripe */}
            <div className="h-9 w-full bg-zinc-950" />

            {/* Signature & CVV */}
            <div className="px-5 flex items-center gap-2">
              <div className="flex-1 h-8 rounded bg-stone-200 px-3 flex items-center">
                <span className="truncate italic text-[11px] text-stone-600">
                  Authorized Signature — PetBhai VIP
                </span>
              </div>
              <div className="w-12 h-8 rounded bg-stone-100 flex items-center justify-center font-mono text-xs font-bold text-stone-900">
                882
              </div>
            </div>

            {/* Concierge Info */}
            <div className="px-5 space-y-0.5 text-[10px] text-stone-400 leading-snug">
              <p>PetBhai+ Priority Concierge • 24/7 Emergency Support</p>
              <p>Dhaka, Bangladesh • www.petbhai.com/plus</p>
            </div>

            {/* Deterministic Barcode */}
            <div className="px-5 flex items-end justify-between h-8 bg-white/95 mx-5 rounded-md py-1.5">
              {BARCODE_BARS.map((w, idx) => (
                <span
                  key={idx}
                  className="bg-zinc-950 h-full inline-block"
                  style={{ width: `${w}px` }}
                />
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Interactive Helper Hint */}
      <div className="mt-2.5 flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400 opacity-85 group-hover:opacity-100 transition-opacity">
        <svg
          className="w-3.5 h-3.5 text-orange-500"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M15 15l-2 5L9 9l11 4-5 2zm0 0l5 5M7.188 2.239l.777 2.897M5.136 7.965l-2.898-.777M13.95 4.05l-2.122 2.122m-5.657 5.656l-2.12 2.122"
          />
        </svg>
        <span>Tilt to inspect holographic foil • Tap to flip</span>
      </div>
    </div>
  );
};

export default HolographicCard3D;
