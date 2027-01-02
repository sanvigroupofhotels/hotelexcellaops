import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Tag, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  getDirectPromoCodes,
  getEmailAutomationSettings,
  getPaymentSettings,
  getWabaSettings,
  setDirectPromoCodes,
  setEmailAutomationSettings,
  setPaymentSettings,
  setWabaSettings,
  DEFAULT_PAYMENT_SETTINGS,
  type PaymentSettings,
} from "@/lib/app-settings-api";
import { normalizePromoCode, type PromoCodeRule } from "@/lib/promo-codes";
import { DEFAULT_EMAIL_AUTOMATION_SETTINGS } from "@/lib/lifecycle-email-automation";
import { DEFAULT_WABA_SETTINGS, type WabaProviderId } from "@/lib/waba-provider";
import { useActivePropertyId, useProperty } from "@/context/property-context";
import { getPropertyDisplayName, normalizePropertyId } from "@/lib/property-domain";
import { AdminOnly } from "@/components/admin-only";

export const Route = createFileRoute("/_authenticated/settings/payment-settings")({
  component: () => <AdminOnly><PaymentSettingsPage /></AdminOnly>,
});

/**
 * Property-scoped Payment Settings. New bookings inherit these defaults; per-booking
 * values may override them in New Booking / Edit Booking. Moved out of
 * Master Data so payment configuration lives next to all other Settings.
 */
function PaymentSettingsPage() {
  const qc = useQueryClient();
  const propertyId = useActivePropertyId();
  const { activeProperty, isAllPropertiesMode } = useProperty();
  const propertyName = activeProperty?.name ?? getPropertyDisplayName(propertyId);
  const { data, isLoading } = useQuery({
    queryKey: ["app-settings", "payment_settings", propertyId],
    queryFn: () => getPaymentSettings(propertyId),
  });
  const [draftState, setDraftState] = useState<{ propertyId: string; values: PaymentSettings; dirty: boolean }>({
    propertyId,
    values: DEFAULT_PAYMENT_SETTINGS,
    dirty: false,
  });
  useEffect(() => {
    if (data) setDraftState({ propertyId, values: data, dirty: false });
  }, [data, propertyId]);

  const draft = draftState.propertyId === propertyId ? draftState.values : DEFAULT_PAYMENT_SETTINGS;
  const dirty = draftState.propertyId === propertyId && draftState.dirty;

  const save = useMutation({
    mutationFn: () => {
      if (draftState.propertyId !== propertyId) throw new Error("Settings not loaded for this property");
      return setPaymentSettings(draft, propertyId);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["app-settings", "payment_settings"] });
      qc.invalidateQueries({ queryKey: ["be"] });
      setDraftState((s) => ({ ...s, dirty: false }));
      toast.success(`Payment settings saved for ${propertyName}`);
    },
    onError: (e: any) => toast.error(e.message ?? "Save failed"),
  });
  const update = (patch: Partial<PaymentSettings>) =>
    setDraftState((s) => ({ propertyId, values: { ...(s.propertyId === propertyId ? s.values : DEFAULT_PAYMENT_SETTINGS), ...patch }, dirty: true }));

  if (isLoading || draftState.propertyId !== propertyId) {
    return (
      <div className="luxe-card rounded-xl p-6 flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
      </div>
    );
  }

  return (
    <div className="luxe-card rounded-xl p-5 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-display text-lg md:text-xl">Payment Settings</h3>
          <p className="text-xs text-muted-foreground">
            Default payment options applied to every new booking at {propertyName}. Each booking can override these values
            from <span className="text-foreground">New Booking</span> and <span className="text-foreground">Edit Booking</span>.
          </p>
        </div>
        <span className="rounded-full border border-gold/40 bg-gold/10 px-2.5 py-0.5 text-xs font-medium text-gold">{propertyName}</span>
      </div>

      <div className="space-y-3">
        <ToggleRow label="Allow Full Payment" sub="Guest can pay the full balance via Razorpay"
          checked={draft.allow_full_payment} onChange={(v) => update({ allow_full_payment: v })} />
        <ToggleRow label="Allow Part Payment" sub="Guest can pay a partial advance via Razorpay"
          checked={draft.allow_part_payment} onChange={(v) => update({ allow_part_payment: v })} />
        <div className="flex items-center justify-between gap-3 py-1">
          <div>
            <div className="text-sm">Default Part Payment Percentage</div>
            <div className="text-[11px] text-muted-foreground">Pre-fills the part-payment amount in the Guest Portal.</div>
          </div>
          <div className="flex items-center gap-1">
            <input
              type="text" inputMode="numeric" pattern="[0-9]*"
              value={draft.default_part_percent === 0 ? "" : String(draft.default_part_percent)}
              onChange={(e) => {
                const raw = e.target.value.replace(/[^0-9]/g, "");
                if (raw === "") { update({ default_part_percent: 0 }); return; }
                update({ default_part_percent: Math.min(100, Number(raw)) });
              }}
              className="w-16 bg-input/60 border border-border rounded-md px-2 py-1.5 text-sm text-right" />
            <span className="text-xs text-muted-foreground">%</span>
          </div>
        </div>
        <ToggleRow label="Allow Pay At Hotel" sub="Guest can skip online payment and pay on arrival"
          checked={draft.allow_pay_at_hotel} onChange={(v) => update({ allow_pay_at_hotel: v })} />
      </div>

      <div className="flex justify-end gap-2 pt-2">
        <button onClick={() => save.mutate()} disabled={!dirty || save.isPending}
          className="inline-flex items-center gap-1.5 gold-gradient text-charcoal rounded-md px-5 py-2 text-xs font-medium disabled:opacity-50">
          {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
        </button>
      </div>

      <DirectPromoCodesCard propertyId={propertyId} propertyName={propertyName} isAllProperties={isAllPropertiesMode} />
      <LifecycleAutomationCard propertyId={propertyId} propertyName={propertyName} isAllProperties={isAllPropertiesMode} />
    </div>
  );
}

