import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  computeSplashPhase,
  SPLASH_FADEOUT_MS,
  SPLASH_REVEAL_MS,
  StartupSplashContent,
} from "@/components/startup-splash";
import {
  claimStartupReveal,
  entranceDelaySeconds,
  startupRevealAllowed,
  startupRevealKeyForProperty,
} from "@/lib/startup-reveal";

describe("Dynamic Property Launch Splash Screen", () => {
  it("excludes /portal/* routes from root Excella splash while keeping portal tokens revealed per property", () => {
    expect(startupRevealAllowed("/portal/TSIB-BC05D9")).toBe(false);
    expect(startupRevealAllowed("/portal")).toBe(false);
    expect(startupRevealAllowed("/")).toBe(true);
    expect(startupRevealAllowed("/login")).toBe(true);

    expect(startupRevealKeyForProperty("hotel-the-sunrise-inn")).toBe("excella-crown-reveal-v1:hotel-the-sunrise-inn");
    expect(startupRevealKeyForProperty("hotel-excella")).toBe("excella-crown-reveal-v1");

    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    const key = startupRevealKeyForProperty("hotel-the-sunrise-inn");
    expect(claimStartupReveal(storage, key)).toBe(true);
    expect(claimStartupReveal(storage, key)).toBe(false);
  });

  it("renders the luxury gold TSI monogram badge and Hotel The Sunrise Inn branding when no logo image is uploaded", () => {
    const html = renderToStaticMarkup(
      createElement(StartupSplashContent, {
        propertyId: "hotel-the-sunrise-inn",
        property: {
          name: "Hotel The Sunrise Inn",
          logoUrl: "",
        },
      }),
    );

    expect(html).toContain(">TSI<");
    expect(html).toContain("Hotel The Sunrise Inn");
    expect(html).toContain("Visakhapatnam");
    expect(html).not.toContain("excella-crown-transparent");
  });

  it("renders custom uploaded logo_url cleanly when provided", () => {
    const html = renderToStaticMarkup(
      createElement(StartupSplashContent, {
        propertyId: "hotel-sanvi-grand",
        property: {
          name: "Hotel Sanvi Grand",
          logoUrl: "https://cdn.example.com/sanvi-grand-logo.png",
        },
      }),
    );

    expect(html).toContain("https://cdn.example.com/sanvi-grand-logo.png");
    expect(html).toContain("Hotel Sanvi Grand");
    expect(html).not.toContain("excella-crown-transparent");
  });

  it("renders the authentic Excella crown crest for Hotel Excella", () => {
    const html = renderToStaticMarkup(
      createElement(StartupSplashContent, {
        propertyId: "hotel-excella",
        property: {
          name: "Hotel Excella",
          logoUrl: "",
        },
      }),
    );

    expect(html).toContain("excella-crown-transparent.webp");
    expect(html).toContain("Visakhapatnam");
  });

  it("mounts PropertyStartupSplash with isReady gating inside /portal/$token and eliminates raw blank flash", () => {
    const portalSrc = readFileSync(resolve(process.cwd(), "src/routes/portal.$token.tsx"), "utf8");
    expect(portalSrc).toContain("PropertyStartupSplash");
    expect(portalSrc).toContain("isReady=");
    expect(portalSrc).toContain("bookingPropertyId");
    expect(portalSrc).toContain("setBrowserTabBranding");
    expect(portalSrc).toContain("data-portal-loading");
  });

  it("synchronizes 3.0s reveal, ready-gated resting hold, and 0.6s fadeout while eliminating legacy H assets", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    expect(css).toContain("startup-splash-resting");
    expect(css).toContain("startup-splash-exiting");
    expect(css).toContain("startup-splash-exit 0.6s");

    const splashSrc = readFileSync(resolve(process.cwd(), "src/components/startup-splash.tsx"), "utf8");
    expect(SPLASH_REVEAL_MS).toBe(3000);
    expect(SPLASH_FADEOUT_MS).toBe(600);
    expect(splashSrc).toContain("SPLASH_REVEAL_MS = 3000");

    expect(computeSplashPhase({ claimed: false, minElapsed: false, isReady: false, exitCompleted: false })).toBe("hidden");
    expect(computeSplashPhase({ claimed: true, minElapsed: false, isReady: false, exitCompleted: false })).toBe("playing");
    expect(computeSplashPhase({ claimed: true, minElapsed: true, isReady: false, exitCompleted: false })).toBe("resting");
    expect(computeSplashPhase({ claimed: true, minElapsed: true, isReady: true, exitCompleted: false })).toBe("exiting");
    expect(computeSplashPhase({ claimed: true, minElapsed: true, isReady: true, exitCompleted: true })).toBe("done");
    expect(entranceDelaySeconds()).toBe(0);

    const tsiHtml = renderToStaticMarkup(
      createElement(StartupSplashContent, {
        propertyId: "hotel-the-sunrise-inn",
        property: { name: "Hotel The Sunrise Inn", logoUrl: "" },
        phase: "resting",
      }),
    );
    expect(tsiHtml).toContain("startup-splash-resting");
    expect(tsiHtml).not.toContain(">H<");

    for (const rel of [
      "public/favicon-tsi.svg",
      "public/favicon-excella.svg",
      "public/icon-tsi-192.png",
      "public/icon-192.png",
      "public/icon-512.png",
    ]) {
      expect(existsSync(resolve(process.cwd(), rel))).toBe(true);
    }

    const consentSrc = readFileSync(resolve(process.cwd(), "src/routes/[.]lovable.oauth.consent.tsx"), "utf8");
    expect(consentSrc).not.toContain(">H<");
  });
});
