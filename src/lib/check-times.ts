/**
 * Hotel Check-In / Check-Out time helper.
 *
 * Reads from app_settings.ops (see app-settings-api.ts) and caches the values
 * in module scope so synchronous message builders (WhatsApp / Email / PDFs)
 * can read formatted labels without async plumbing.
 *
 * - hydrateOpsTimes()      — kicks off the fetch (called on import + by hook).
 * - getOpsTimeLabels()     — sync, returns formatted "1:00 PM" / "11:00 AM".
 * - useOpsTimeLabels()     — React hook (TanStack Query) for reactive UI.
 */
import { useQuery } from "@tanstack/react-query";
import { getOpsSettings, DEFAULT_OPS } from "@/lib/app-settings-api";
import { formatHotelTime } from "@/lib/time-format";
import { DEFAULT_PROPERTY_ID, normalizePropertyId } from "@/lib/property-domain";
import { getActivePropertyIdSnapshot, useActivePropertyId } from "@/context/property-context";

type Labels = { checkIn: string; checkOut: string; checkInRaw: string; checkOutRaw: string };

const DEFAULT_LABELS: Labels = format(DEFAULT_OPS.check_in_time, DEFAULT_OPS.check_out_time);
const cacheByProperty = new Map<string, Labels>();
const inflightByProperty = new Map<string, Promise<Labels>>();

function format(inT: string, outT: string): Labels {
  return {
    checkIn: formatHotelTime(inT),
    checkOut: formatHotelTime(outT),
    checkInRaw: inT,
    checkOutRaw: outT,
  };
}

export function getOpsTimeLabels(propertyId?: string | null): Labels {
  const pid = normalizePropertyId(propertyId ?? getActivePropertyIdSnapshot());
  if (!cacheByProperty.has(pid)) void hydrateOpsTimes(pid);
  return cacheByProperty.get(pid) ?? DEFAULT_LABELS;
}

export async function hydrateOpsTimes(propertyId?: string | null): Promise<Labels> {
  const pid = normalizePropertyId(propertyId ?? getActivePropertyIdSnapshot());
  const existing = inflightByProperty.get(pid);
  if (existing) return existing;
  const p = (async () => {
    let result = cacheByProperty.get(pid) ?? DEFAULT_LABELS;
    try {
      const s = await getOpsSettings(pid);
      result = format(s.check_in_time || DEFAULT_OPS.check_in_time, s.check_out_time || DEFAULT_OPS.check_out_time);
      cacheByProperty.set(pid, result);
    } catch {/* keep defaults */}
    return result;
  })();
  inflightByProperty.set(pid, p);
  try { return await p; } finally { inflightByProperty.delete(pid); }
}

export function useOpsTimeLabels(enabled = true, explicitPropertyId?: string | null): Labels {
  const activePropertyId = useActivePropertyId();
  const pid = normalizePropertyId(explicitPropertyId ?? activePropertyId ?? DEFAULT_PROPERTY_ID);
  const { data } = useQuery({
    queryKey: ["ops-time-labels", pid],
    queryFn: async () => hydrateOpsTimes(pid),
    enabled,
    staleTime: 5 * 60 * 1000,
    initialData: () => cacheByProperty.get(pid) ?? DEFAULT_LABELS,
  });
  return data;
}