function DirectPromoCodesCard({
  propertyId,
  propertyName,
  isAllProperties,
}: {
  propertyId: string;
  propertyName: string;
  isAllProperties: boolean;
}) {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["app-settings", "direct_promo_codes", propertyId],
    queryFn: () => getDirectPromoCodes(propertyId),
    enabled: !isAllProperties,
  });
  const [newCode, setNewCode] = useState("");
  const [newType, setNewType] = useState<"percent" | "fixed">("percent");
  const [newValue, setNewValue] = useState("5");
  const [newMin, setNewMin] = useState("");
  const [newIsPublic, setNewIsPublic] = useState(false);

  const rules = data?.rules ?? [];
  const persist = useMutation({
    mutationFn: (nextRules: PromoCodeRule[]) => setDirectPromoCodes({ rules: nextRules }, propertyId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["app-settings", "direct_promo_codes", propertyId] });
      toast.success(`Promo codes updated for ${propertyName}`);
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to update promo codes"),
  });

  const handleAdd = () => {
    const code = normalizePromoCode(newCode);
    const val = Number(newValue);
    if (!code) return toast.error("Enter a promo code (e.g. DIRECT5)");
    if (!Number.isFinite(val) || val <= 0) return toast.error("Enter a positive discount value");
    if (rules.some((r) => r.code === code)) return toast.error(`${code} already exists for ${propertyName}`);
    const minAmt = Number(newMin);
    const next: PromoCodeRule[] = [
      ...rules,
      {
        code,
        active: true,
        isPublic: newIsPublic,
        discountType: newType,
        discountValue: Math.round(val),
        ...(Number.isFinite(minAmt) && minAmt > 0 ? { minBookingAmount: Math.round(minAmt) } : {}),
      },
    ];
    persist.mutate(next);
    setNewCode("");
    setNewMin("");
    setNewIsPublic(false);
  };

  return (
    <div className="border-t border-border pt-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-display text-base flex items-center gap-1.5">
            <Tag className="h-4 w-4 text-gold" /> Direct-Booking Promo Codes ({propertyName})
          </h4>
          <p className="text-xs text-muted-foreground">
            Repeat &amp; win-back promo codes validated on /booknow and suggested in Follow-Up Queue drafts.
          </p>
        </div>
      </div>

      {isAllProperties ? (
        <p className="text-xs text-muted-foreground italic">
          Select Hotel Excella or The Sunrise Inn in the property switcher to manage promo codes.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
        <input
          value={newCode}
          onChange={(e) => setNewCode(e.target.value.toUpperCase())}
          placeholder="Code (e.g. DIRECT5)"
          className="bg-input/60 border border-border rounded-md px-2.5 py-1.5 text-xs font-mono"
        />
        <select
          value={newType}
          onChange={(e) => setNewType(e.target.value as "percent" | "fixed")}
          className="bg-input/60 border border-border rounded-md px-2.5 py-1.5 text-xs"
        >
          <option value="percent">% Off</option>
          <option value="fixed">₹ Fixed Off</option>
        </select>
        <input
          type="number"
          min={1}
          value={newValue}
          onChange={(e) => setNewValue(e.target.value)}
          placeholder="Value"
          className="bg-input/60 border border-border rounded-md px-2.5 py-1.5 text-xs"
        />
        <input
          type="number"
          min={0}
          value={newMin}
          onChange={(e) => setNewMin(e.target.value)}
          placeholder="Min ₹ (optional)"
          className="bg-input/60 border border-border rounded-md px-2.5 py-1.5 text-xs"
        />
        <select
          value={newIsPublic ? "public" : "private"}
          onChange={(e) => setNewIsPublic(e.target.value === "public")}
          aria-label="Promo visibility"
          className="bg-input/60 border border-border rounded-md px-2.5 py-1.5 text-xs"
        >
          <option value="private">Private (Share-only)</option>
          <option value="public">Public (On /booknow)</option>
        </select>
        <button
          type="button"
          onClick={handleAdd}
          disabled={persist.isPending}
          className="inline-flex items-center justify-center gap-1 rounded-md border border-gold/40 bg-gold-soft px-3 py-1.5 text-xs font-medium text-gold hover:bg-gold/15"
        >
          <Plus className="h-3.5 w-3.5" /> Add Code
        </button>
      </div>

      {rules.length === 0 ? (
        <p className="text-xs text-muted-foreground italic">No promo codes configured for {propertyName} yet.</p>
      ) : (
        <div className="space-y-2">
          {rules.map((rule) => (
            <div key={rule.code} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-secondary/20 px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-mono font-semibold text-gold">{rule.code}</span>
                <span>
                  {rule.discountType === "percent" ? `${rule.discountValue}% off` : `₹${rule.discountValue} off`}
                </span>
                {rule.minBookingAmount && (
                  <span className="text-muted-foreground">· Min ₹{rule.minBookingAmount.toLocaleString("en-IN")}</span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    persist.mutate(rules.map((r) => (r.code === rule.code ? { ...r, isPublic: !r.isPublic } : r)))
                  }
                  className={`px-2 py-0.5 rounded border text-[11px] ${
                    rule.isPublic
                      ? "border-gold/50 bg-gold-soft text-gold"
                      : "border-border text-muted-foreground"
                  }`}
                  title={rule.isPublic ? "Listed as 1-tap chip on /booknow" : "Hidden from /booknow; share manually"}
                >
                  {rule.isPublic ? "Public" : "Private"}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    persist.mutate(rules.map((r) => (r.code === rule.code ? { ...r, active: !r.active } : r)))
                  }
                  className={`px-2 py-0.5 rounded border text-[11px] ${
                    rule.active
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-500"
                      : "border-border text-muted-foreground"
                  }`}
                >
                  {rule.active ? "Active" : "Paused"}
                </button>
                <button
                  type="button"
                  onClick={() => persist.mutate(rules.filter((r) => r.code !== rule.code))}
                  className="p-1 text-muted-foreground hover:text-destructive"
                  title="Remove promo code"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
        </>
      )}
    </div>
  );
}

function LifecycleAutomationCard({
  propertyId,
  propertyName,
  isAllProperties,
}: {
  propertyId: string;
  propertyName: string;
  isAllProperties: boolean;
}) {
  const qc = useQueryClient();
  const emailQ = useQuery({
    queryKey: ["app-settings", "lifecycle_email_automation", propertyId],
    queryFn: () => getEmailAutomationSettings(propertyId),
    enabled: !isAllProperties,
  });
  const wabaQ = useQuery({
    queryKey: ["app-settings", "waba_settings", propertyId],
    queryFn: () => getWabaSettings(propertyId),
    enabled: !isAllProperties,
  });

  const emailSettings = emailQ.data ?? DEFAULT_EMAIL_AUTOMATION_SETTINGS;
  const wabaSettings = wabaQ.data ?? DEFAULT_WABA_SETTINGS;

  const saveEmail = useMutation({
    mutationFn: (next: typeof emailSettings) => setEmailAutomationSettings(next, propertyId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["app-settings", "lifecycle_email_automation", propertyId] });
      toast.success(`Email automation saved for ${propertyName}`);
    },
    onError: (e: any) => toast.error(e?.message ?? "Save failed"),
  });

  const saveWaba = useMutation({
    mutationFn: (next: typeof wabaSettings) => setWabaSettings(next, propertyId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["app-settings", "waba_settings", propertyId] });
      toast.success(`WhatsApp API settings saved for ${propertyName}`);
    },
    onError: (e: any) => toast.error(e?.message ?? "Save failed"),
  });

  return (
    <div className="border-t border-border pt-5 space-y-4">
      <div>
        <h4 className="font-display text-base">Lifecycle Automation &amp; WhatsApp API ({propertyName})</h4>
        <p className="text-xs text-muted-foreground">
          Phase 2 automated emails and Phase 3 WhatsApp Business API templates (stays disabled until enabled and WABA_API_KEY is configured).
        </p>
      </div>
      {isAllProperties ? (
        <p className="text-xs text-muted-foreground italic">
          Select Hotel Excella or The Sunrise Inn in the property switcher to configure automation.
        </p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-lg border border-border/70 p-3.5 space-y-2.5">
            <div className="text-xs font-semibold uppercase tracking-wider text-gold">Automated Emails (Phase 2)</div>
            <ToggleRow
              label="Enable Automated Lifecycle Emails"
              sub="Sends only to guests who haven't opted out of Email"
              checked={emailSettings.enabled}
              onChange={(v) => saveEmail.mutate({ ...emailSettings, enabled: v })}
            />
            <ToggleRow
              label="Pre-Arrival Reminder"
              checked={emailSettings.preArrivalEnabled}
              onChange={(v) => saveEmail.mutate({ ...emailSettings, preArrivalEnabled: v })}
            />
            <ToggleRow
              label="Post-Stay Review Invite"
              checked={emailSettings.postStayReviewEnabled}
              onChange={(v) => saveEmail.mutate({ ...emailSettings, postStayReviewEnabled: v })}
            />
            <input
              defaultValue={emailSettings.verifiedSenderEmail ?? ""}
              key={`sender-${propertyId}-${emailSettings.verifiedSenderEmail ?? ""}`}
              onBlur={(e) => {
                const val = e.target.value.trim();
                if (val !== (emailSettings.verifiedSenderEmail ?? "")) {
                  saveEmail.mutate({ ...emailSettings, verifiedSenderEmail: val });
                }
              }}
              placeholder={
                normalizePropertyId(propertyId) === "hotel-excella"
                  ? "Custom sender email (optional for Hotel Excella)"
                  : `Verified sender email (required for ${getPropertyDisplayName(normalizePropertyId(propertyId))})`
              }
              className="w-full bg-input/60 border border-border rounded-md px-2.5 py-1.5 text-xs"
            />
          </div>

          <div className="rounded-lg border border-border/70 p-3.5 space-y-2.5">
            <div className="text-xs font-semibold uppercase tracking-wider text-gold">WhatsApp Business API (Phase 3)</div>
            <ToggleRow
              label="Enable WABA Auto-Send"
              sub="Strictly sends only to WhatsApp Opted-in (TRUE) guests"
              checked={wabaSettings.enabled}
              onChange={(v) => saveWaba.mutate({ ...wabaSettings, enabled: v })}
            />
            <select
              value={wabaSettings.provider}
              onChange={(e) => saveWaba.mutate({ ...wabaSettings, provider: e.target.value as WabaProviderId })}
              className="w-full bg-input/60 border border-border rounded-md px-2.5 py-1.5 text-xs"
            >
              <option value="aisensy">AiSensy</option>
              <option value="interakt">Interakt</option>
              <option value="wati">Wati</option>
              <option value="meta_cloud">Meta Cloud API</option>
            </select>
            <input
              defaultValue={wabaSettings.templates.pre_arrival}
              key={`pre-${propertyId}-${wabaSettings.templates.pre_arrival}`}
              onBlur={(e) => {
                const val = e.target.value.trim();
                if (val !== wabaSettings.templates.pre_arrival) {
                  saveWaba.mutate({
                    ...wabaSettings,
                    templates: { ...wabaSettings.templates, pre_arrival: val },
                  });
                }
              }}
              placeholder="Pre-Arrival template name"
              className="w-full bg-input/60 border border-border rounded-md px-2.5 py-1.5 text-xs font-mono"
            />
            <input
              defaultValue={wabaSettings.templates.post_stay_review}
              key={`post-${propertyId}-${wabaSettings.templates.post_stay_review}`}
              onBlur={(e) => {
                const val = e.target.value.trim();
                if (val !== wabaSettings.templates.post_stay_review) {
                  saveWaba.mutate({
                    ...wabaSettings,
                    templates: { ...wabaSettings.templates, post_stay_review: val },
                  });
                }
              }}
              placeholder="Post-Stay Review template name"
              className="w-full bg-input/60 border border-border rounded-md px-2.5 py-1.5 text-xs font-mono"
            />
          </div>
        </div>
      )}
    </div>
  );
}

function ToggleRow({ label, sub, checked, onChange }: { label: string; sub?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start justify-between gap-3 cursor-pointer py-1">
      <div className="min-w-0">
        <div className="text-sm font-medium">{label}</div>
        {sub && <div className="text-[11px] text-muted-foreground">{sub}</div>}
      </div>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)}
        className="mt-1 h-4 w-4 accent-gold shrink-0" />
    </label>
  );
}
