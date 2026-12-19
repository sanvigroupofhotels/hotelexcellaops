import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { CheckCircle2, AlertTriangle, QrCode, FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import type { BrandingSettings } from "@/lib/branding";
import { getOpsSettings } from "@/lib/app-settings-api";
import { listRoomRates } from "@/lib/rates-api";
import { buildInvoiceDocument } from "@/lib/invoice-document";
import { downloadInvoicePdf, prepareInvoicePdf } from "@/lib/invoice-pdf";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export interface LaunchChecklistItem {
  key: string;
  label: string;
  passed: boolean;
  detail: string;
}

export function evaluateLaunchReadiness(
  branding: BrandingSettings,
  rates: Array<{ room_type: string; base_rate: number; active?: boolean | null }>,
  taxRatePercent: number = 5,
): {
  items: LaunchChecklistItem[];
  passedCount: number;
  totalCount: number;
  ready: boolean;
} {
  const has = (s: string | null | undefined) => Boolean(String(s ?? "").trim());
  const activeTypes = new Set(
    rates.filter((r) => r.active !== false && Number(r.base_rate) > 0).map((r) => r.room_type),
  );
  const hasSunriseCats = activeTypes.has("Deluxe Double") && activeTypes.has("Deluxe Single");

  const items: LaunchChecklistItem[] = [
    { key: "legal_name", label: "Legal Entity Name configured", passed: has(branding.legal_name), detail: branding.legal_name || "Missing" },
    {
      key: "gstin",
      label: "GSTIN entered (or 0% tax confirmed)",
      passed: has(branding.gstin) || Number(taxRatePercent) === 0,
      detail: has(branding.gstin) ? branding.gstin : Number(taxRatePercent) === 0 ? "0% tax" : "Missing",
    },
    { key: "address", label: "Official Street Address saved", passed: has(branding.address), detail: has(branding.address) ? "Saved" : "Missing" },
    { key: "phone", label: "Reception Phone saved", passed: has(branding.phone), detail: branding.phone || "Missing" },
    {
      key: "whatsapp",
      label: "WhatsApp Reservation Phone saved",
      passed: has(branding.whatsapp_phone) || has(branding.phone),
      detail: branding.whatsapp_phone || branding.phone || "Missing",
    },
    {
      key: "upi",
      label: "Counter UPI VPA & Payee Name saved",
      passed: has(branding.upi_vpa) && has(branding.upi_payee_name),
      detail: has(branding.upi_vpa) ? `${branding.upi_vpa}` : "Missing",
    },
    { key: "signature", label: "Authorised Signature uploaded / copied", passed: has(branding.signature_url), detail: has(branding.signature_url) ? "Uploaded" : "Missing" },
    {
      key: "rates",
      label: "Categories & Tariffs active (Deluxe Double, Deluxe Single)",
      passed: hasSunriseCats,
      detail: hasSunriseCats ? "Active" : "Missing tariffs",
    },
  ];

  const passedCount = items.filter((i) => i.passed).length;
  return {
    items,
    passedCount,
    totalCount: items.length,
    ready: passedCount === items.length,
  };
}

export function SunriseLaunchReadinessCard({
  propertyId,
  draft,
}: {
  propertyId: string;
  draft: BrandingSettings;
}) {
  const [qrOpen, setQrOpen] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);

  const { data: rates = [] } = useQuery({
    queryKey: ["room-rates", propertyId],
    queryFn: () => listRoomRates(propertyId),
  });
  const { data: ops } = useQuery({
    queryKey: ["ops-settings", propertyId],
    queryFn: () => getOpsSettings(propertyId),
  });

  const evalResult = evaluateLaunchReadiness(draft, rates as any[], ops?.tax_rate_percent ?? 5);
  const upiUri = draft.upi_vpa
    ? `upi://pay?pa=${encodeURIComponent(draft.upi_vpa)}&pn=${encodeURIComponent(draft.upi_payee_name || draft.name || "Hotel The Sunrise Inn")}&cu=INR`
    : "";

  const handleTestProforma = async () => {
    setPdfBusy(true);
    try {
      const today = new Date().toISOString().slice(0, 10);
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      const sampleModel = buildInvoiceDocument({
        booking: {
          id: "sample-sunrise",
          property_id: propertyId,
          booking_reference: "TSIB-SAMPLE",
          guest_name: "Sample Guest",
          phone: draft.phone || "9999999999",
          check_in: today,
          check_out: tomorrow,
          nights: 1,
          adults: 2,
          children: 0,
          guests: 2,
          room_details: "Deluxe Double",
          amount: 2500,
          advance_paid: 500,
          status: "Confirmed",
          tax_rate: (ops?.tax_rate_percent ?? 5) / 100,
          taxes_included: true,
        } as any,
        items: [
          {
            id: "sample-item",
            room_type: "Deluxe Double",
            rooms: 1,
            nights: 1,
            rate: 2500,
            check_in: today,
            check_out: tomorrow,
            adults: 2,
            children: 0,
          } as any,
        ],
        payments: [],
        charges: [],
        branding: draft,
      });
      const prepared = await prepareInvoicePdf(sampleModel);
      downloadInvoicePdf(prepared);
      toast.success("Sample Proforma Invoice downloaded");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not generate sample Proforma PDF");
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="luxe-card rounded-xl p-5 border border-gold/40 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-display text-base md:text-lg text-foreground">
            Sunrise Inn Launch Readiness Checklist
          </h4>
          <p className="text-xs text-muted-foreground">
            {evalResult.passedCount} of {evalResult.totalCount} mandatory launch requirements completed
          </p>
        </div>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-medium border ${
            evalResult.ready
              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-400"
              : "border-amber-500/40 bg-amber-500/15 text-amber-400"
          }`}
        >
          {evalResult.ready ? "Launch Ready" : "Action Needed"}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
        {evalResult.items.map((item) => (
          <div
            key={item.key}
            className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-secondary/20 px-3 py-2"
          >
            <div className="flex items-center gap-2 min-w-0">
              {item.passed ? (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
              )}
              <span className="truncate">{item.label}</span>
            </div>
            <span className={`text-[10.5px] shrink-0 ${item.passed ? "text-emerald-400" : "text-amber-400"}`}>
              {item.passed ? "Pass" : "Missing"}
            </span>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!draft.upi_vpa}
          onClick={() => setQrOpen(true)}
          className="gap-1.5 text-xs"
        >
          <QrCode className="h-3.5 w-3.5 text-gold" /> Test Counter UPI QR
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pdfBusy}
          onClick={() => void handleTestProforma()}
          className="gap-1.5 text-xs"
        >
          {pdfBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5 text-gold" />}
          Test Proforma Invoice
        </Button>
      </div>

      <Dialog open={qrOpen} onOpenChange={setQrOpen}>
        <DialogContent className="sm:max-w-xs">
          <DialogHeader>
            <DialogTitle className="font-display text-base">Counter UPI QR Preview</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col items-center gap-3 py-2">
            {upiUri ? (
              <>
                <div className="rounded-lg bg-white p-3">
                  <QRCodeSVG value={upiUri} size={180} level="M" />
                </div>
                <div className="text-center text-xs space-y-0.5">
                  <div className="font-medium text-foreground">{draft.upi_payee_name || draft.name}</div>
                  <div className="font-mono text-muted-foreground">{draft.upi_vpa}</div>
                </div>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">Enter Counter UPI VPA first.</p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
