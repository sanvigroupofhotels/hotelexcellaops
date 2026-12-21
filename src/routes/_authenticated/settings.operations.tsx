import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_OPS,
  getOpsSettings, setOpsSettings, type OpsSettings,
  getHrSettings, setHrSettings, DEFAULT_HR_SETTINGS, type HrSettings,
} from "@/lib/app-settings-api";
import { useActivePropertyId, useProperty } from "@/context/property-context";
import { getPropertyDisplayName } from "@/lib/property-domain";
import { toast } from "sonner";
import { Loader2, MapPin } from "lucide-react";
import { AdminOnly } from "@/components/admin-only";

export const Route = createFileRoute("/_authenticated/settings/operations")({
  component: () => <AdminOnly><OpsPage /></AdminOnly>,
});

const inputCls = "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40";
const labelCls = "text-[11px] uppercase tracking-wider text-muted-foreground";

function OpsPage() {
  const qc = useQueryClient();
  const propertyId = useActivePropertyId();
  const { activeProperty } = useProperty();
  const propertyName = activeProperty?.name ?? getPropertyDisplayName(propertyId);
  const { data, isLoading } = useQuery({
    queryKey: ["ops-settings", propertyId],
    queryFn: () => getOpsSettings(propertyId),
  });
  const [draftState, setDraftState] = useState<{ propertyId: string; values: OpsSettings } | null>(null);
  useEffect(() => { if (data) setDraftState({ propertyId, values: data }); }, [data, propertyId]);
  const draft = draftState?.propertyId === propertyId ? draftState.values : null;
  const setDraft = (next: OpsSettings) => setDraftState({ propertyId, values: next });
  const save = useMutation({
    mutationFn: () => {
      if (!draft || draftState?.propertyId !== propertyId) throw new Error("Settings not loaded for this property");
      return setOpsSettings(draft, propertyId);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ops-settings"] });
      qc.invalidateQueries({ queryKey: ["ops-time-labels"] });
      qc.invalidateQueries({ queryKey: ["be"] });
      toast.success(`Saved operations settings for ${propertyName}`);
    },
    onError: (e: any) => toast.error(e.message),
  });
  if (isLoading || !draft) return <div className="luxe-card rounded-xl p-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>;
  return (
    <div className="space-y-6">
      <div className="luxe-card rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-lg md:text-xl">Operations</h3>
          <span className="rounded-full border border-gold/40 bg-gold/10 px-2.5 py-0.5 text-xs font-medium text-gold">{propertyName}</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Check-In Time"><input type="time" className={inputCls} value={draft.check_in_time} onChange={(e) => setDraft({ ...draft, check_in_time: e.target.value })} /></Field>
          <Field label="Check-Out Time"><input type="time" className={inputCls} value={draft.check_out_time} onChange={(e) => setDraft({ ...draft, check_out_time: e.target.value })} /></Field>
          <Field label="Currency"><input className={inputCls} value={draft.currency} onChange={(e) => setDraft({ ...draft, currency: e.target.value })} /></Field>
          <Field label="Timezone"><input className={inputCls} value={draft.timezone} onChange={(e) => setDraft({ ...draft, timezone: e.target.value })} /></Field>
          <Field label="Default GST / Tax Rate (%)"><input type="number" step="0.5" min="0" max="100" className={inputCls} value={draft.tax_rate_percent ?? 5} onChange={(e) => setDraft({ ...draft, tax_rate_percent: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} placeholder="5" /></Field>
          <Field label="Food GST Rate (%) · SAC 996331"><input type="number" step="0.5" min="0" max="100" className={inputCls} value={draft.food_tax_rate_percent ?? 5} onChange={(e) => setDraft({ ...draft, food_tax_rate_percent: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} placeholder="5" /></Field>
        </div>

        <div className="border-t border-border pt-4 space-y-3">
          <div>
            <h4 className="font-display text-base">Early Check-In &amp; Late Check-Out Standard Rates (₹)</h4>
            <p className="text-xs text-muted-foreground">
              Default slot fees used by the Guest Portal approval workflow and PMS booking charges for {propertyName}.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Field label="Early: 10 AM – 1 PM (₹)">
              <input
                type="number"
                min="0"
                step="50"
                className={inputCls}
                value={draft.early_check_in_rates?.["10-13"] ?? DEFAULT_OPS.early_check_in_rates!["10-13"]}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    early_check_in_rates: {
                      ...DEFAULT_OPS.early_check_in_rates!,
                      ...draft.early_check_in_rates,
                      "10-13": Math.max(0, Number(e.target.value) || 0),
                    },
                  })
                }
              />
            </Field>
            <Field label="Early: 8 AM – 10 AM (₹)">
              <input
                type="number"
                min="0"
                step="50"
                className={inputCls}
                value={draft.early_check_in_rates?.["8-10"] ?? DEFAULT_OPS.early_check_in_rates!["8-10"]}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    early_check_in_rates: {
                      ...DEFAULT_OPS.early_check_in_rates!,
                      ...draft.early_check_in_rates,
                      "8-10": Math.max(0, Number(e.target.value) || 0),
                    },
                  })
                }
              />
            </Field>
            <Field label="Early: 6 AM – 8 AM (₹)">
              <input
                type="number"
                min="0"
                step="50"
                className={inputCls}
                value={draft.early_check_in_rates?.["6-8"] ?? DEFAULT_OPS.early_check_in_rates!["6-8"]}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    early_check_in_rates: {
                      ...DEFAULT_OPS.early_check_in_rates!,
                      ...draft.early_check_in_rates,
                      "6-8": Math.max(0, Number(e.target.value) || 0),
                    },
                  })
                }
              />
            </Field>
            <Field label="Late: Up to 2 PM (₹)">
              <input
                type="number"
                min="0"
                step="50"
                className={inputCls}
                value={draft.late_check_out_rates?.["upto-2pm"] ?? DEFAULT_OPS.late_check_out_rates!["upto-2pm"]}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    late_check_out_rates: {
                      ...DEFAULT_OPS.late_check_out_rates!,
                      ...draft.late_check_out_rates,
                      "upto-2pm": Math.max(0, Number(e.target.value) || 0),
                    },
                  })
                }
              />
            </Field>
            <Field label="Late: 2 PM – 4 PM (₹)">
              <input
                type="number"
                min="0"
                step="50"
                className={inputCls}
                value={draft.late_check_out_rates?.["2-4pm"] ?? DEFAULT_OPS.late_check_out_rates!["2-4pm"]}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    late_check_out_rates: {
                      ...DEFAULT_OPS.late_check_out_rates!,
                      ...draft.late_check_out_rates,
                      "2-4pm": Math.max(0, Number(e.target.value) || 0),
                    },
                  })
                }
              />
            </Field>
            <Field label="Before 6 AM / After 4 PM">
              <input className={inputCls} value="Full Day Room Rate" disabled />
            </Field>
          </div>
        </div>

        <div className="border-t border-border pt-4 flex items-start justify-between gap-4">
          <div className="space-y-0.5">
            <h4 className="font-display text-base">Kitchen Order Tickets (KOT) Dispatch</h4>
            <p className="text-xs text-muted-foreground">
              Disabled by default. Enable only if your property uses KOT ticket numbers, KOT WhatsApp slips, or KOT receipts.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 cursor-pointer shrink-0 pt-1">
            <input
              type="checkbox"
              className="h-4 w-4 accent-gold rounded border-border"
              checked={Boolean(draft.enable_kot_dispatch)}
              onChange={(e) => setDraft({ ...draft, enable_kot_dispatch: e.target.checked })}
            />
            <span className="text-xs font-medium text-foreground">
              {draft.enable_kot_dispatch ? "Enabled" : "Disabled"}
            </span>
          </label>
        </div>
        <div className="flex justify-end pt-2">
          <button onClick={() => save.mutate()} disabled={save.isPending}
            className="inline-flex items-center gap-1.5 gold-gradient text-charcoal rounded-md px-5 py-2 text-xs font-medium disabled:opacity-60">
            {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
          </button>
        </div>
      </div>

      <HrOpsCard propertyId={propertyId} propertyName={propertyName} />
    </div>
  );
}

