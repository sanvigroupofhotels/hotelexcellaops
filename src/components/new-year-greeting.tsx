import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "@tanstack/react-router";
import { Sparkles, X } from "lucide-react";
import {
  claimNewYearGreeting,
  getNewYearGreetingAudience,
  getSafeSessionStorage,
  isNewYearGreetingActive,
  newYearGreetingAllowed,
  newYearGreetingKeyForProperty,
  resolveNewYearGreetingProperty,
} from "@/lib/new-year-greeting";
import { STARTUP_REVEAL_KEY, startupRevealAllowed } from "@/lib/startup-reveal";

const PARTICLE_SPECS = [
  { left: "8%", delay: "0s", duration: "4.6s", size: 6 },
  { left: "14%", delay: "0.7s", duration: "5.2s", size: 4 },
  { left: "21%", delay: "0.2s", duration: "4.3s", size: 5 },
  { left: "29%", delay: "1.1s", duration: "5.0s", size: 6 },
  { left: "37%", delay: "0.4s", duration: "4.7s", size: 4 },
  { left: "46%", delay: "1.4s", duration: "5.3s", size: 5 },
  { left: "54%", delay: "0.3s", duration: "4.4s", size: 6 },
  { left: "63%", delay: "0.9s", duration: "5.1s", size: 4 },
  { left: "71%", delay: "0.1s", duration: "4.5s", size: 5 },
  { left: "79%", delay: "1.2s", duration: "5.2s", size: 6 },
  { left: "86%", delay: "0.5s", duration: "4.8s", size: 4 },
  { left: "92%", delay: "0.8s", duration: "4.9s", size: 5 },
] as const;

const AUTO_DISMISS_MS = 5000;
const SPLASH_WAIT_MS = 3200;

