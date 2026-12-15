import { useEffect, useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import crest from "@/assets/excella-crown-transparent.webp.asset.json";
import { useAuth } from "@/lib/auth";
import { derivePropertyMonogram } from "@/lib/branding";
import { cn } from "@/lib/utils";
import {
  DEFAULT_PROPERTY_ID,
  getPropertyDisplayName,
  getPropertyDomainConfig,
  resolvePropertyFromHost,
} from "@/lib/property-domain";
import {
  claimStartupReveal,
  startupRevealAllowed,
  startupRevealKeyForProperty,
} from "@/lib/startup-reveal";

export const SPLASH_REVEAL_MS = 900;
export const SPLASH_FADEOUT_MS = 300;
export const SPLASH_SAFETY_TIMEOUT_MS = 3500;

export type SplashPhase = "hidden" | "playing" | "resting" | "exiting" | "done";

export interface SplashPropertyInfo {
  name?: string | null;
  code?: string | null;
  logo_url?: string | null;
  logoUrl?: string | null;
  subtitle?: string | null;
}

/**
 * Pure state machine for zero-blank splash lifecycle:
 * - Before 3.0s minimum elapsed -> "playing"
 * - After 3.0s while underlying page/data is not yet ready -> "resting" (never blanks/unmounts prematurely)
 * - Once 3.0s elapsed AND isReady is true -> "exiting" (0.6s fade-out) -> "done"
 */
export function computeSplashPhase({
  claimed,
  minElapsed,
  isReady,
  exitCompleted,
}: {
  claimed: boolean;
  minElapsed: boolean;
  isReady: boolean;
  exitCompleted: boolean;
}): SplashPhase {
  if (!claimed) return "hidden";
  if (exitCompleted) return "done";
  if (!minElapsed) return "playing";
  return isReady ? "exiting" : "resting";
}

function useSplashLifecycle({
  revealKey,
  enabled,
  isReady,
}: {
  revealKey: string;
  enabled: boolean;
  isReady: boolean;
}) {
  const [claimed, setClaimed] = useState(false);
  const [minElapsed, setMinElapsed] = useState(false);
  const [safetyExpired, setSafetyExpired] = useState(false);
  const [exitCompleted, setExitCompleted] = useState(false);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || !claimStartupReveal(window.sessionStorage, revealKey)) return;
    setClaimed(true);
    setMinElapsed(false);
    setSafetyExpired(false);
    setExitCompleted(false);
    const minTimer = window.setTimeout(() => setMinElapsed(true), SPLASH_REVEAL_MS);
    const safetyTimer = window.setTimeout(() => setSafetyExpired(true), SPLASH_SAFETY_TIMEOUT_MS);
    return () => {
      window.clearTimeout(minTimer);
      window.clearTimeout(safetyTimer);
    };
  }, [enabled, revealKey]);

  const phase = computeSplashPhase({ claimed, minElapsed, isReady: isReady || safetyExpired, exitCompleted });

  useEffect(() => {
    if (phase !== "exiting" || typeof window === "undefined") return;
    const fadeTimer = window.setTimeout(() => setExitCompleted(true), SPLASH_FADEOUT_MS);
    return () => window.clearTimeout(fadeTimer);
  }, [phase]);

  return {
    phase,
    visible: phase === "playing" || phase === "resting" || phase === "exiting",
    dismiss: () => setExitCompleted(true),
  };
}