function HrOpsCard({ propertyId, propertyName }: { propertyId: string; propertyName: string }) {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["hr-settings", propertyId],
    queryFn: () => getHrSettings(propertyId),
  });
  const [hrState, setHrState] = useState<{ propertyId: string; values: HrSettings } | null>(null);
  useEffect(() => {
    if (data) setHrState({ propertyId, values: { ...DEFAULT_HR_SETTINGS, ...data } });
  }, [data, propertyId]);

  const draft = hrState?.propertyId === propertyId ? hrState.values : DEFAULT_HR_SETTINGS;
  const setDraft = (next: HrSettings) => setHrState({ propertyId, values: next });

  const save = useMutation({
    mutationFn: () => setHrSettings(draft, propertyId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["hr-settings", propertyId] });
      toast.success(`Saved HR & Kiosk settings for ${propertyName}`);
    },
    onError: (e: any) => toast.error(e.message ?? "Failed to save HR settings"),
  });

  function captureCurrentLocation() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      toast.error("Geolocation is not supported by this browser");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setDraft({
          ...draft,
          property_lat: Math.round(pos.coords.latitude * 1e6) / 1e6,
          property_lng: Math.round(pos.coords.longitude * 1e6) / 1e6,
        });
        toast.success("Captured hotel GPS coordinates");
      },
      (err) => toast.error(err.message || "Could not read current location"),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  return (
    <div className="luxe-card rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-lg md:text-xl">HR, Face Kiosk & Cashbook Sync</h3>
          <p className="text-xs text-muted-foreground">Geo-fence radius, face match threshold, and Cashbook expense categories.</p>
        </div>
        <button type="button" onClick={captureCurrentLocation}
          className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs hover:border-gold/50">
          <MapPin className="h-3.5 w-3.5 text-gold" /> Use Current Location
        </button>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" checked={draft.geo_fence_enabled} onChange={(e) => setDraft({ ...draft, geo_fence_enabled: e.target.checked })} />
          Require GPS Geo-Fence Check at Kiosk
        </label>
        <Field label="Property Latitude">
          <input type="number" step="0.000001" className={inputCls} value={draft.property_lat ?? ""} onChange={(e) => setDraft({ ...draft, property_lat: e.target.value === "" ? null : Number(e.target.value) })} placeholder="17.686815" />
        </Field>
        <Field label="Property Longitude">
          <input type="number" step="0.000001" className={inputCls} value={draft.property_lng ?? ""} onChange={(e) => setDraft({ ...draft, property_lng: e.target.value === "" ? null : Number(e.target.value) })} placeholder="83.218482" />
        </Field>
        <Field label="Geo-Fence Radius (meters)">
          <input type="number" min="25" max="5000" className={inputCls} value={draft.geo_radius_meters} onChange={(e) => setDraft({ ...draft, geo_radius_meters: Number(e.target.value) || 150 })} />
        </Field>
        <Field label={`Face Match Tolerance (${(draft.face_match_threshold ?? 0.45).toFixed(2)} — lower is stricter)`}>
          <div className="space-y-1">
            <input
              type="range"
              min="0.30"
              max="0.60"
              step="0.01"
              className="w-full accent-amber-400"
              value={draft.face_match_threshold ?? 0.45}
              onChange={(e) => setDraft({ ...draft, face_match_threshold: Number(e.target.value) || 0.45 })}
            />
            <div className="flex justify-between text-[10px] text-muted-foreground">
              <span>0.30 Strict</span>
              <span>0.45 Recommended</span>
              <span>0.60 Loose</span>
            </div>
          </div>
        </Field>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" checked={draft.liveness_required ?? true} onChange={(e) => setDraft({ ...draft, liveness_required: e.target.checked })} />
          Require Kiosk Anti-Spoofing Liveness Check (Eye-Blink / Micro-Motion)
        </label>
        <Field label="Salary Cashbook Expense Type">
          <input className={inputCls} value={draft.salary_expense_type} onChange={(e) => setDraft({ ...draft, salary_expense_type: e.target.value })} />
        </Field>
        <Field label="Advance Cashbook Expense Type">
          <input className={inputCls} value={draft.advance_expense_type} onChange={(e) => setDraft({ ...draft, advance_expense_type: e.target.value })} />
        </Field>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" checked={draft.auto_post_cashbook_default} onChange={(e) => setDraft({ ...draft, auto_post_cashbook_default: e.target.checked })} />
          Default "Post to Cashbook" ON for Cash Salary & Advance payouts
        </label>
      </div>
      <div className="flex justify-end pt-2">
        <button onClick={() => save.mutate()} disabled={save.isPending}
          className="inline-flex items-center gap-1.5 gold-gradient text-charcoal rounded-md px-5 py-2 text-xs font-medium disabled:opacity-60">
          {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save HR Settings
        </button>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (<div className="space-y-1.5"><div className={labelCls}>{label}</div>{children}</div>);
}
