import { createFileRoute, Link, useParams } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { AdminOnly } from "@/components/admin-only";
import {
  getIntegration, updateIntegration, listIntegrationRuns,
  getIntegrationPropertyId,
  PROVIDER_LABELS, TYPE_LABELS,
  type IntegrationStatus,
} from "@/lib/integrations-api";
import { useProperty } from "@/context/property-context";
import { usePropertyRoomTypes } from "@/hooks/use-property-room-types";
import { ArrowLeft, ChevronDown, ChevronRight, Loader2, AlertTriangle, RefreshCw, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_OTA_CATEGORY_MAP,
  DEFAULT_SUNRISE_CATEGORY_MAP,
  defaultRoomCategoryMapForProperty,
  otaCategoryMapSchema,
  resolveOtaRooms,
  normalizeSenderEmails,
} from "@/lib/ota-import-rules";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/_authenticated/settings_/integrations/$id")({
  head: () => ({ meta: [
    { title: "OTA Integration Settings — Hotel Excella" },
    { name: "description", content: "Configure OTA email fields, room categories and booking sync." },
    { property: "og:title", content: "OTA Integration Settings — Hotel Excella" },
    { property: "og:description", content: "Manage room mappings and OTA booking imports." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: IntegrationDetailPage,
});

const inputCls = "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40";
const labelCls = "text-[11px] uppercase tracking-wider text-muted-foreground";

type SyncDebugResponse = {
  dryRun?: boolean;
  gmail_account?: string | null;
  gmail_access_mode?: "full" | "metadata_only";
  query: string;
  scanned: number;
  matched: number;
  parsed: number;
  created: number;
  updated: number;
  target_booking_id?: string | null;
  target_booking_pms_id?: string | null;
  last_booking_id?: string | null;
  errors?: string[];
  parser_errors?: string[];
  first_5_email_subjects_seen?: { date?: string; from: string; subject: string }[];
  diagnostic_searches?: { query: string; count: number; resultSizeEstimate: number; samples: { from: string; subject: string }[]; error?: string }[];
  traces?: Array<{
    external_ref: string;
    gmail_message_id: string;
    subject: string;
    action: string;
    already_in_pms?: boolean;
    existing_booking_id?: string | null;
    mapped_room_type?: string;
    mapped_rooms?: number;
    parsed_payload: Record<string, unknown>;
    database_payload: Record<string, unknown>;
    customer_payload: Record<string, unknown> | null;
    contact_repair_payload?: Record<string, unknown> | null;
  }>;
};

// Advanced field mapping keys → friendly label
const FIELD_KEYS: { key: string; label: string; defaults: string }[] = [
  { key: "booking_id", label: "Booking ID", defaults: "Booking ID, Booking Reference, Booking No, Booking Number" },
  { key: "guest_name", label: "Guest Name", defaults: "Guest Name, Name" },
  { key: "mobile", label: "Mobile", defaults: "Mobile, Phone, Contact" },
  { key: "email", label: "Email", defaults: "Email" },
  { key: "check_in", label: "Check-In", defaults: "Check In, Check-In, Arrival, Arrival Date" },
  { key: "check_out", label: "Check-Out", defaults: "Check Out, Check-Out, Departure, Departure Date" },
  { key: "guests", label: "Guest Count", defaults: "Guests, Adults, Guest Count" },
  { key: "room_details", label: "Room Name", defaults: "Room Name, Room Type, Room Details" },
  { key: "rooms", label: "Number of Rooms", defaults: "Number of Rooms, Rooms, No of Rooms, Total Rooms, Room Count" },
  { key: "payment_mode", label: "Payment Mode", defaults: "Payment Mode, Payment Type, Mode of Payment, Payment Method" },
  { key: "room_charges", label: "Room Charges", defaults: "Room Charges, Room Total, Room Tariff, Room Price" },
  { key: "subtotal", label: "Subtotal", defaults: "Subtotal, Sub Total, Sub-Total" },
  { key: "discount", label: "Discount", defaults: "Discount, Discount Amount, Coupon Discount" },
  { key: "taxable_amount", label: "Taxable Amount", defaults: "Taxable Amount, Taxable Value, Net Amount" },
  { key: "tax", label: "Tax (5%)", defaults: "Tax, Taxes, GST, Total Tax" },
  { key: "total_amount", label: "Total Amount", defaults: "Discounted Total, Total Amount, Grand Total, Total Price" },
  { key: "amount_paid", label: "Amount Paid", defaults: "Amount Paid, Paid" },
  { key: "balance_due", label: "Balance Due", defaults: "Balance Due, Balance" },
  { key: "booking_status", label: "Booking Status", defaults: "Booking Status, Status" },
  { key: "special_requests", label: "Special Request", defaults: "Special Requests, Guest Requests, Notes" },
];

function IntegrationDetailPage() {
  const { id } = useParams({ from: "/_authenticated/settings_/integrations/$id" });
  return (
    <AdminOnly>
      <Topbar title="Integration" subtitle="Configure provider and view sync history" />
      <Content id={id} />
    </AdminOnly>
  );
}

function Content({ id }: { id: string }) {
  const qc = useQueryClient();
  const { properties } = useProperty();
  const { data: row, isLoading } = useQuery({ queryKey: ["integration", id], queryFn: () => getIntegration(id) });
  const { data: runs = [] } = useQuery({ queryKey: ["integration-runs", id], queryFn: () => listIntegrationRuns(id) });

  const [name, setName] = useState("");
  const [status, setStatus] = useState<IntegrationStatus>("draft");
  const [propertyId, setPropertyId] = useState("hotel-excella");
  const [senderEmail, setSenderEmail] = useState("");
  const [inboxEmail, setInboxEmail] = useState("");
  const [lookbackDays, setLookbackDays] = useState<number>(7);
  const [subjectFilters, setSubjectFilters] = useState("");
  const [leadSource, setLeadSource] = useState("");
  const [allowUpdates, setAllowUpdates] = useState(false);
  const [taxRate, setTaxRate] = useState<number>(5);
  const [fieldLabels, setFieldLabels] = useState<Record<string, string>>({});
  const [categoryMap, setCategoryMap] = useState<[string, string][]>([]);
  const propertyRoomTypes = usePropertyRoomTypes(propertyId);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);
  const [rawConfig, setRawConfig] = useState("{}");

  const [manualBookingId, setManualBookingId] = useState("");
  const [manualPhone, setManualPhone] = useState("");
  const [allowResync, setAllowResync] = useState(false);
  const [forceSyncRescan, setForceSyncRescan] = useState(false);
  const [manualResult, setManualResult] = useState<(SyncDebugResponse & { dryRun: boolean }) | null>(null);
  const [manualPendingMode, setManualPendingMode] = useState<"preview" | "import" | null>(null);

  useEffect(() => {
    if (!row) return;
    const cfg = (row.config ?? {}) as any;
    const pid = getIntegrationPropertyId(row);
    setName(row.name);
    setStatus(row.status);
    setPropertyId(pid);
    setSenderEmail(normalizeSenderEmails(cfg.sender_emails, cfg.sender_email).join(", "));
    setInboxEmail(cfg.inbox_email ?? "");
    setLookbackDays(typeof cfg.lookback_days === "number" ? cfg.lookback_days : 14);
    setSubjectFilters(Array.isArray(cfg.subject_filters) ? cfg.subject_filters.join(", ") : "");
    setLeadSource(cfg.lead_source ?? PROVIDER_LABELS[row.provider] ?? "");
    setAllowUpdates(cfg.allow_updates !== false);
    setTaxRate(
      typeof cfg.tax_rate === "number"
        ? cfg.tax_rate <= 1 ? cfg.tax_rate * 100 : cfg.tax_rate
        : 5,
    );
    const fl = (cfg.field_labels ?? {}) as Record<string, string | string[]>;
    const normalized: Record<string, string> = {};
    for (const f of FIELD_KEYS) {
      const v = fl[f.key];
      normalized[f.key] = Array.isArray(v) ? v.join(", ") : (typeof v === "string" ? v : "");
    }
    setFieldLabels(normalized);
    setCategoryMap(Object.entries(cfg.room_category_mappings ?? defaultRoomCategoryMapForProperty(pid)));
    setRawConfig(JSON.stringify(cfg, null, 2));
  }, [row]);

  const buildConfig = () => {
    const fl: Record<string, string[]> = {};
    for (const f of FIELD_KEYS) {
      const arr = (fieldLabels[f.key] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      if (arr.length) fl[f.key] = arr;
    }
    const parsedSenders = normalizeSenderEmails(senderEmail);
    return {
      ...(row?.config ?? {}),
      property_id: propertyId || "hotel-excella",
      sender_emails: parsedSenders,
      sender_email: parsedSenders[0] || undefined,
      inbox_email: inboxEmail.trim() || undefined,
      lookback_days: lookbackDays,
      subject_filters: subjectFilters.split(",").map((s) => s.trim()).filter(Boolean),
      lead_source: leadSource.trim() || undefined,
      allow_updates: allowUpdates,
      tax_rate: Number.isFinite(taxRate) ? Number((taxRate / 100).toFixed(4)) : 0.05,
      field_labels: fl,
      room_category_mappings: otaCategoryMapSchema.parse(
        Object.fromEntries(categoryMap.filter(([label, target]) => label.trim() && target.trim())),
      ),
    };
  };

  const save = useMutation({
    mutationFn: () => updateIntegration(id, { name, status, config: buildConfig() }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["integration", id] }); toast.success("Saved"); },
    onError: (e: any) => toast.error(e.message),
  });

  const runSync = useMutation({
    mutationFn: async () => {
      const { data: { session } } = await supabase.auth.getSession();
      const params = new URLSearchParams({ debug: "1", integration_id: id });
      if (forceSyncRescan) params.set("force_resync", "1");
      const res = await fetch(`/api/public/ota-email-sync?${params.toString()}`, { method: "POST", headers: { Authorization: `Bearer ${session?.access_token ?? ""}` } });
      const data = await res.json().catch(() => ({}));
      if (data?.gmail_access_mode === "metadata_only") return data as SyncDebugResponse;
      if (!res.ok || !data.ok) throw new Error(data.error || `Sync failed (${res.status})`);
      return data as SyncDebugResponse;
    },
    onSuccess: (d) => {
      qc.invalidateQueries({ queryKey: ["integration", id] });
      qc.invalidateQueries({ queryKey: ["integration-runs", id] });
      if (d.gmail_access_mode === "metadata_only") {
        toast.error("Gmail token is metadata-only — sync stopped before import");
        return;
      }
      toast.success(`Sync done · scanned ${d.scanned} · created ${d.created} · updated ${d.updated}`);
    },
    onError: (e: any) => toast.error(e.message),
  });

  // Dry-run preview: hits the same endpoint with dryRun=1 — same Gmail fetch
  // + parser + dedupe, no writes. Result shows "Would Create" / "Would
  // Update" counts so staff can decide whether to import for real.
  const runPreview = useMutation({
    mutationFn: async () => {
      const { data: { session } } = await supabase.auth.getSession();
      const params = new URLSearchParams({ debug: "1", dryRun: "1", integration_id: id });
      if (forceSyncRescan) params.set("force_resync", "1");
      const res = await fetch(`/api/public/ota-email-sync?${params.toString()}`, { method: "POST", headers: { Authorization: `Bearer ${session?.access_token ?? ""}` } });
      const data = await res.json().catch(() => ({}));
      if (data?.gmail_access_mode === "metadata_only") return data as SyncDebugResponse & { dryRun: boolean };
      if (!res.ok || !data.ok) throw new Error(data.error || `Preview failed (${res.status})`);
      return data as SyncDebugResponse & { dryRun: boolean };
    },
    onSuccess: (d) => {
      if (d.gmail_access_mode === "metadata_only") {
        toast.error("Gmail token is metadata-only — preview stopped at header scan");
        return;
      }
      toast.success(`Preview · scanned ${d.scanned} · would create ${d.created} · would update ${d.updated}`);
    },
    onError: (e: any) => toast.error(e.message),
  });

  const runManualImportMutation = useMutation({
    mutationFn: async (isDryRun: boolean) => {
      const ref = manualBookingId.trim();
      if (!ref) throw new Error("Enter an OTA Booking ID");
      setManualPendingMode(isDryRun ? "preview" : "import");
      const { data: { session } } = await supabase.auth.getSession();
      const params = new URLSearchParams({
        debug: "1",
        integration_id: id,
        booking_id: ref,
      });
      if (isDryRun) params.set("dryRun", "1");
      if (manualPhone.trim()) params.set("phone", manualPhone.trim());
      if (allowResync) params.set("force_resync", "1");

      const res = await fetch(`/api/public/ota-email-sync?${params.toString()}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session?.access_token ?? ""}` },
      });
      const data = await res.json().catch(() => ({}));
      if (data?.gmail_access_mode === "metadata_only") return data as SyncDebugResponse & { dryRun: boolean };
      if (!res.ok || !data.ok) throw new Error(data.error || `Request failed (${res.status})`);
      return data as SyncDebugResponse & { dryRun: boolean };
    },
    onSuccess: (d, isDryRun) => {
      setManualResult(d);
      if (d.gmail_access_mode === "metadata_only") {
        toast.error("Gmail token is metadata-only — search stopped before reading body");
        return;
      }
      if (!isDryRun) {
        qc.invalidateQueries({ queryKey: ["integration", id] });
        qc.invalidateQueries({ queryKey: ["integration-runs", id] });
        qc.invalidateQueries({ queryKey: ["bookings"] });
      }
      if (d.parsed === 0) {
        toast.warning(`No email matched booking ID "${manualBookingId.trim()}"`);
      } else if (isDryRun) {
        toast.success(`Preview loaded for ${manualBookingId.trim()}`);
      } else if (d.created > 0) {
        toast.success(`Imported booking ${manualBookingId.trim()}`);
      } else if (d.updated > 0) {
        toast.success(`Updated booking ${manualBookingId.trim()}`);
      } else {
        toast.info(`Booking ${manualBookingId.trim()} already exists in PMS`);
      }
    },
    onError: (e: any) => toast.error(e.message),
    onSettled: () => setManualPendingMode(null),
  });

  const isPreviewPending = manualPendingMode === "preview" && runManualImportMutation.isPending;
  const isImportPending = manualPendingMode === "import" && runManualImportMutation.isPending;
  const isManualLoading = runManualImportMutation.isPending;
  const runManualImport = (isDryRun: boolean) => runManualImportMutation.mutate(isDryRun);

  const debugInfo = useMemo<Partial<SyncDebugResponse & { dryRun: boolean }> | null>(() => {
    if (runPreview.data) return runPreview.data;
    if (runSync.data) return runSync.data;
    return null;
  }, [runSync.data, runPreview.data]);

  if (isLoading || !row) return <div className="p-8"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>;

  const matchedTrace = (manualResult?.traces ?? [])[0] ?? null;
  const matchedParsed = (matchedTrace?.parsed_payload ?? {}) as Record<string, any>;
  const manualPmsId =
    manualResult?.target_booking_pms_id ||
    matchedTrace?.existing_booking_id ||
    manualResult?.last_booking_id ||
    null;
  const manualMappedCategory = (() => {
    if (matchedTrace?.mapped_room_type) return matchedTrace.mapped_room_type;
    const rawDetails = String(matchedParsed.room_details ?? "").trim();
    if (!rawDetails) return "—";
    try {
      const parsedMap = Object.fromEntries(categoryMap.filter(([k, v]) => k.trim() && v.trim()));
      return resolveOtaRooms(rawDetails, null, Object.keys(parsedMap).length ? parsedMap : undefined).room_type;
    } catch {
      return rawDetails;
    }
  })();

  return (
    <div className="px-4 md:px-6 py-5 md:py-8 max-w-[1100px] space-y-5">
      <Link to="/settings" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-3.5 w-3.5" /> Back to Settings
      </Link>

      {row.type === "email_parser" && (
        <div className="luxe-card rounded-xl p-5 space-y-4 border border-gold/30">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h3 className="font-display text-lg font-medium text-foreground">Manual Booking Import</h3>
              <p className="text-xs text-muted-foreground">
                Search Gmail for a specific OTA booking voucher (bypasses date lookback limits).
              </p>
            </div>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-gold/10 text-gold border border-gold/30">
              Exact Reference Search
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-muted-foreground block mb-1">
                OTA Booking ID <span className="text-destructive">*</span>
              </label>
              <input
                className={inputCls}
                placeholder="e.g. WJMJOB"
                value={manualBookingId}
                onChange={(e) => setManualBookingId(e.target.value.trim().toUpperCase())}
              />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground block mb-1">
                Guest Mobile Number <span className="text-muted-foreground font-normal">(Optional)</span>
              </label>
              <input
                className={inputCls}
                placeholder="e.g. 9677356605"
                value={manualPhone}
                onChange={(e) => setManualPhone(e.target.value.trim())}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={allowResync}
                onChange={(e) => setAllowResync(e.target.checked)}
                className="rounded border-border"
              />
              <span>Allow re-sync if booking already exists in PMS</span>
            </label>

            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!manualBookingId || isManualLoading}
                onClick={() => runManualImport(true)}
              >
                {isPreviewPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                Preview (Dry-Run)
              </Button>
              <Button
                type="button"
                className="gold-gradient text-charcoal"
                size="sm"
                disabled={!manualBookingId || isManualLoading}
                onClick={() => runManualImport(false)}
              >
                {isImportPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                Import Booking (Live)
              </Button>
            </div>
          </div>

          {manualResult && (
            <div className="mt-3 p-3.5 rounded-lg border border-border bg-muted/20 space-y-2.5 text-xs">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="font-medium text-foreground">
                  {manualResult.dryRun ? "Dry-Run Preview" : "Live Import Result"} · Query:{" "}
                  <code className="bg-background/60 px-1.5 py-0.5 rounded text-[11px]">{manualResult.query}</code>
                </span>
                {matchedTrace && (
                  <span className="px-2 py-0.5 rounded bg-gold/15 text-gold border border-gold/30 text-[10px] uppercase tracking-wider font-medium">
                    {matchedTrace.action.replace(/_/g, " ")}
                  </span>
                )}
              </div>

              {matchedTrace ? (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 pt-1">
                  <div>
                    <div className="text-[10px] uppercase text-muted-foreground">Guest Name</div>
                    <div className="font-medium text-foreground">{String(matchedParsed.guest_name ?? "—")}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-muted-foreground">Stay Dates</div>
                    <div className="font-medium text-foreground">
                      {String(matchedParsed.check_in ?? "—")} → {String(matchedParsed.check_out ?? "—")}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-muted-foreground">Room & Category</div>
                    <div className="font-medium text-foreground">
                      {String(matchedParsed.room_details ?? "—")} → {manualMappedCategory}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-muted-foreground">Total & Status</div>
                    <div className="font-medium text-foreground">
                      ₹{Number(matchedParsed.total_amount ?? 0).toLocaleString("en-IN")}{" "}
                      {matchedParsed.payment_mode ? `(${String(matchedParsed.payment_mode)})` : ""} ·{" "}
                      {String(matchedParsed.booking_status ?? "Confirmed")}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-muted-foreground">
                  No matching confirmation email was parsed for{" "}
                  <span className="font-medium text-foreground">{manualResult.target_booking_id || manualBookingId}</span>.
                  {(manualResult.errors?.length || manualResult.parser_errors?.length) ? (
                    <div className="mt-1 text-amber-400">
                      {[...(manualResult.parser_errors ?? []), ...(manualResult.errors ?? [])].slice(0, 3).join(" · ")}
                    </div>
                  ) : null}
                </div>
              )}

              {(matchedTrace?.already_in_pms || manualPmsId) && (
                <div className="flex items-center justify-between flex-wrap gap-2 pt-2 border-t border-border/60">
                  <span className="text-muted-foreground">
                    {matchedTrace?.already_in_pms && manualResult.dryRun
                      ? "This OTA voucher already exists in PMS."
                      : "Linked PMS booking record ready."}
                  </span>
                  {manualPmsId && (
                    <Link
                      to="/bookings/$id"
                      params={{ id: manualPmsId }}
                      className="inline-flex items-center gap-1 text-gold hover:underline font-medium"
                    >
                      Open Booking <ExternalLink className="h-3 w-3" />
                    </Link>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="luxe-card rounded-xl p-5 space-y-4">
        <div className="flex items-baseline justify-between gap-2 flex-wrap">
          <h3 className="font-display text-xl">{PROVIDER_LABELS[row.provider]}</h3>
          <span className="text-[11px] text-muted-foreground">{TYPE_LABELS[row.type]}</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Name"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Target Property">
            <select
              className={inputCls}
              value={propertyId}
              onChange={(e) => {
                const nextPid = e.target.value;
                setPropertyId(nextPid);
                const curJson = JSON.stringify(Object.fromEntries(categoryMap));
                if (nextPid === "the-sunrise-inn" && curJson === JSON.stringify(DEFAULT_OTA_CATEGORY_MAP)) {
                  setCategoryMap(Object.entries(DEFAULT_SUNRISE_CATEGORY_MAP));
                } else if (nextPid === "hotel-excella" && curJson === JSON.stringify(DEFAULT_SUNRISE_CATEGORY_MAP)) {
                  setCategoryMap(Object.entries(DEFAULT_OTA_CATEGORY_MAP));
                }
              }}
            >
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="Status">
            <select className={inputCls} value={status} onChange={(e) => setStatus(e.target.value as IntegrationStatus)}>
              <option value="draft">Draft</option>
              <option value="connected">Connected</option>
              <option value="disabled">Disabled</option>
              <option value="error">Error</option>
            </select>
          </Field>
          <Field label="Monitored Sender Emails (comma separated)"><input className={inputCls} value={senderEmail} onChange={(e) => setSenderEmail(e.target.value)} placeholder="e.g. bookings@fabhotels.com, reservations@booking.com" /></Field>
          <Field label="Inbox Email (connected or forwarded Gmail)">
            <input className={inputCls} value={inboxEmail} onChange={(e) => setInboxEmail(e.target.value)} placeholder="hotel@gmail.com" />
            <div className="text-[10px] text-muted-foreground mt-1">
              Syncs only from this Gmail mailbox when connected (or filters forwarded mail to this address). Separate property mailboxes require their own Gmail connector key on the server.
            </div>
          </Field>
          <Field label="Lookback Days"><input type="number" min={1} max={365} className={inputCls} value={lookbackDays} onChange={(e) => setLookbackDays(Number(e.target.value) || 14)} /></Field>
          <Field label="Lead Source (fallback)"><input className={inputCls} value={leadSource} onChange={(e) => setLeadSource(e.target.value)} placeholder="Auto-detect from email (or fallback e.g. OTA)" /></Field>
          <Field label="Default Tax Rate (%)"><input type="number" step="0.1" min="0" max="100" className={inputCls} value={taxRate} onChange={(e) => setTaxRate(Number(e.target.value))} placeholder="5" /></Field>
        </div>

        <Field label="Subject Filters (comma separated)">
          <textarea className={cn(inputCls, "min-h-[60px]")} value={subjectFilters} onChange={(e) => setSubjectFilters(e.target.value)}
            placeholder="Your Booking with Hotel Excella confirmed, Your Booking with Hotel Excella is received" />
          <div className="text-[10px] text-muted-foreground mt-1">Only emails whose subject contains one of these will be parsed. Other emails (reports, marketing, invoices) are skipped silently.</div>
        </Field>

        <label className="flex items-start gap-2 rounded-md border border-border bg-muted/20 px-3 py-2.5 cursor-pointer">
          <input type="checkbox" className="mt-0.5" checked={allowUpdates} onChange={(e) => setAllowUpdates(e.target.checked)} />
          <span className="text-xs">
            <span className="font-medium">Allow updates to existing bookings</span>
            <span className="block text-[10px] text-muted-foreground mt-0.5">
              Off (default): bookings that already exist are skipped on re-sync. On: only amount, paid, status and special requests are patched — guest name, mobile, room assignment and staff notes are never overwritten.
            </span>
          </span>
        </label>


        {/* Advanced */}
        <div>
          <button type="button" onClick={() => setAdvancedOpen((v) => !v)}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            {advancedOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            Advanced Settings — Field Mappings
          </button>
          {advancedOpen && (
            <div className="mt-3 space-y-3 border-l-2 border-gold/30 pl-4">
              <p className="text-[11px] text-muted-foreground">
                Each field accepts a comma-separated list of label aliases the parser will look for in the email body. Example for Check-In: <code className="bg-muted/40 px-1 rounded">Check In, Check-In, Arrival Date</code>. Leave blank to use built-in defaults.
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {FIELD_KEYS.map((f) => (
                  <Field key={f.key} label={f.label}>
                    <input className={inputCls} value={fieldLabels[f.key] ?? ""}
                      onChange={(e) => setFieldLabels((prev) => ({ ...prev, [f.key]: e.target.value }))}
                      placeholder={f.defaults} />
                  </Field>
                ))}
              </div>
              <div className="space-y-2">
                <h4 className="font-medium text-sm">Room category mappings</h4>
                <datalist id="integration-property-room-categories">
                  {propertyRoomTypes.map((rt) => (
                    <option key={rt.name} value={rt.name} />
                  ))}
                </datalist>
                {categoryMap.map(([external, internal], index) => <div key={index} className="grid grid-cols-[1fr_1fr_auto] gap-2">
                  <input aria-label={`OTA room label ${index + 1}`} className={inputCls} value={external} onChange={(e) => setCategoryMap((old) => old.map((entry, i) => i === index ? [e.target.value, entry[1]] : entry))} />
                  <input aria-label={`Hotel room category ${index + 1}`} list="integration-property-room-categories" className={inputCls} value={internal} onChange={(e) => setCategoryMap((old) => old.map((entry, i) => i === index ? [entry[0], e.target.value] : entry))} />
                  <Button variant="ghost" size="icon" aria-label={`Remove room mapping ${index + 1}`} onClick={() => setCategoryMap((old) => old.filter((_, i) => i !== index))}>×</Button>
                </div>)}
                <Button variant="outline" size="sm" onClick={() => setCategoryMap((old) => [...old, ["", ""]])}>Add room mapping</Button>
              </div>
            </div>
          )}
        </div>

        {/* Raw JSON (power users) */}
        <div>
          <button type="button" onClick={() => setRawOpen((v) => !v)}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            {rawOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            Raw config (read-only preview)
          </button>
          {rawOpen && (
            <pre className="mt-2 bg-muted/30 rounded p-3 text-[10px] overflow-auto max-h-[280px]">{JSON.stringify(buildConfig(), null, 2)}</pre>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 justify-end pt-2">
          {row.type === "email_parser" && (
            <label className="mr-auto flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={forceSyncRescan}
                onChange={(e) => setForceSyncRescan(e.target.checked)}
                className="rounded border-border"
              />
              <span>Re-scan already processed emails</span>
            </label>
          )}
          {row.type === "email_parser" && (
            <>
              <button onClick={() => runPreview.mutate()} disabled={runPreview.isPending || runSync.isPending}
                className="inline-flex items-center gap-1.5 border border-gold/40 bg-gold-soft/40 text-foreground rounded-md px-4 py-2 text-xs font-medium hover:bg-gold-soft/60 disabled:opacity-60"
                title="Scan and parse without writing any bookings — preview only">
                {runPreview.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Run Preview (Dry-Run)
              </button>
              <button onClick={() => runSync.mutate()} disabled={runSync.isPending || runPreview.isPending}
                className="inline-flex items-center gap-1.5 border border-border rounded-md px-4 py-2 text-xs font-medium hover:bg-muted/40 disabled:opacity-60">
                {runSync.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Import Now (Live)
              </button>
            </>
          )}
          <button onClick={() => save.mutate()} disabled={save.isPending}
            className="inline-flex items-center gap-1.5 gold-gradient text-charcoal rounded-md px-5 py-2 text-xs font-medium disabled:opacity-60">
            {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
          </button>
        </div>
      </div>

      <GmailScopeBanner
        lastMessage={row.last_sync_message ?? ""}
        debugErrors={[...(debugInfo?.errors ?? []), ...(debugInfo?.parser_errors ?? [])]}
        onRetry={() => runSync.mutate()}
      />



      {row.type === "email_parser" && debugInfo && (
        <div className="luxe-card rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h3 className="font-display text-lg">
              {PROVIDER_LABELS[row.provider]} {debugInfo.dryRun ? "Preview (no writes)" : "Sync"} Diagnostics
            </h3>
            <span className="text-[11px] text-muted-foreground">Connected Gmail: {debugInfo.gmail_account ?? "—"}</span>
          </div>
          {debugInfo.dryRun && (
            <div className="rounded-md border border-gold/40 bg-gold-soft/30 px-3 py-2 text-[11px] text-foreground">
              <b>Dry-Run.</b> No bookings, customers or external_bookings rows were written. Review the counts below, then click <b>Import Now (Live)</b> to apply.
            </div>
          )}
          <div className="text-[11px] text-muted-foreground bg-muted/30 rounded px-3 py-2 break-all">
            Gmail Query Used: <span className="text-foreground">{debugInfo.query ?? "—"}</span>
          </div>
          {debugInfo.gmail_access_mode === "metadata_only" && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-foreground">
              <b>Gmail token diagnostic.</b> The connected mailbox is reachable and recent headers can be read, but Google is blocking search/body access for this token. This is not caused by Sender Email, Inbox Email, subject filters, or your Hotelzify/FabHotels settings.
            </div>
          )}
          <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
            <Metric label="Emails Scanned" value={debugInfo.scanned ?? 0} />
            <Metric label="Emails Matched" value={debugInfo.matched ?? 0} />
            <Metric label="Emails Parsed" value={debugInfo.parsed ?? 0} />
            <Metric label={debugInfo.dryRun ? "Would Create" : "Bookings Created"} value={debugInfo.created ?? 0} />
            <Metric label={debugInfo.dryRun ? "Would Update" : "Bookings Updated"} value={debugInfo.updated ?? 0} />
            <Metric label="Errors" value={(debugInfo.errors ?? []).length + (debugInfo.parser_errors ?? []).length} />
          </div>
          <DebugList title="First 5 email subjects seen" empty="No emails returned for the main query." items={(debugInfo.first_5_email_subjects_seen ?? []).map((s) => `${s.from || "—"} — ${s.subject || "—"}`)} />
          <DebugList title="Parser errors / skipped" empty="No parser errors." items={debugInfo.parser_errors ?? []} />
          <DebugList title="Other errors" empty="No errors recorded." items={debugInfo.errors ?? []} />
          {(debugInfo.traces ?? []).length > 0 && (
            <div className="space-y-2">
              <div className={labelCls}>End-to-end import trace</div>
              {(debugInfo.traces ?? []).slice(0, 3).map((t) => (
                <div key={`${t.gmail_message_id}-${t.external_ref}`} className="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium">Booking #{t.external_ref} · {t.action}</span>
                    <span className="text-muted-foreground">Gmail message: {t.gmail_message_id}</span>
                  </div>
                  <TraceJson title="Parsed payload" value={t.parsed_payload} />
                  <TraceJson title="Booking insert/update payload" value={t.database_payload} />
                  <TraceJson title="Customer insert/update payload" value={t.customer_payload ?? { note: "No customer contact write required" }} />
                  {t.contact_repair_payload && <TraceJson title="Existing booking contact repair" value={t.contact_repair_payload} />}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="luxe-card rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h3 className="font-display text-lg">Sync History</h3>
          <span className="text-[11px] text-muted-foreground">
            Last sync: {row.last_sync_at ? new Date(row.last_sync_at).toLocaleString("en-IN") : "—"} · Imported total: <span className="tabular-nums">{row.bookings_imported ?? 0}</span>
          </span>
        </div>
        {row.last_sync_message && (
          <div className="text-[11px] text-muted-foreground bg-muted/30 rounded px-3 py-2">{row.last_sync_message}</div>
        )}
        {runs.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground">No sync runs yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[720px]">
              <thead className="text-left text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border">
                <tr>
                  <th className="px-2 py-2">Started</th>
                  <th className="px-2 py-2">Status</th>
                  <th className="px-2 py-2 text-right">Created</th>
                  <th className="px-2 py-2 text-right">Updated</th>
                  <th className="px-2 py-2">Details</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id} className="border-b border-border/60 align-top">
                    <td className="px-2 py-2 text-muted-foreground whitespace-nowrap">{new Date(r.started_at).toLocaleString("en-IN")}</td>
                    <td className="px-2 py-2"><span className="text-[10px] uppercase">{r.status}</span></td>
                    <td className="px-2 py-2 text-right tabular-nums">{r.created_count}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{r.updated_count}</td>
                    <td className="px-2 py-2 text-[11px] text-muted-foreground">
                      <div>{r.message ?? "—"}</div>
                      {r.payload_excerpt && (
                        <pre className="mt-1 whitespace-pre-wrap text-[10px] opacity-70">{r.payload_excerpt}</pre>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="bg-muted/25 rounded-lg px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="text-xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function DebugList({ title, items, empty }: { title: string; items: string[]; empty: string }) {
  return (
    <div className="space-y-1.5">
      <div className={labelCls}>{title}</div>
      <div className="bg-muted/25 rounded px-3 py-2 text-[11px] text-muted-foreground space-y-1">
        {items.length === 0 ? <div>{empty}</div> : items.slice(0, 8).map((item, idx) => <div key={`${item}-${idx}`}>• {item}</div>)}
      </div>
    </div>
  );
}

function TraceJson({ title, value }: { title: string; value: unknown }) {
  return (
    <details className="rounded-md bg-background/60 border border-border/70 px-3 py-2">
      <summary className="cursor-pointer text-[11px] font-medium text-foreground">{title}</summary>
      <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all text-[10px] text-muted-foreground">
        {JSON.stringify(value, null, 2)}
      </pre>
    </details>
  );
}

/**
 * Detects Gmail OAuth scope/permission issues from sync responses and
 * surfaces a precise operator note — no raw Google error text shown. Triggered by:
 *   - "Metadata scope does not support 'q' parameter"
 *   - 403 + "insufficient" / "Insufficient Permission"
 *   - invalid_grant / unauthorized_client
 *   - "gmail.readonly" mentions in error strings
 */
function GmailScopeBanner({ lastMessage, debugErrors, onRetry }: { lastMessage: string; debugErrors: string[]; onRetry: () => void }) {
  const haystack = [lastMessage, ...(debugErrors ?? [])].join(" \n ").toLowerCase();
  const isMetadataOnlyToken =
    haystack.includes("metadata-only") ||
    haystack.includes("metadata only") ||
    haystack.includes("metadata scope does not support") ||
    haystack.includes("metadata scope doesn't allow");
  const needsReconnect =
    haystack.includes("insufficient permission") ||
    haystack.includes("insufficient_scope") ||
    haystack.includes("invalid_grant") ||
    haystack.includes("unauthorized_client") ||
    haystack.includes("gmail.readonly") ||
    (haystack.includes("403") && haystack.includes("gmail"));

  if (!needsReconnect && !isMetadataOnlyToken) return null;

  if (isMetadataOnlyToken) {
    return (
      <div className="luxe-card rounded-xl p-4 border border-amber-500/40 bg-amber-500/10 space-y-3">
        <div className="flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-amber-400 flex-shrink-0 mt-0.5" />
          <div className="space-y-1.5">
            <h4 className="font-medium text-sm">Gmail token is metadata-only</h4>
            <p className="text-[12px] text-muted-foreground">
              The mailbox is connected, but the active Gmail token can only read headers. The app can confirm the inbox and recent subjects, but Gmail is blocking search and email body access, so bookings cannot be imported from Hotelzify/FabHotels yet.
            </p>
            <p className="text-[11px] text-muted-foreground">
              Do not keep changing Sender Email, Inbox Email, or subject filters for this error. Use <b>Retry Sync</b> only after the connector token has been refreshed by platform support or a full token reset.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 pl-8">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 text-foreground px-3 py-1.5 text-xs font-medium hover:bg-amber-500/25"
          >
            <RefreshCw className="h-3 w-3" /> Retry Sync
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="luxe-card rounded-xl p-4 border border-amber-500/40 bg-amber-500/10 space-y-3">
      <div className="flex items-start gap-3">
        <AlertTriangle className="h-5 w-5 text-amber-400 flex-shrink-0 mt-0.5" />
        <div className="space-y-1.5">
          <h4 className="font-medium text-sm">Gmail connection needs to be re-authorised</h4>
          <p className="text-[12px] text-muted-foreground">
            Your Gmail connection needs additional permissions to search confirmation emails. This is a one-time
            re-authorisation — your existing settings, parsers, and history are preserved.
          </p>
          <ol className="text-[11px] text-muted-foreground list-decimal list-inside space-y-0.5 pt-1">
            <li>Open the Google account chip in the top-right of this app.</li>
            <li>Choose <b>Reconnect Gmail</b> and approve the highlighted permission.</li>
            <li>Return here and click <b>Retry Sync</b>.</li>
          </ol>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 pl-8">
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 text-foreground px-3 py-1.5 text-xs font-medium hover:bg-amber-500/25"
        >
          <RefreshCw className="h-3 w-3" /> Retry Sync
        </button>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (<div className="space-y-1.5"><div className={labelCls}>{label}</div>{children}</div>);
}