export function StartupSplashContent({
  propertyId = DEFAULT_PROPERTY_ID,
  property,
  phase = "playing",
  onImageError,
}: {
  propertyId?: string | null;
  property?: SplashPropertyInfo | null;
  phase?: SplashPhase;
  onImageError?: () => void;
}) {
  const resolvedId = (propertyId ?? "").trim() || DEFAULT_PROPERTY_ID;
  const logoUrl = (property?.logoUrl ?? property?.logo_url ?? "").trim();
  const propertyName = (property?.name ?? "").trim() || getPropertyDisplayName(resolvedId);
  const subtitle = (property?.subtitle ?? "").trim() || "Visakhapatnam";
  const isDefaultExcella = resolvedId === DEFAULT_PROPERTY_ID;
  const propertyCode = (property?.code ?? "").trim() || getPropertyDomainConfig(resolvedId).code;
  const monogram = derivePropertyMonogram(propertyName, propertyCode);
  const splashCls = cn(
    "startup-splash",
    phase === "resting" && "startup-splash-resting",
    phase === "exiting" && "startup-splash-exiting",
  );

  if (logoUrl) {
    return (
      <div className={splashCls} aria-hidden="true" data-startup-splash data-splash-phase={phase} data-property-id={resolvedId}>
        <div className="startup-splash-content">
          <div className="startup-splash-mark flex items-center justify-center">
            <img
              src={logoUrl}
              alt={propertyName}
              className="startup-crown max-h-40 w-auto max-w-[18rem] object-contain"
              fetchPriority="high"
              onError={onImageError}
            />
            <img
              src={logoUrl}
              alt=""
              className="startup-crown startup-crown-sheen max-h-40 w-auto max-w-[18rem] object-contain"
            />
          </div>
          <span className="startup-rule" />
          <p className="startup-tagline">{propertyName}</p>
          <p className="mt-1 text-[11px] tracking-[0.28em] uppercase text-muted-foreground">{subtitle}</p>
        </div>
      </div>
    );
  }

  if (isDefaultExcella) {
    return (
      <div className={splashCls} aria-hidden="true" data-startup-splash data-splash-phase={phase} data-property-id={resolvedId}>
        <div className="startup-splash-content">
          <div className="startup-splash-mark">
            <img
              src={crest.url}
              alt=""
              width={960}
              height={620}
              className="startup-crown"
              fetchPriority="high"
              onError={onImageError}
            />
            <img src={crest.url} alt="" width={960} height={620} className="startup-crown startup-crown-sheen" />
          </div>
          <span className="startup-rule" />
          <p className="startup-tagline">{subtitle}</p>
        </div>
      </div>
    );
  }

  return (
    <div className={splashCls} aria-hidden="true" data-startup-splash data-splash-phase={phase} data-property-id={resolvedId}>
      <div className="startup-splash-content">
        <div className="startup-badge-mark flex h-24 w-24 items-center justify-center rounded-2xl border border-gold/40 bg-card/90 shadow-2xl shadow-gold/20 backdrop-blur-md">
          <span className="font-serif text-3xl font-bold tracking-widest text-gold">{monogram}</span>
        </div>
        <span className="startup-rule" />
        <p className="startup-tagline">{propertyName}</p>
        <p className="mt-1 text-[11px] tracking-[0.28em] uppercase text-muted-foreground">{subtitle}</p>
      </div>
    </div>
  );
}

/**
 * Portal-scoped once-per-session splash reveal rendered after guest portal
 * booking & property branding resolve (so secondary properties never show
 * Excella branding).
 */
export function PropertyStartupSplash({
  propertyId,
  property,
  isReady = true,
}: {
  propertyId?: string | null;
  property?: SplashPropertyInfo | null;
  isReady?: boolean;
}) {
  const { phase, visible, dismiss } = useSplashLifecycle({
    revealKey: startupRevealKeyForProperty(propertyId),
    enabled: Boolean((propertyId ?? "").trim()),
    isReady,
  });

  if (!visible) return null;

  return (
    <StartupSplashContent
      propertyId={propertyId}
      property={property}
      phase={phase}
      onImageError={dismiss}
    />
  );
}

function resolveInitialAppSplashPropertyId(): string {
  if (typeof window === "undefined") return DEFAULT_PROPERTY_ID;
  try {
    const queryProp = new URLSearchParams(window.location.search).get("property");
    const hostProp = resolvePropertyFromHost(window.location.hostname, queryProp);
    if (hostProp && hostProp !== DEFAULT_PROPERTY_ID) return hostProp;
    const stored = window.localStorage.getItem("heos_active_property_id")?.trim();
    if (stored && stored !== "all") return stored;
  } catch { /* fallback below */ }
  return DEFAULT_PROPERTY_ID;
}

/** A zero-blank luxury reveal synchronized with auth initialization. */
export function StartupSplash({ isReady }: { isReady?: boolean } = {}) {
  const { loading } = useAuth();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [resolvedPropertyId, setResolvedPropertyId] = useState<string | null>(null);
  const allowed = startupRevealAllowed(pathname);

  useEffect(() => {
    if (!allowed) return;
    setResolvedPropertyId(resolveInitialAppSplashPropertyId());
  }, [allowed]);

  const { phase, visible, dismiss } = useSplashLifecycle({
    revealKey: resolvedPropertyId ? startupRevealKeyForProperty(resolvedPropertyId) : "",
    enabled: allowed && Boolean(resolvedPropertyId),
    isReady: isReady ?? !loading,
  });

  if (!visible || !allowed || !resolvedPropertyId) return null;

  return (
    <StartupSplashContent
      propertyId={resolvedPropertyId}
      phase={phase}
      onImageError={dismiss}
    />
  );
}
