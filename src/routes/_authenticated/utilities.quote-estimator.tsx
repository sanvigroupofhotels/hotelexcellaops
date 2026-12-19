import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { MessageCircle, Plus, Minus, CalendarDays } from "lucide-react";
import { Topbar } from "@/components/topbar";
import { PermissionGate } from "@/components/permission-gate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getBrandingSettings, getOpsSettings } from "@/lib/app-settings-api";
import { useActivePropertyId, useProperty } from "@/context/property-context";
import { usePropertyRoomTypes } from "@/hooks/use-property-room-types";
import { getPropertyDisplayName } from "@/lib/property-domain";
import { buildQuoteEstimateSummary, buildQuoteShareText } from "@/lib/utilities-helpers";

export const Route = createFileRoute("/_authenticated/utilities/quote-estimator")({
  head: () => ({ meta: [
    { title: "Stay Quote Estimator — Hotel Excella Operations" },
    { name: "description", content: "Estimate hotel room tariffs, extra guests and refundable deposits for a stay quote." },
    { property: "og:title", content: "Stay Quote Estimator — Hotel Excella Operations" },
    { property: "og:description", content: "Estimate hotel room tariffs, extra guests and refundable deposits for a stay quote." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: () => (
    <PermissionGate anyOf={["quotes.view", "quotes.create", "bookings.create"]} redirectTo="/house-view">
      <QuoteEstimatorPage />
    </PermissionGate>
  ),
});

const todayInput = (date: Date) => {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
};
const tomorrow = () => { const date = new Date(); date.setDate(date.getDate() + 1); return date; };
const inr = (value: number) => "₹" + value.toLocaleString("en-IN", { maximumFractionDigits: 0 });

function QuoteEstimatorPage() {
  const propertyId = useActivePropertyId();
  const { activeProperty } = useProperty();
  const propertyName = activeProperty?.name ?? getPropertyDisplayName(propertyId);
  const propertyRoomTypes = usePropertyRoomTypes();
  const { data: ops } = useQuery({
    queryKey: ["ops-settings", propertyId],
    queryFn: () => getOpsSettings(propertyId),
  });
  const { data: branding } = useQuery({
    queryKey: ["branding-settings", propertyId],
    queryFn: () => getBrandingSettings(propertyId),
  });
  const taxRatePercent = ops?.tax_rate_percent ?? 5;
  const [checkIn, setCheckIn] = useState(todayInput(new Date()));
  const [checkOut, setCheckOut] = useState(todayInput(tomorrow()));
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [extraPerRoom, setExtraPerRoom] = useState<Record<string, number>>({});
  const [rates, setRates] = useState<Record<string, number>>({});
  const [extraAdults, setExtraAdults] = useState(0);
  const [securityDeposit, setSecurityDeposit] = useState(0);
  const [children, setChildren] = useState(0);
  const [early, setEarly] = useState(false);
  const [late, setLate] = useState(false);

  // Reset counts and sync editable rates cleanly whenever property or its room catalog changes
  useEffect(() => {
    setCounts({});
    setExtraPerRoom({});
    setRates(Object.fromEntries(propertyRoomTypes.map((r) => [r.name, r.rate])));
  }, [propertyId, propertyRoomTypes]);

  const nights = useMemo(() => {
    const start = new Date(checkIn + "T00:00:00").getTime();
    const end = new Date(checkOut + "T00:00:00").getTime();
    return Number.isFinite(start) && Number.isFinite(end) ? Math.max(1, Math.ceil((end - start) / 86_400_000)) : 1;
  }, [checkIn, checkOut]);

  const roomSelections = useMemo(
    () => propertyRoomTypes.map((r) => ({
      name: r.name,
      count: counts[r.name] ?? 0,
      rate: rates[r.name] ?? r.rate,
      extraAdultsPerRoom: extraPerRoom[r.name] ?? 0,
    })),
    [counts, extraPerRoom, propertyRoomTypes, rates],
  );

  const summary = useMemo(
    () => buildQuoteEstimateSummary({
      rooms: roomSelections,
      nights,
      extraAdults,
      early,
      late,
      taxRatePercent,
      checkIn,
      checkOut,
      securityDeposit,
    }),
    [roomSelections, nights, extraAdults, early, late, taxRatePercent, checkIn, checkOut, securityDeposit],
  );

  const adjustCount = (name: string, amount: number) =>
    setCounts((current) => ({ ...current, [name]: Math.max(0, (current[name] ?? 0) + amount) }));

  const quoteText = buildQuoteShareText({
    propertyId,
    propertyName,
    phone: branding?.whatsapp_phone || branding?.phone || activeProperty?.phone,
    checkInDisplay: displayDate(checkIn),
    checkOutDisplay: displayDate(checkOut),
    nights,
    rooms: roomSelections,
    summary,
    childrenCount: children,
    securityDeposit,
  });
  const shareQuote = () => window.open("https://wa.me/?text=" + encodeURIComponent(quoteText), "_blank", "noopener,noreferrer");

  return (
    <div>
      <Topbar title="Stay Quote Estimator" subtitle={`Prepare a quick indicative quote · ${propertyName}`} />
      <main className="mx-auto grid max-w-6xl gap-4 p-4 lg:grid-cols-[1.1fr_0.9fr] lg:p-6">
        <section className="luxe-card space-y-5 rounded-xl p-4 md:p-6">
          <div className="flex items-center gap-2 font-display text-lg"><CalendarDays className="h-5 w-5 text-gold" />Stay details</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1.5 text-sm"><span>Check-in</span><Input type="date" value={checkIn} onChange={(event) => { const value = event.target.value; setCheckIn(value); if (value && value >= checkOut) { const next = new Date(value + "T00:00:00"); next.setDate(next.getDate() + 1); setCheckOut(todayInput(next)); } }} /></label>
            <label className="space-y-1.5 text-sm"><span>Check-out</span><Input type="date" min={checkIn} value={checkOut} onChange={(event) => setCheckOut(event.target.value)} /></label>
          </div>
          <div className="rounded-lg border border-gold/30 bg-gold-soft/30 px-3 py-2 text-sm">{nights} {nights === 1 ? "night" : "nights"}</div>
          <div className="space-y-3">
            <div className="text-sm font-medium">Rooms and nightly rates</div>
            {propertyRoomTypes.map((room) => <div key={room.name} className="space-y-2 rounded-lg border border-border/60 p-3">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                <div className="min-w-0"><div className="font-medium">{room.name}</div><label className="mt-1 flex max-w-44 items-center gap-1 text-xs text-muted-foreground">₹ <Input aria-label={room.name + " nightly tariff"} className="h-8" type="number" min="0" step="100" value={rates[room.name] ?? room.rate} onChange={(event) => setRates((current) => ({ ...current, [room.name]: Math.max(0, Number(event.target.value) || 0) }))} /> / night</label></div>
                <div className="flex items-center gap-2"><Button size="icon" variant="outline" aria-label={"Remove one " + room.name} onClick={() => adjustCount(room.name, -1)}><Minus className="h-4 w-4" /></Button><span className="w-5 text-center tabular-nums">{counts[room.name] ?? 0}</span><Button size="icon" variant="outline" aria-label={"Add one " + room.name} onClick={() => adjustCount(room.name, 1)}><Plus className="h-4 w-4" /></Button></div>
              </div>
              {(counts[room.name] ?? 0) > 0 && (
                <div className="flex items-center justify-between border-t border-border/50 pt-2 text-xs text-muted-foreground">
                  <span>Extra adults / {room.name} (₹500/night)</span>
                  <div className="flex items-center gap-2">
                    <Button size="icon" variant="outline" className="h-7 w-7" aria-label={`Decrease extra adults per ${room.name}`} onClick={() => setExtraPerRoom((c) => ({ ...c, [room.name]: Math.max(0, (c[room.name] ?? 0) - 1) }))}><Minus className="h-3 w-3" /></Button>
                    <span className="w-5 text-center tabular-nums text-foreground">{extraPerRoom[room.name] ?? 0}</span>
                    <Button size="icon" variant="outline" className="h-7 w-7" aria-label={`Increase extra adults per ${room.name}`} onClick={() => setExtraPerRoom((c) => ({ ...c, [room.name]: Math.min(3, (c[room.name] ?? 0) + 1) }))}><Plus className="h-3 w-3" /></Button>
                  </div>
                </div>
              )}
            </div>)}
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <CountControl label="Other extra adults · ₹500/n" value={extraAdults} onChange={setExtraAdults} />
            <CountControl label="Children · no add-on" value={children} onChange={setChildren} />
            <CountControl label="Security deposit (₹ · 0% GST)" value={securityDeposit} onChange={setSecurityDeposit} />
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-border/60 px-3 text-sm"><input type="checkbox" checked={early} onChange={(event) => setEarly(event.target.checked)} />Early check-in before 12 PM (+₹500)</label>
            <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-border/60 px-3 text-sm"><input type="checkbox" checked={late} onChange={(event) => setLate(event.target.checked)} />Late checkout after 11 AM (+₹500)</label>
          </div>
        </section>
        <section className="luxe-card flex flex-col rounded-xl p-4 md:p-6">
          <div className="text-xs uppercase tracking-[0.18em] text-gold">Quote summary</div>
          <div className="mt-4 flex-1 space-y-3 text-sm">
            <SummaryLine label={"Room rent · " + nights + " nights"} value={inr(summary.roomRent)} />
            {summary.extraCharge > 0 && <SummaryLine label="Extra adults" value={inr(summary.extraCharge)} />}
            {early && <SummaryLine label="Early check-in" value={inr(500)} />}
            {late && <SummaryLine label="Late checkout" value={inr(500)} />}
            <SummaryLine label="Subtotal" value={inr(summary.subtotal)} />
            <SummaryLine label={"Estimated GST (" + taxRatePercent + "%)"} value={inr(summary.gst)} />
            <div className="border-t border-border pt-3"><SummaryLine label="Accommodation total" value={inr(summary.total)} strong /></div>
            {summary.securityDeposit > 0 && (
              <>
                <SummaryLine label="Refundable security deposit (0% GST)" value={inr(summary.securityDeposit)} />
                <div className="border-t border-border pt-2"><SummaryLine label="Grand total payable" value={inr(summary.grandTotal)} strong /></div>
              </>
            )}
            {children > 0 && <p className="text-xs text-muted-foreground">Children: {children} · included without an added charge in this estimate.</p>}
            <p className="text-[11px] leading-relaxed text-muted-foreground">Estimate uses the property tax rate configured in Operations settings. Confirm the hotel’s registered tax treatment and child policy before quoting.</p>
          </div>
          <Button className="mt-5 w-full" onClick={shareQuote} disabled={!roomSelections.some((room) => room.count > 0)}><MessageCircle className="mr-2 h-4 w-4" />Share quote on WhatsApp</Button>
        </section>
      </main>
    </div>
  );
}

function CountControl({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return <label className="space-y-1.5 text-xs text-muted-foreground"><span>{label}</span><Input type="number" min="0" step="1" value={value} onChange={(event) => onChange(Math.max(0, Math.floor(Number(event.target.value) || 0)))} /></label>;
}

function SummaryLine({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return <div className={"flex items-center justify-between gap-3 " + (strong ? "font-semibold" : "")}><span className={strong ? "text-base" : "text-muted-foreground"}>{label}</span><span className={strong ? "text-lg text-gold" : "tabular-nums"}>{value}</span></div>;
}

function displayDate(value: string): string {
  const date = new Date(value + "T00:00:00");
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}
