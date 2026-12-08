import { DEFAULT_PROPERTY_ID } from "@/lib/property-domain";

/**
 * Updates the browser tab title and icon links to match the active hotel property
 * so guest portal links never display another hotel's branding or legacy placeholders.
 */
export function setBrowserTabBranding(
  propertyId: string,
  propertyName?: string | null,
  customLogoUrl?: string | null,
) {
  if (typeof document === "undefined") return;

  const resolvedId = (propertyId ?? "").trim() || DEFAULT_PROPERTY_ID;
  const trimmedName = (propertyName ?? "").trim();
  document.title = trimmedName ? `${trimmedName} — Guest Portal` : "Guest Portal";

  let faviconUrl = "/favicon-excella.svg";
  if (customLogoUrl && customLogoUrl.trim()) {
    faviconUrl = customLogoUrl.trim();
  } else if (resolvedId === "hotel-the-sunrise-inn") {
    faviconUrl = "/favicon-tsi.svg";
  }

  const iconLinks = Array.from(
    document.querySelectorAll<HTMLLinkElement>("link[rel~='icon']"),
  );
  let primaryIcon = iconLinks[0];
  if (!primaryIcon) {
    primaryIcon = document.createElement("link");
    primaryIcon.rel = "icon";
    document.head.appendChild(primaryIcon);
  }
  // Remove redundant static PNG <link rel="icon"> tags so browsers do not prefer
  // another property's 192x192 / 512x512 icon over the active property favicon.
  for (let i = 1; i < iconLinks.length; i += 1) {
    iconLinks[i].remove();
  }

  primaryIcon.href = faviconUrl;
  primaryIcon.type = faviconUrl.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "image/png";
  if (faviconUrl.toLowerCase().endsWith(".svg")) {
    primaryIcon.setAttribute("sizes", "any");
  } else {
    primaryIcon.removeAttribute("sizes");
  }

  const touchLink = document.querySelector<HTMLLinkElement>("link[rel='apple-touch-icon']");
  if (touchLink) {
    if (customLogoUrl && customLogoUrl.trim()) {
      touchLink.href = customLogoUrl.trim();
    } else if (resolvedId === "hotel-the-sunrise-inn") {
      touchLink.href = "/icon-tsi-192.png";
    } else {
      touchLink.href = "/icon-192.png";
    }
  }
}
