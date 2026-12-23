export const GA4_MEASUREMENT_ID = "G-D4JVDMJVBH";
export const GA_DISABLE_KEY = `ga-disable-${GA4_MEASUREMENT_ID}`;

interface AnalyticsEnv {
  win?: any;
  doc?: any;
  loc?: { hostname?: string } | null;
}

function resolveEnv(env?: AnalyticsEnv) {
  const win = env?.win ?? (typeof window !== "undefined" ? window : undefined);
  const doc = env?.doc ?? (typeof document !== "undefined" ? document : undefined);
  const loc = env?.loc ?? (typeof location !== "undefined" ? location : undefined);
  return { win, doc, loc };
}

/**
 * Expires Google Analytics cookies (`_ga`, `_ga_*`, `_gid`, `_gat`) across
 * current host and parent domain variants when analytics consent is withdrawn.
 */
export function clearGaCookies(env?: AnalyticsEnv): void {
  const { doc, loc } = resolveEnv(env);
  if (!doc || typeof doc.cookie !== "string") return;
  const rawCookies = doc.cookie ? doc.cookie.split(";") : [];
  const names = rawCookies
    .map((c: string) => c.split("=")[0]?.trim())
    .filter((name: string) => Boolean(name && (name === "_ga" || name.startsWith("_ga_") || name === "_gid" || name === "_gat")));

  if (names.length === 0) return;

  const domains = new Set<string>([""]);
  const host = loc?.hostname?.trim();
  if (host && host !== "localhost" && !/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    domains.add(host);
    domains.add(`.${host}`);
    const parts = host.split(".");
    if (parts.length >= 2) {
      domains.add(`.${parts.slice(-2).join(".")}`);
    }
  }

  for (const name of names) {
    for (const domain of domains) {
      const domainAttr = domain ? `; domain=${domain}` : "";
      doc.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; path=/${domainAttr}; SameSite=Lax`;
    }
  }
}

/**
 * Applies explicit opt-in or withdrawal for public booking-engine GA4 tracking.
 * - Withdrawal (`false`): sets `window['ga-disable-G-D4JVDMJVBH'] = true`,
 *   calls `gtag('consent', 'update', { analytics_storage: 'denied', ... })`,
 *   and clears `_ga*` cookies.
 * - Grant (`true`): clears the disable flag, updates consent to `granted`,
 *   initializes `gtag` if needed, and loads the GA4 script once.
 */
export function applyPublicAnalyticsConsent(consentGranted: boolean, env?: AnalyticsEnv): void {
  const { win, doc } = resolveEnv(env);
  if (!win) return;

  if (!consentGranted) {
    win[GA_DISABLE_KEY] = true;
    if (typeof win.gtag === "function") {
      win.gtag("consent", "update", {
        analytics_storage: "denied",
        ad_storage: "denied",
        ad_user_data: "denied",
        ad_personalization: "denied",
      });
    }
    clearGaCookies(env);
    return;
  }

  win[GA_DISABLE_KEY] = false;
  win.dataLayer = win.dataLayer || [];
  win.gtag =
    win.gtag ||
    function gtag(...args: unknown[]) {
      win.dataLayer?.push(args);
    };
  win.gtag("consent", "update", {
    analytics_storage: "granted",
    ad_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied",
  });

  if (!win.__heosGaLoaded) {
    win.__heosGaLoaded = true;
    win.gtag("js", new Date());
    win.gtag("config", GA4_MEASUREMENT_ID, { send_page_view: true });
    if (doc?.head && typeof doc.createElement === "function") {
      const existing =
        typeof doc.querySelector === "function"
          ? doc.querySelector(`script[src*="googletagmanager.com/gtag/js?id=${GA4_MEASUREMENT_ID}"]`)
          : null;
      if (!existing) {
        const s = doc.createElement("script");
        s.async = true;
        s.src = `https://www.googletagmanager.com/gtag/js?id=${GA4_MEASUREMENT_ID}`;
        doc.head.appendChild(s);
      }
    }
  } else {
    win.gtag("config", GA4_MEASUREMENT_ID, { send_page_view: true });
  }
}

export function syncPublicAnalyticsOnMount(
  consentAnalytics: boolean | null | undefined,
  env?: AnalyticsEnv,
): void {
  const { win } = resolveEnv(env);
  if (!win) return;
  if (consentAnalytics !== true) {
    win[GA_DISABLE_KEY] = true;
    if (consentAnalytics === false) {
      clearGaCookies(env);
    }
  } else {
    win[GA_DISABLE_KEY] = false;
  }
}

export function trackConsentGatedPublicEvent(
  eventName: string,
  params: Record<string, unknown>,
  consentAnalytics: boolean | null | undefined,
  env?: AnalyticsEnv,
): boolean {
  if (consentAnalytics !== true) return false;
  const { win } = resolveEnv(env);
  if (!win || win[GA_DISABLE_KEY] === true || typeof win.gtag !== "function") {
    return false;
  }
  win.gtag("event", eventName, params);
  return true;
}

/**
 * Awaits the CRM lead upsert first; only after it succeeds AND analytics consent
 * is explicitly granted (`true`), emits both `whatsapp_click` (channel action)
 * and `generate_lead` (captured enquiry). Never emits `purchase`.
 */
export async function submitWhatsAppEnquiryWithTracking<T>(input: {
  upsertLead: () => Promise<T>;
  consentAnalytics: boolean | null | undefined;
  value: number;
  enquiryRef: string;
  env?: AnalyticsEnv;
}): Promise<T> {
  const result = await input.upsertLead();
  const eventParams = {
    currency: "INR",
    value: input.value,
    enquiry_ref: input.enquiryRef,
  };
  trackConsentGatedPublicEvent("whatsapp_click", eventParams, input.consentAnalytics, input.env);
  trackConsentGatedPublicEvent("generate_lead", eventParams, input.consentAnalytics, input.env);
  return result;
}