export function NewYearGreeting() {
  const location = useLocation();
  const [hydrated, setHydrated] = useState(false);
  const [visible, setVisible] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [paused, setPaused] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const continueBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setHydrated(true);
    try {
      setReducedMotion(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch {
      setReducedMotion(false);
    }
  }, []);

  const context = useMemo(() => {
    if (!hydrated || typeof window === "undefined") return null;
    const pathname = location.pathname || window.location.pathname || "/";
    if (!isNewYearGreetingActive() || !newYearGreetingAllowed(pathname)) return null;
    const audience = getNewYearGreetingAudience(pathname);
    const search =
      typeof window !== "undefined" ? window.location.search || "" : location.searchStr || "";
    const { propertyId, propertyName } = resolveNewYearGreetingProperty(
      window.location.hostname || "",
      search,
      pathname,
    );
    const storageKey = newYearGreetingKeyForProperty(propertyId, audience);
    return { pathname, audience, propertyName, storageKey };
  }, [hydrated, location.pathname, location.searchStr]);

  const dismiss = useCallback(() => {
    setExiting(true);
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      setVisible(false);
      setExiting(false);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && typeof prev.focus === "function" && document.contains(prev)) {
        prev.focus();
      }
    }, 320);
  }, []);

  useEffect(() => {
    if (!context) return;

    let delayMs = 0;
    if (startupRevealAllowed(context.pathname) && !reducedMotion) {
      const storage = getSafeSessionStorage();
      try {
        if (storage && !storage.getItem(STARTUP_REVEAL_KEY)) {
          delayMs = SPLASH_WAIT_MS;
        }
      } catch {
        delayMs = 0;
      }
    }

    const showTimer = window.setTimeout(() => {
      if (claimNewYearGreeting(getSafeSessionStorage(), context.storageKey)) {
        setVisible(true);
      }
    }, delayMs);

    return () => window.clearTimeout(showTimer);
  }, [context, reducedMotion]);

  useEffect(() => {
    if (!visible || exiting || paused) return;
    const autoTimer = window.setTimeout(() => {
      dismiss();
    }, AUTO_DISMISS_MS);
    return () => window.clearTimeout(autoTimer);
  }, [visible, exiting, paused, dismiss]);

  useEffect(() => {
    if (!visible) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => {
      continueBtnRef.current?.focus();
    }, 10);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        dismiss();
        return;
      }
      if (e.key === "Tab") {
        const focusables = [closeBtnRef.current, continueBtnRef.current].filter(
          (el): el is HTMLButtonElement => Boolean(el),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !focusables.includes(document.activeElement as HTMLButtonElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !focusables.includes(document.activeElement as HTMLButtonElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [visible, dismiss]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  if (!visible || !context) return null;

  const isGuest = context.audience === "guest";
  const headline = isGuest
    ? "A New Year. New Memories. New Beginnings."
    : "Wishing Our Team a Wonderful 2027";
  const subtext = isGuest
    ? "Wishing you warmth, joy, and memorable stays throughout the year."
    : "Thank you for every warm welcome and memorable stay. Wishing you pride, health, and success ahead.";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ny-greeting-title"
      aria-describedby="ny-greeting-desc"
      onClick={dismiss}
      className={`ny-greeting-overlay fixed inset-0 z-50 flex items-center justify-center bg-background/75 backdrop-blur-sm p-4 ${
        exiting ? "ny-greeting-exiting" : "ny-greeting-entering"
      }`}
    >
      {!reducedMotion && (
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <div className="ny-radial-glow absolute left-1/2 top-1/2 h-[28rem] w-[28rem] -translate-x-1/2 -translate-y-1/2 rounded-full" />
          {PARTICLE_SPECS.map((p, idx) => (
            <span
              key={idx}
              className="ny-particle absolute -top-4 rounded-full bg-gold/80 shadow-xs"
              style={{
                left: p.left,
                width: `${p.size}px`,
                height: `${p.size}px`,
                animationDelay: p.delay,
                animationDuration: p.duration,
              }}
            />
          ))}
        </div>
      )}

      <div
        onClick={(e) => e.stopPropagation()}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onFocusCapture={() => setPaused(true)}
        onBlurCapture={() => setPaused(false)}
        className="luxe-card ny-card-reveal relative w-full max-w-md rounded-2xl border border-gold/40 bg-card/95 p-6 sm:p-8 text-center shadow-2xl"
      >
        <button
          ref={closeBtnRef}
          type="button"
          onClick={dismiss}
          aria-label="Close New Year greeting"
          className="absolute right-3.5 top-3.5 rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <X className="h-4 w-4" />
        </button>

        {!reducedMotion && (
          <svg
            aria-hidden="true"
            viewBox="0 0 120 40"
            className="mx-auto mb-3 h-8 w-24 text-gold/85"
            fill="none"
          >
            <g className="ny-firework-burst" style={{ transformOrigin: "26px 20px" }}>
              <circle cx="26" cy="20" r="2" fill="currentColor" />
              <path
                d="M26 7v5M26 28v5M13 20h5M34 20h5M17 11l3.5 3.5M31.5 25.5L35 29M35 11l-3.5 3.5M20.5 25.5L17 29"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </g>
            <g
              className="ny-firework-burst"
              style={{ transformOrigin: "94px 18px", animationDelay: "0.45s" }}
            >
              <circle cx="94" cy="18" r="2" fill="currentColor" />
              <path
                d="M94 6v4.5M94 25.5V30M82 18h4.5M101.5 18H106M85.5 9.5l3 3M99.5 23.5l3 3M102.5 9.5l-3 3M88.5 23.5l-3 3"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </g>
          </svg>
        )}

        <div className="inline-flex items-center gap-1.5 rounded-full border border-gold/35 bg-gold/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-gold">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Happy New Year 2027</span>
        </div>

        <h2
          id="ny-greeting-title"
          className="mt-4 font-display text-2xl sm:text-3xl font-semibold tracking-tight text-foreground"
        >
          {headline}
        </h2>

        <p
          id="ny-greeting-desc"
          className="mt-2.5 text-sm leading-relaxed text-muted-foreground"
        >
          {subtext}
        </p>

        {context.propertyName && (
          <p className="mt-3 text-xs font-medium tracking-wide text-gold">
            {isGuest ? `With warm wishes from ${context.propertyName}` : `— ${context.propertyName}`}
          </p>
        )}

        <div className="mt-6 flex justify-center">
          <button
            ref={continueBtnRef}
            type="button"
            onClick={dismiss}
            className="inline-flex min-h-[40px] items-center justify-center rounded-lg gold-gradient px-6 py-2 text-xs sm:text-sm font-semibold text-charcoal shadow-sm transition hover:opacity-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {isGuest ? "Continue" : "Continue to Workspace"}
          </button>
        </div>
      </div>
    </div>
  );
}
