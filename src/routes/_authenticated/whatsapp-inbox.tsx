import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { MessageCircle, AlertTriangle, MessageSquareText, Archive, ChevronDown, Copy, Save, Link2, Plus, Search } from "lucide-react";
import { toast } from "sonner";
import { Topbar } from "@/components/topbar";
import { PermissionGate } from "@/components/permission-gate";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { listLeads, markLeadLost, listLeadActivities, addInboxActivity } from "@/lib/leads.functions";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DEFAULT_QUOTE_ADVANCE,
  LEAD_STAGES,
  buildLeadReceptionWhatsappUrl,
  buildWhatsAppInboxTemplates,
  directOfferAmount,
  filterLeadsByQuery,
  normalizeQuoteAdvance,
} from "@/lib/whatsapp-inbox-tools";
import { getBooking } from "@/lib/bookings-api";
import { createPaymentLink } from "@/lib/payment-links.functions";
import { issueBookingToken } from "@/lib/portal.functions";
import { paymentLinkMessage } from "@/lib/booking-messages";
import { checkBookingDuplicates } from "@/lib/booking-duplicates-api";
import { waLink } from "@/lib/whatsapp-pitch";
import { useActivePropertyId, useProperty } from "@/context/property-context";
import { getBrandingSettings, getPaymentSettings, type BrandingSettings } from "@/lib/app-settings-api";
import { listRateOverrides, listRoomRates, type RateOverrideRow, type RoomRateRow } from "@/lib/rates-api";
import { getGuestPortalUrl, getPropertyDisplayName } from "@/lib/property-domain";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/whatsapp-inbox")({
  validateSearch: (search: Record<string, unknown>) => ({
    leadId: typeof search.leadId === "string" ? search.leadId : undefined,
  }),
  head: () => ({ meta: [
    { title: "WhatsApp Inbox — HEOS" },
    { name: "description", content: "Live guest booking enquiries with quick WhatsApp replies." },
    { property: "og:title", content: "WhatsApp Inbox — HEOS" },
    { property: "og:description", content: "Live guest booking enquiries with quick WhatsApp replies." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: () => (
    <PermissionGate permission="customers.view" redirectTo="/house-view">
      <WhatsAppInbox />
    </PermissionGate>
  ),
});

type Lead = Awaited<ReturnType<typeof listLeads>>[number];
const LIVE = ["Interested", "Abandoned"];
const roomSummary = (lead: Lead) => lead.room_type_name?.includes("×") ? lead.room_type_name : `${lead.room_type_name ?? "Room"} × ${lead.rooms ?? 1}`;

const isMobile = () => typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;

function ago(iso: string) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}

function templates(
  l: Lead,
  offer: number | null = null,
  ctx?: {
    propertyId: string;
    propertyName: string;
    branding?: BrandingSettings | null;
    upiId?: string | null;
    advanceAmount?: string | number | null;
    paymentLinkUrl?: string | null;
    razorpayLinkUrl?: string | null;
    roomRates?: RoomRateRow[];
    rateOverrides?: RateOverrideRow[];
  },
) {
  return buildWhatsAppInboxTemplates(l, offer, {
    propertyId: ctx?.propertyId,
    propertyName: ctx?.propertyName,
    phone: ctx?.branding?.phone,
    address: ctx?.branding?.address,
    upiId: ctx?.upiId ?? null,
    advanceAmount: ctx?.advanceAmount,
    paymentLinkUrl: ctx?.paymentLinkUrl ?? null,
    razorpayLinkUrl: ctx?.razorpayLinkUrl ?? null,
    roomRates: ctx?.roomRates,
    rateOverrides: ctx?.rateOverrides,
  });
}

function WhatsAppInbox() {
  const qc = useQueryClient();
  const propertyId = useActivePropertyId();
  const { activeProperty } = useProperty();
  const propertyName = activeProperty?.name ?? getPropertyDisplayName(propertyId);
  const { leadId: urlLeadId } = Route.useSearch();
  const [tab, setTab] = useState<"live" | "history">("live");
  const [searchQuery, setSearchQuery] = useState("");
  const [selId, setSelId] = useState<string | null>(null);
  const handledUrlLeadRef = useRef<string | null>(null);
  const leads = useQuery({
    queryKey: ["leads", propertyId],
    queryFn: () => listLeads({ data: { property_id: propertyId } }),
    refetchInterval: 15000,
  });
  const { data: branding } = useQuery({
    queryKey: ["branding-settings", propertyId],
    queryFn: () => getBrandingSettings(propertyId),
    staleTime: 60_000,
  });
  const { data: paymentSettings } = useQuery({
    queryKey: ["payment-settings", propertyId],
    queryFn: () => getPaymentSettings(propertyId),
    staleTime: 60_000,
  });
  const propertyUpiId = ((paymentSettings as any)?.upi_id as string | undefined) ?? null;
  const tplCtx = useMemo(
    () => ({ propertyId, propertyName, branding, upiId: propertyUpiId }),
    [propertyId, propertyName, branding, propertyUpiId],
  );
  const liveCount = useMemo(() => (leads.data ?? []).filter((l) => LIVE.includes(l.status)).length, [leads.data]);
  const historyCount = useMemo(() => (leads.data ?? []).filter((l) => !LIVE.includes(l.status)).length, [leads.data]);
  const rows = useMemo(
    () =>
      filterLeadsByQuery(
        (leads.data ?? []).filter((l) => (tab === "live") === LIVE.includes(l.status)),
        searchQuery,
      ),
    [leads.data, tab, searchQuery],
  );
  const sel = selId === "__none__" ? null : rows.find((l) => l.id === selId) ?? rows[0] ?? null;

  useEffect(() => {
    if (!urlLeadId || !leads.data || handledUrlLeadRef.current === urlLeadId) return;
    const target = leads.data.find((l) => l.id === urlLeadId);
    if (!target) return;
    handledUrlLeadRef.current = urlLeadId;
    if (!LIVE.includes(target.status)) setTab("history");
    setSelId(urlLeadId);
    window.setTimeout(() => {
      const el = document.querySelector(`[data-lead-id="${CSS.escape(urlLeadId)}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 60);
  }, [urlLeadId, leads.data]);

  return (
    <div>
      <Topbar title="WhatsApp Inbox" subtitle={`Guest booking enquiries · ${propertyName}`} />
      <div className="px-4 md:px-8 py-6 max-w-[1400px] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            {(["live", "history"] as const).map((t) => (
              <Button key={t} size="sm" variant={tab === t ? "default" : "outline"} onClick={() => { setTab(t); setSelId(null); }}>
                {t === "live" ? `Live Requests (${liveCount})` : `History (${historyCount})`}
              </Button>
            ))}
          </div>
          <Link
            to="/follow-up-queue"
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 text-xs hover:border-gold/40"
          >
            <MessageSquareText className="h-3.5 w-3.5 text-gold" /> Lifecycle Follow-Up Queue
          </Link>
        </div>
        <div className="grid md:grid-cols-[360px_1fr] gap-4">
          <div className="luxe-card rounded-xl divide-y divide-border md:max-h-[70vh] md:overflow-auto">
            <div className="p-2.5 sticky top-0 z-10 bg-card/95 backdrop-blur border-b border-border">
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search guest, phone, or room…"
                  aria-label="Search enquiries"
                  className="h-8 pl-8 text-xs"
                />
              </div>
            </div>
            {leads.isLoading && <p className="p-4 text-sm text-muted-foreground">Loading…</p>}
            {!leads.isLoading && rows.length === 0 && <p className="p-4 text-sm text-muted-foreground">No enquiries here.</p>}
            {rows.map((l) => {
              const open = sel?.id === l.id;
              return (
              <div key={l.id} data-lead-id={l.id}>
              <Button variant="ghost" aria-expanded={open} onClick={() => setSelId(open && isMobile() ? "__none__" : l.id)} className={cn("w-full h-auto block rounded-none text-left p-3 whitespace-normal hover:bg-muted/50", open && "bg-muted")}>
                <div className="flex justify-between gap-2">
                  <span className="font-medium truncate">{l.guest_name}</span>
                  <span className="text-xs text-muted-foreground shrink-0">{ago(l.last_activity_at)}</span>
                </div>
                <div className="text-xs text-muted-foreground">{l.phone} · {l.source_channel}</div>
                <div className="text-xs mt-1 flex justify-between">
                  <span>{l.check_in ? `${l.check_in} → ${l.check_out}` : "Dates not chosen"} · {roomSummary(l)}</span>
                  <span className="flex items-center gap-1"><span className="rounded-full border border-border px-2">{l.status}</span><ChevronDown className={cn("h-4 w-4 md:hidden transition-transform", open && "rotate-180")} /></span>
                </div>
                {l.inbox_stage && <span className="inline-block mt-1 text-xs text-gold">{l.inbox_stage}</span>}
              </Button>
              {open && <div className="md:hidden p-2 bg-muted/30"><LeadWorkspace lead={l} tplCtx={tplCtx} onLost={() => qc.invalidateQueries({ queryKey: ["leads"] })} /></div>}
              </div>
            );})}
          </div>
          <div className="hidden md:block">{sel ? <LeadWorkspace key={sel.id} lead={sel} tplCtx={tplCtx} onLost={() => qc.invalidateQueries({ queryKey: ["leads"] })} /> :
            <div className="luxe-card rounded-xl p-6 text-sm text-muted-foreground">Select an enquiry.</div>}</div>
        </div>
      </div>
    </div>
  );
}

function LeadWorkspace({ lead, tplCtx, onLost }: {
  lead: Lead;
  tplCtx: { propertyId: string; propertyName: string; branding?: BrandingSettings | null; upiId?: string | null };
  onLost: () => void;
}) {
  const qc = useQueryClient();
  const [offerInput, setOfferInput] = useState("");
  const offer = directOfferAmount(offerInput);
  const originalTotal =
    lead.estimated_total != null && Number.isFinite(Number(lead.estimated_total)) && Number(lead.estimated_total) > 0
      ? Number(lead.estimated_total)
      : null;
  const finalQuotedTotal = offer ?? originalTotal;
  const [advanceInput, setAdvanceInput] = useState<string>(
    originalTotal != null ? String(Math.min(DEFAULT_QUOTE_ADVANCE, originalTotal)) : "",
  );
  const [generatedPaymentLink, setGeneratedPaymentLink] = useState<{ id: string; short_url: string } | null>(null);
  const advanceValidation = normalizeQuoteAdvance(advanceInput, finalQuotedTotal);
  const [activeTemplate, setActiveTemplate] = useState<"quote" | "location" | "custom">("quote");
  const convertedBookingQuery = useQuery({
    queryKey: ["lead-booking-portal", lead.booking_id],
    enabled: Boolean(lead.booking_id),
    staleTime: 60_000,
    queryFn: () => (lead.booking_id ? getBooking(lead.booking_id) : null),
  });
  const paymentLinkUrl = convertedBookingQuery.data
    ? getGuestPortalUrl(convertedBookingQuery.data.property_id, convertedBookingQuery.data.booking_reference)
    : null;
  const leadPropertyId = lead.property_id || tplCtx.propertyId;
  const { data: roomRates = [] } = useQuery({
    queryKey: ["room-rates", leadPropertyId],
    queryFn: () => listRoomRates(leadPropertyId),
    staleTime: 60_000,
  });
  const { data: rateOverrides = [] } = useQuery({
    queryKey: ["rate-overrides", leadPropertyId, lead.check_in, lead.check_out],
    enabled: Boolean(lead.check_in && lead.check_out),
    queryFn: () =>
      listRateOverrides({
        from: lead.check_in!,
        to: lead.check_out!,
        propertyId: leadPropertyId,
      }),
    staleTime: 60_000,
  });
  const effectiveTplCtx = useMemo(
    () => ({
      ...tplCtx,
      advanceAmount: advanceInput,
      paymentLinkUrl,
      razorpayLinkUrl: generatedPaymentLink?.short_url ?? null,
      roomRates,
      rateOverrides,
    }),
    [tplCtx, advanceInput, paymentLinkUrl, generatedPaymentLink, roomRates, rateOverrides],
  );
  const tpls = templates(lead, offer, effectiveTplCtx);
  const [text, setText] = useState(tpls[0]?.text ?? "");
  const [isDirty, setIsDirty] = useState(false);

  useEffect(() => {
    setIsDirty(false);
    setGeneratedPaymentLink(null);
  }, [lead.id]);

  useEffect(() => {
    if (isDirty) return;
    const match = tpls.find((t) => t.key === activeTemplate) ?? tpls[0];
    if (match) setText(match.text);
  }, [activeTemplate, isDirty, tpls]);
  const [note, setNote] = useState("");
  const history = useQuery({ queryKey: ["lead-activities", lead.id], queryFn: () => listLeadActivities({ data: { lead_id: lead.id } }) });
  const activity = useMutation({
    mutationFn: (data: { kind: "stage" | "note" | "offer" | "payment_link"; value: string }) =>
      addInboxActivity({ data: { lead_id: lead.id, ...data } }),
    onSuccess: (_, data) => {
      if (data.kind === "note") setNote("");
      toast.success(
        data.kind === "note"
          ? "Note saved"
          : data.kind === "offer"
            ? "Offer saved"
            : data.kind === "payment_link"
              ? "Payment link recorded"
              : "Stage saved",
      );
      void qc.invalidateQueries({ queryKey: ["lead-activities", lead.id] });
      onLost();
    },
    onError: (e) => toast.error(e.message),
  });
  const razorpayLinkMut = useMutation({
    mutationFn: async () => {
      const amount = advanceValidation.value;
      if (amount == null || amount < 1) {
        throw new Error("Enter a valid advance amount (₹1+) first.");
      }
      const phone10 = String(lead.phone ?? "").replace(/\D/g, "").slice(-10);
      if (phone10.length !== 10) {
        throw new Error("Lead phone must have 10 digits to generate a payment link.");
      }
      return createPaymentLink({
        data: {
          amount,
          guest_name: lead.guest_name?.trim() || "Guest",
          phone: phone10,
          property_id: leadPropertyId || "hotel-excella",
          purpose: `Advance deposit for stay (${lead.room_type_name ?? "Room"})`,
          expiry: "48h",
        },
      });
    },
    onSuccess: (row: any) => {
      if (row?.short_url) {
        setGeneratedPaymentLink({ id: row.id, short_url: row.short_url });
        setIsDirty(false);
        setActiveTemplate("quote");
        activity.mutate({ kind: "payment_link", value: row.short_url });
        toast.success("Razorpay payment link generated");
      }
    },
    onError: (e: any) => toast.error(e?.message || "Could not generate payment link"),
  });
  const portal = useMutation({
    mutationFn: async () => {
      if (!lead.booking_id) throw new Error("Create the booking first");
      const b = await getBooking(lead.booking_id);
      if (!b) throw new Error("Booking unavailable");
      await issueBookingToken({ data: { booking_id: b.id } });
      const { getGuestPortalUrl } = await import("@/lib/property-domain");
      return paymentLinkMessage(b, getGuestPortalUrl(b.property_id, b.booking_reference));
    }, onSuccess: (message) => { setText(message); toast.success("Payment message ready"); },
    onError: (e) => toast.error(e.message),
  });
  const dupPropertyId = leadPropertyId && leadPropertyId !== "all" ? leadPropertyId : "hotel-excella";
  const dups = useQuery({
    queryKey: ["lead-dups", lead.id, lead.check_in, lead.check_out, dupPropertyId],
    enabled: !!lead.check_in && !!lead.check_out,
    queryFn: () => {
      if (!lead.check_in || !lead.check_out) return [];
      return checkBookingDuplicates({
        phone: lead.phone,
        customerId: lead.customer_id,
        checkIn: lead.check_in,
        checkOut: lead.check_out,
        propertyId: dupPropertyId,
      });
    },
  });
  const lost = useMutation({
    mutationFn: (reason: string) => markLeadLost({ data: { id: lead.id, reason } }),
    onSuccess: () => { toast.success("Enquiry archived"); onLost(); },
    onError: (e: any) => toast.error(e.message),
  });
  const matches = (dups.data ?? []).filter((m) => m.id !== lead.booking_id);

  return (
    <div className="p-3 md:p-5 space-y-4 min-w-0">
      <div>
        <h2 className="font-display text-xl">{lead.guest_name}</h2>
        <p className="text-sm text-muted-foreground">{lead.phone}{lead.email ? ` · ${lead.email}` : ""}</p>
        <p className="text-sm mt-1">{lead.check_in ? `${lead.check_in} → ${lead.check_out}` : "Dates not chosen"} · {lead.adults ?? 1} adults{lead.children ? `, ${lead.children} children` : ""} · {roomSummary(lead)}{lead.estimated_total ? ` · ₹${Number(lead.estimated_total).toLocaleString("en-IN")}` : ""}</p>
        {lead.notes && <p className="text-sm text-muted-foreground mt-1">{lead.notes}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select value={lead.inbox_stage || "clear"} disabled={activity.isPending} onValueChange={(value) => activity.mutate({ kind: "stage", value: value === "clear" ? "" : value })}>
          <SelectTrigger className="w-auto min-w-36" aria-label="Enquiry stage"><SelectValue placeholder="Stage" /></SelectTrigger>
          <SelectContent>{LEAD_STAGES.map((stage) => <SelectItem key={stage} value={stage}>{stage}</SelectItem>)}<SelectItem value="clear">Clear Tag</SelectItem></SelectContent>
        </Select>
        <div className="flex flex-wrap items-center gap-1.5">
          {LEAD_STAGES.map((stage) => {
            const active = lead.inbox_stage === stage;
            return (
              <button
                key={stage}
                type="button"
                disabled={activity.isPending}
                onClick={() => activity.mutate({ kind: "stage", value: active ? "" : stage })}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-60",
                  active
                    ? "border-gold bg-gold-soft text-gold"
                    : "border-border bg-card text-muted-foreground hover:border-gold/50 hover:text-foreground",
                )}
              >
                {stage}
              </button>
            );
          })}
        </div>
      </div>
      {matches.length > 0 && (
        <div className="rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm space-y-1">
          <div className="flex items-center gap-2 font-medium"><AlertTriangle className="h-4 w-4" /> Active Guest Stay</div>
          {matches.map((m) => (
            <div key={m.id} className="flex justify-between gap-2">
              <span>{m.booking_reference ?? "Booking"} · {m.check_in} → {m.check_out} · {m.status}</span>
              <Link to="/bookings/$id" params={{ id: m.id }} className="underline">View</Link>
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {lead.booking_id ? <Button variant="outline" size="sm" disabled={portal.isPending} onClick={() => portal.mutate()}><Link2 className="h-4 w-4 mr-1" />Share Payment Link</Button> :
          <Button asChild variant="outline" size="sm"><Link to="/bookings/new" search={{ fromLeadId: lead.id, ...(generatedPaymentLink?.id ? { fromPaymentLinkId: generatedPaymentLink.id } : {}) }}><Plus className="h-4 w-4 mr-1" />Convert to Booking</Link></Button>}
        {tpls.map((t) => (
          <Button
            key={t.key}
            size="sm"
            variant={activeTemplate === t.key ? "default" : "outline"}
            onClick={() => { setIsDirty(false); setActiveTemplate(t.key as "quote" | "location" | "custom"); setText(t.text); }}
          >
            {t.label}
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="min-w-0">
          <label htmlFor={`offer-${lead.id}`} className="text-sm font-medium">Direct Offer Price · incl. taxes</label>
          <div className="flex gap-2 mt-1">
            <Input
              id={`offer-${lead.id}`}
              type="number"
              min="0.01"
              step="0.01"
              placeholder="Optional offer ₹"
              value={offerInput}
              onChange={(e) => {
                const nextOfferRaw = e.target.value;
                setOfferInput(nextOfferRaw);
                const nextOffer = directOfferAmount(nextOfferRaw);
                setIsDirty(false);
                setActiveTemplate("quote");
                setText(templates(lead, nextOffer, effectiveTplCtx)[0]?.text ?? "");
              }}
            />
            <Button variant="outline" size="icon" className="shrink-0" title="Save direct offer" aria-label="Save direct offer" disabled={!offer || activity.isPending} onClick={() => { if (offer) activity.mutate({ kind: "offer", value: String(offer) }); }}><Save className="h-4 w-4" /></Button>
          </div>
        </div>
        <div className="min-w-0">
          <label htmlFor={`advance-${lead.id}`} className="text-sm font-medium">Advance to Confirm (₹)</label>
          <div className="flex gap-2 mt-1">
            <Input
              id={`advance-${lead.id}`}
              type="number"
              min="0"
              step="1"
              placeholder={finalQuotedTotal != null ? "1000" : "No quote total"}
              disabled={finalQuotedTotal == null}
              value={advanceInput}
              onChange={(e) => {
                const nextAdv = e.target.value;
                setAdvanceInput(nextAdv);
                setIsDirty(false);
                setActiveTemplate("quote");
                setText(templates(lead, offer, { ...effectiveTplCtx, advanceAmount: nextAdv })[0]?.text ?? "");
              }}
            />
            {!lead.booking_id && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0 whitespace-nowrap"
                disabled={
                  finalQuotedTotal == null ||
                  advanceValidation.value == null ||
                  advanceValidation.value < 1 ||
                  razorpayLinkMut.isPending
                }
                onClick={() => razorpayLinkMut.mutate()}
              >
                <Link2 className="h-3.5 w-3.5 mr-1" />
                {razorpayLinkMut.isPending ? "Generating…" : "Generate Payment Link"}
              </Button>
            )}
          </div>
          {generatedPaymentLink?.short_url && (
            <p className="mt-1 text-[11px] text-emerald-600 dark:text-emerald-400 truncate">
              Card Link: {generatedPaymentLink.short_url}
            </p>
          )}
          {advanceValidation.error && (
            <p className="mt-1 text-xs text-destructive">{advanceValidation.error}</p>
          )}
        </div>
      </div>
      <div className="space-y-1.5">
        <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Guest WhatsApp Reply</div>
        <Textarea aria-label="WhatsApp message" rows={10} value={text} onChange={(e) => { setIsDirty(true); setText(e.target.value); }} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="icon" title="Copy message" aria-label="Copy message" onClick={async () => { try { await navigator.clipboard.writeText(text); toast.success("Message copied"); } catch { toast.error("Could not copy message"); } }}><Copy className="h-4 w-4" /></Button>
        <Button asChild><a href={waLink(lead.phone, text)} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4 mr-1" />Reply with Template</a></Button>
        <Button asChild variant="outline"><a href={buildLeadReceptionWhatsappUrl(lead, tplCtx.propertyName)} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4 mr-1" />Forward to Reception</a></Button>
        <Button asChild variant="outline"><a href={`https://web.whatsapp.com/send?phone=${lead.phone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer"><MessageSquareText className="h-4 w-4 mr-1" />Open Live Chat</a></Button>
        {lead.booking_id && (
          <Button asChild variant="outline"><Link to="/bookings/$id" params={{ id: lead.booking_id }}>View Booking</Link></Button>
        )}
        {LIVE.includes(lead.status) && (
          <Button variant="ghost" disabled={lost.isPending} onClick={() => { const r = window.prompt("Reason for archiving?", "No response"); if (r) lost.mutate(r); }}>
            <Archive className="h-4 w-4 mr-1" />Mark Lost
          </Button>
        )}
      </div>
      <div className="border-t border-border pt-4 space-y-2">
        <h3 className="text-sm font-medium">Internal Staff Notes</h3>
        <Textarea aria-label="Internal staff note" rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
        <Button size="sm" variant="outline" disabled={!note.trim() || activity.isPending} onClick={() => activity.mutate({ kind: "note", value: note })}><Save className="h-4 w-4 mr-1" />Save Note</Button>
        {history.isError && <p className="text-sm text-destructive">Could not load enquiry history.</p>}
        <div className="max-h-64 overflow-auto divide-y divide-border">
          {(history.data ?? []).map((entry) => <div key={entry.id} className="py-2 text-sm"><p className="whitespace-pre-wrap break-words">{entry.summary}</p><p className="text-xs text-muted-foreground">{entry.actor_name || "System"} · {new Date(entry.created_at).toLocaleString("en-IN")}</p></div>)}
        </div>
      </div>
    </div>
  );
}
