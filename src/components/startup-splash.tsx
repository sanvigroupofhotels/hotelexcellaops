import { useEffect, useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import crest from "@/assets/excella-crown-transparent.webp.asset.json";
import { derivePropertyMonogram } from "@/lib/branding";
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

export interface SplashPropertyInfo {
  name?: string | null;
  code?: string | null;
  logo_url?: string | null;
  logoUrl?: string | null;
  subtitle?: string | null;
}

export function StartupSplashContent({
  propertyId = DEFAULT_PROPERTY_ID,
  property,
  onImageError,
}: {
  propertyId?: string | null;
  property?: SplashPropertyInfo | null;
  onImageError?: () => void;
}) {
  const resolvedId = (propertyId ?? "").trim() || DEFAULT_PROPERTY_ID;
  const logoUrl = (property?.logoUrl ?? property?.logo_url ?? "").trim();
  const propertyName = (property?.name ?? "").trim() || getPropertyDisplayName(resolvedId);
  const subtitle = (property?.subtitle ?? "").trim() || "Visakhapatnam";
  const isDefaultExcella = resolvedId === DEFAULT_PROPERTY_ID;
  const propertyCode = (property?.code ?? "").trim() || getPropertyDomainConfig(resolvedId).code;
  const monogram = derivePropertyMonogram(propertyName, propertyCode);

  if (logoUrl) {
    return (
      <div className="startup-splash" aria-hidden="true" data-startup-splash data-property-id={resolvedId}>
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
      <div className="startup-splash" aria-hidden="true" data-startup-splash data-property-id={resolvedId}>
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
    <div className="startup-splash" aria-hidden="true" data-startup-splash data-property-id={resolvedId}>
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
}: {
  propertyId?: string | null;
  property?: SplashPropertyInfo | null;
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const key = startupRevealKeyForProperty(propertyId);
    if (reduced || !claimStartupReveal(window.sessionStorage, key)) return;
    setVisible(true);
    const timer = window.setTimeout(() => setVisible(false), 2500);
    return () => window.clearTimeout(timer);
  }, [propertyId]);

  if (!visible) return null;

  return (
    <StartupSplashContent
      propertyId={propertyId}
      property={property}
      onImageError={() => setVisible(false)}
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

/** A visual reveal only: never delays auth, navigation or background loading. */
export function StartupSplash() {
  const [visible, setVisible] = useState(false);
  const [resolvedPropertyId, setResolvedPropertyId] = useState(DEFAULT_PROPERTY_ID);
  const pathname = useRouterState({ select: (state) => state.location.pathname });

  useEffect(() => {
    if (!startupRevealAllowed(pathname)) return;
    const pid = resolveInitialAppSplashPropertyId();
    setResolvedPropertyId(pid);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || !claimStartupReveal(window.sessionStorage, startupRevealKeyForProperty(pid))) return;
    setVisible(true);
    const timer = window.setTimeout(() => setVisible(false), 2500);
    return () => window.clearTimeout(timer);
    // Root stays mounted across navigation; redirects must not restart the reveal.
  }, []);

  if (!visible || !startupRevealAllowed(pathname)) return null;

  return (
    <StartupSplashContent
      propertyId={resolvedPropertyId}
      onImageError={() => setVisible(false)}
    />
  );
}
