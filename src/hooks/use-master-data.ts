import { useQuery } from "@tanstack/react-query";
import { listMasterData, type MasterCategory, type MasterDataRow } from "@/lib/master-data-api";
import { useActivePropertyId } from "@/context/property-context";

/**
 * useMasterData('lead_source') → returns active entries (label/value) for that category.
 * `fallback` is used if the table is empty (e.g. during initial deployment).
 */
export function useMasterData(category: MasterCategory | string, fallback: string[] = [], propertyIdOverride?: string | null) {
  const activePropertyId = useActivePropertyId();
  const propertyId = propertyIdOverride ?? activePropertyId;
  const q = useQuery({
    queryKey: ["master-data", category, propertyId],
    queryFn: () => listMasterData(category, propertyId),
    staleTime: 5 * 60 * 1000,
  });
  const rows: MasterDataRow[] = q.data ?? [];
  const active = rows.filter((r) => r.active);
  const baseValues = active.length > 0 ? active.map((r) => r.value) : fallback;
  const values =
    category === "lead_source"
      ? Array.from(new Set([...baseValues, ...fallback, "Shobhan", "Dileep", "Dilip"]))
      : baseValues;
  const labels: Record<string, string> = {};
  for (const r of active) labels[r.value] = r.label;
  if (category === "lead_source") {
    labels.Shobhan ??= "Shobhan";
    labels.Dileep ??= "Dileep";
    labels.Dilip ??= "Dilip";
  }
  return { values, labels, rows, isLoading: q.isLoading };
}
