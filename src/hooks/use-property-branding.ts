import { useQuery } from "@tanstack/react-query";
import { useProperty } from "@/context/property-context";
import { getBrandingSettings } from "@/lib/app-settings-api";
import { resolvePropertyBranding, type PropertyBranding } from "@/lib/branding";
import { DEFAULT_PROPERTY_ID } from "@/lib/property-domain";

/**
 * Single source of truth React hook for resolving any property's complete branding.
 * Pass `explicitPropertyId` on booking/folio pages so records always display their
 * owning hotel's identity even while the Owner views another property.
 */
export function usePropertyBranding(explicitPropertyId?: string | null): PropertyBranding {
  const { activePropertyId, properties } = useProperty();
  const targetId = (explicitPropertyId ?? "").trim() || activePropertyId || DEFAULT_PROPERTY_ID;
  const propertyRecord = properties.find((p) => p.id === targetId) ?? null;

  const { data: settings } = useQuery({
    queryKey: ["property-branding", targetId],
    queryFn: () => getBrandingSettings(targetId),
    staleTime: 5 * 60_000,
  });

  return resolvePropertyBranding(targetId, settings, undefined, propertyRecord);
}
