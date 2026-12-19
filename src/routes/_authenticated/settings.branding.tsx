import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getBrandingSettings, setBrandingSettings, type BrandingSettings } from "@/lib/app-settings-api";
import { toast } from "sonner";
import { Loader2, Upload, X, RefreshCw, Check, Scissors, Copy } from "lucide-react";
import { cn } from "@/lib/utils";
import { fileToDataURL, processSignature, type SignatureProcessResult } from "@/lib/signature-processor";
import { Button } from "@/components/ui/button";
import { brandingSchema } from "@/lib/branding.functions";
import { useActivePropertyId, useProperty, resolveConcretePropertyId } from "@/context/property-context";
import { updatePropertyTaxIdentity } from "@/lib/finance/finance-api";
import { extractPanFromGstin, extractStateCodeFromGstin } from "@/lib/finance/tax-identity";
import type { GstFilingFrequency, GstRecognitionBasis } from "@/lib/finance/types";
import { DEFAULT_PROPERTY_ID, getPropertyDisplayName } from "@/lib/property-domain";
import crest from "@/assets/excella-crown-white-complete.webp.asset.json";
import { AdminOnly } from "@/components/admin-only";
import { SunriseLaunchReadinessCard } from "@/components/sunrise-launch-readiness";

export const Route = createFileRoute("/_authenticated/settings/branding")({
  component: () => <AdminOnly><BrandingPage /></AdminOnly>,
  head: () => ({ meta: [
    { title: "Branding & Invoice Identity — HEOS" },
    { name: "description", content: "Property legal identity, logo, signature, UPI and invoice settings." },
    { property: "og:title", content: "Branding & Invoice Identity — HEOS" },
    { property: "og:description", content: "Property legal identity, logo, signature, UPI and invoice settings." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
});

const inputCls = "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40";
const labelCls = "text-[11px] uppercase tracking-wider text-muted-foreground";

const MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MB raw upload accepted; processing shrinks it.

function BrandingPage() {
  const qc = useQueryClient();
  const propertyId = useActivePropertyId();
  const { activeProperty, isAllPropertiesMode } = useProperty();
  const propertyName = activeProperty?.name ?? getPropertyDisplayName(propertyId);
  const { data, isLoading } = useQuery({
    queryKey: ["branding-settings", propertyId],
    queryFn: () => getBrandingSettings(propertyId),
  });
  const [draftState, setDraftState] = useState<{ propertyId: string; values: BrandingSettings } | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewData, setReviewData] = useState<SignatureProcessResult | null>(null);
  const [processing, setProcessing] = useState(false);
  const [copyingSig, setCopyingSig] = useState(false);
  useEffect(() => {
    if (data) setDraftState({ propertyId, values: data });
  }, [data, propertyId]);

  const draft = draftState?.propertyId === propertyId ? draftState.values : null;
  const setDraft = (next: BrandingSettings) => setDraftState({ propertyId, values: next });

  const save = useMutation({
    mutationFn: () => {
      if (!draft || draftState?.propertyId !== propertyId) throw new Error("Settings not loaded for this property");
      return setBrandingSettings(brandingSchema.parse({ ...draft, property_id: propertyId }), propertyId);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["branding-settings"] });
      qc.invalidateQueries({ queryKey: ["hotel-settings"] });
      qc.invalidateQueries({ queryKey: ["staff-invoice"] });
      qc.invalidateQueries({ queryKey: ["properties"] });
      qc.invalidateQueries({ queryKey: ["be"] });
      qc.invalidateQueries({ queryKey: ["portal-booking"] });
      toast.success(`Saved branding for ${propertyName}`);
    },
    onError: (e: any) => toast.error(e.message),
  });

  const runProcess = async (originalDataUrl: string, crop?: { x: number; y: number; w: number; h: number }) => {
    setProcessing(true);
    try {
      const out = await processSignature(originalDataUrl, { crop });
      setReviewData(out);
      setReviewOpen(true);
    } catch (e: any) {
      toast.error(e?.message ?? "Could not process signature");
    } finally {
      setProcessing(false);
    }
  };

  const onPickSignature = async (file: File | null) => {
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) {
      toast.error("Please upload a PNG, JPG, or WebP file.");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      toast.error(`Please upload a file under ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`);
      return;
    }
    try {
      const original = await fileToDataURL(file);
      await runProcess(original);
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to load image");
    }
  };

  const onCopyExcellaSignature = async () => {
    if (!draft || propertyId === DEFAULT_PROPERTY_ID) return;
    setCopyingSig(true);
    try {
      const excella = await qc.fetchQuery({
        queryKey: ["branding-settings", DEFAULT_PROPERTY_ID],
        queryFn: () => getBrandingSettings(DEFAULT_PROPERTY_ID),
      });
      if (!excella.signature_url?.trim()) {
        toast.error("Hotel Excella does not have a saved signature yet.");
        return;
      }
      setDraft({
        ...draft,
        signature_url: excella.signature_url,
        signatory_designation: draft.signatory_designation.trim() || `Authorised Signatory · ${propertyName}`,
      });
      toast.success("Copied signature from Hotel Excella. Click Save to apply.");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not copy signature from Hotel Excella.");
    } finally {
      setCopyingSig(false);
    }
  };

  if (isLoading || !draft) return <div className="luxe-card rounded-xl p-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>;
  return (
    <div className="space-y-4 py-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-lg md:text-xl">Branding & Invoice Identity</h3>
        <span className="rounded-full border border-gold/40 bg-gold/10 px-2.5 py-0.5 text-xs font-medium text-gold">{propertyName}</span>
      </div>
      {(propertyId === "hotel-the-sunrise-inn" || isAllPropertiesMode) && (
        <SunriseLaunchReadinessCard propertyId="hotel-the-sunrise-inn" draft={draft} />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Legal Entity Name"><input aria-label="Legal Entity Name" className={inputCls} maxLength={200} value={draft.legal_name} onChange={(e) => setDraft({ ...draft, legal_name: e.target.value })} /></Field>
        <Field label="Unit / Hotel Name"><input aria-label="Unit / Hotel Name" className={inputCls} maxLength={150} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
        <Field label="GSTIN"><input aria-label="Hotel GSTIN" className={inputCls} maxLength={15} value={draft.gstin} onChange={(e) => setDraft({ ...draft, gstin: e.target.value.toUpperCase() })} /></Field>
        <Field label="Contact Number"><input aria-label="Contact Number" className={inputCls} maxLength={32} value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} /></Field>
        <Field label="WhatsApp Number"><input aria-label="WhatsApp Number" className={inputCls} maxLength={32} value={draft.whatsapp_phone} onChange={(e) => setDraft({ ...draft, whatsapp_phone: e.target.value })} placeholder="Defaults to Contact Number if same" /></Field>
        <Field label="Email"><input aria-label="Hotel Email" type="email" className={inputCls} maxLength={255} value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} /></Field>
        <Field label="Website"><input aria-label="Hotel Website" className={inputCls} maxLength={255} value={draft.website} onChange={(e) => setDraft({ ...draft, website: e.target.value })} /></Field>
        <Field label="Counter UPI VPA"><input aria-label="Counter UPI VPA" className={inputCls} maxLength={120} value={draft.upi_vpa} onChange={(e) => setDraft({ ...draft, upi_vpa: e.target.value.trim() })} placeholder="merchant@bank" /></Field>
        <Field label="Counter UPI Payee Name"><input aria-label="Counter UPI Payee Name" className={inputCls} maxLength={150} value={draft.upi_payee_name} onChange={(e) => setDraft({ ...draft, upi_payee_name: e.target.value })} placeholder={propertyName} /></Field>
      </div>
      <Field label="Official Address"><textarea aria-label="Official Address" className={cn(inputCls, "min-h-[80px]")} maxLength={1000} value={draft.address} onChange={(e) => setDraft({ ...draft, address: e.target.value })} /></Field>
      <div className="space-y-2 border-t border-border pt-4"><div className={labelCls}>Hotel Logo</div><div className="flex flex-wrap items-center gap-3">
        {draft.logo_url && <img src={draft.logo_url} alt="Hotel logo" className="h-20 w-32 rounded-md bg-invoice-paper object-contain" />}
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-xs"><Upload className="h-4 w-4" /> Upload Logo<input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={async (e) => { const file = e.target.files?.[0]; e.currentTarget.value = ""; if (!file) return; if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > MAX_UPLOAD_BYTES) { toast.error("Use a PNG, JPG or WebP under 4 MB."); return; } try { setDraft({ ...draft, logo_url: await fileToDataURL(file) }); } catch { toast.error("Could not load logo"); } }} /></label>
        {propertyId === DEFAULT_PROPERTY_ID && <Button variant="outline" size="sm" onClick={() => setDraft({ ...draft, logo_url: crest.url })}>Use Hotel Crown</Button>}
        {draft.logo_url && <Button variant="ghost" size="icon" aria-label="Remove logo" onClick={() => setDraft({ ...draft, logo_url: "" })}><X /></Button>}
      </div></div>
      <Field label="Guest Portal Title"><input className={inputCls} value={draft.portal_title} onChange={(e) => setDraft({ ...draft, portal_title: e.target.value })} /></Field>
      <Field label="Welcome Message"><textarea className={cn(inputCls, "min-h-[80px]")} value={draft.welcome_message} onChange={(e) => setDraft({ ...draft, welcome_message: e.target.value })} /></Field>
      <Field label="Invoice Footer"><textarea className={cn(inputCls, "min-h-[80px]")} value={draft.invoice_footer} onChange={(e) => setDraft({ ...draft, invoice_footer: e.target.value })} /></Field>

      <div className="space-y-1.5 pt-2 border-t border-border">
        <div className={labelCls}>Authorised Signature (Invoice + Proforma)</div>
        <div className="flex items-start gap-4 flex-wrap">
          {draft.signature_url ? (
            <div className="relative">
              <img src={draft.signature_url} alt="Authorised signature"
                className="signature-checker h-20 w-auto max-w-[220px] rounded border border-border object-contain p-1" />
              <Button size="icon" variant="destructive" onClick={() => setDraft({ ...draft, signature_url: "" })}
                className="absolute -top-2 -right-2 rounded-full bg-destructive text-destructive-foreground p-0.5 shadow"
                title="Remove signature">
                <X className="h-3 w-3" />
              </Button>
            </div>
          ) : (
            <div className="h-20 w-[220px] rounded border border-dashed border-border flex items-center justify-center text-[11px] text-muted-foreground">
              No signature uploaded
            </div>
          )}
          <label className="inline-flex items-center gap-1.5 cursor-pointer rounded-md border border-border bg-card px-3 py-2 text-xs hover:border-gold/40 disabled:opacity-60">
            {processing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            {draft.signature_url ? "Replace" : "Upload"} Signature
            <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden"
              disabled={processing}
              onChange={(e) => { const f = e.target.files?.[0] ?? null; e.currentTarget.value = ""; void onPickSignature(f); }} />
          </label>
          {propertyId !== DEFAULT_PROPERTY_ID && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={processing || copyingSig}
              onClick={() => void onCopyExcellaSignature()}
            >
              {copyingSig ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Copy className="h-3.5 w-3.5 mr-1" />}
              Copy Signature from Hotel Excella
            </Button>
          )}
        </div>
      </div>

      <Field label="Signatory Designation">
        <input className={inputCls} value={draft.signatory_designation}
          onChange={(e) => setDraft({ ...draft, signatory_designation: e.target.value })}
          placeholder={`Authorised Signatory · ${propertyName}`} />
      </Field>

      <div className="flex justify-end pt-2">
        <Button onClick={() => save.mutate()} disabled={save.isPending}
          className="inline-flex items-center gap-1.5 gold-gradient text-charcoal rounded-md px-5 py-2 text-xs font-medium disabled:opacity-60">
          {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
        </Button>
      </div>

      <EntityTaxIdentityCard propertyId={resolveConcretePropertyId(propertyId)} propertyName={propertyName} gstinHint={draft.gstin} />

      {reviewOpen && reviewData && (
        <SignatureReview
          result={reviewData}
          onAccept={() => {
            setDraft({ ...draft, signature_url: reviewData.dataUrl });
            setReviewOpen(false);
            setReviewData(null);
            toast.success("Signature processed. Remember to Save.");
          }}
          onReprocess={(crop) => runProcess(reviewData.originalDataUrl, crop)}
          onCancel={() => { setReviewOpen(false); setReviewData(null); }}
          processing={processing}
        />
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (<div className="space-y-1.5"><div className={labelCls}>{label}</div>{children}</div>);
}

function EntityTaxIdentityCard({
  propertyId,
  propertyName,
  gstinHint,
}: {
  propertyId: string;
  propertyName: string;
  gstinHint?: string;
}) {
  const qc = useQueryClient();
  const { properties } = useProperty();
  const prop = properties.find((p) => p.id === propertyId);
  const [pan, setPan] = useState(prop?.pan ?? "");
  const [stateCode, setStateCode] = useState(prop?.state_code ?? "");
  const [frequency, setFrequency] = useState<GstFilingFrequency>(
    prop?.gst_filing_frequency === "qrmp" ? "qrmp" : "monthly",
  );
  const [basis, setBasis] = useState<GstRecognitionBasis>(
    prop?.gst_recognition_basis === "checkin" || prop?.gst_recognition_basis === "payment"
      ? prop.gst_recognition_basis
      : "checkout",
  );

  useEffect(() => {
    setPan(prop?.pan ?? "");
    setStateCode(prop?.state_code ?? extractStateCodeFromGstin(gstinHint) ?? "");
    setFrequency(prop?.gst_filing_frequency === "qrmp" ? "qrmp" : "monthly");
    setBasis(
      prop?.gst_recognition_basis === "checkin" || prop?.gst_recognition_basis === "payment"
        ? prop.gst_recognition_basis
        : "checkout",
    );
  }, [prop?.id, prop?.pan, prop?.state_code, prop?.gst_filing_frequency, prop?.gst_recognition_basis, gstinHint]);

  const suggestedPan = extractPanFromGstin(gstinHint);

  const saveTax = useMutation({
    mutationFn: () =>
      updatePropertyTaxIdentity({
        propertyId,
        pan: pan.trim().toUpperCase() || null,
        state_code: stateCode.trim() || null,
        gst_filing_frequency: frequency,
        gst_recognition_basis: basis,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["properties"] });
      toast.success(`Saved PAN & GST filing profile for ${propertyName}`);
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Failed to save tax profile"),
  });

  return (
    <div className="mt-4 space-y-4 rounded-xl border border-border/70 bg-muted/10 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-display text-base">Entity PAN & GST Filing Profile</h4>
          <p className="text-[11px] text-muted-foreground">
            Per-property Income Tax PAN (for independent CA schedules & consolidated group ITR) and GST return preferences.
          </p>
        </div>
        {suggestedPan && !pan.trim() && (
          <Button type="button" variant="outline" size="sm" onClick={() => setPan(suggestedPan)}>
            Use PAN from GSTIN ({suggestedPan})
          </Button>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Income Tax PAN">
          <input
            aria-label="Entity PAN"
            className={inputCls}
            maxLength={10}
            value={pan}
            onChange={(e) => setPan(e.target.value.toUpperCase())}
            placeholder="ABCDE1234F"
          />
        </Field>
        <Field label="GST State Code">
          <input
            aria-label="GST State Code"
            className={inputCls}
            maxLength={2}
            value={stateCode}
            onChange={(e) => setStateCode(e.target.value.replace(/\D/g, "").slice(0, 2))}
            placeholder="37"
          />
        </Field>
        <Field label="GST Filing Frequency">
          <select
            aria-label="GST Filing Frequency"
            className={inputCls}
            value={frequency}
            onChange={(e) => setFrequency(e.target.value === "qrmp" ? "qrmp" : "monthly")}
          >
            <option value="monthly">Monthly (GSTR-1 + 3B)</option>
            <option value="qrmp">Quarterly (QRMP)</option>
          </select>
        </Field>
        <Field label="GST Recognition Basis">
          <select
            aria-label="GST Recognition Basis"
            className={inputCls}
            value={basis}
            onChange={(e) =>
              setBasis(
                e.target.value === "checkin" || e.target.value === "payment"
                  ? e.target.value
                  : "checkout",
              )
            }
          >
            <option value="checkout">Check-Out / Tax Invoice Date</option>
            <option value="checkin">Check-In Date</option>
            <option value="payment">Payment Receipt Date</option>
          </select>
        </Field>
      </div>
      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={saveTax.isPending}
          onClick={() => saveTax.mutate()}
        >
          {saveTax.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
          Save Tax Profile
        </Button>
      </div>
    </div>
  );
}

/* ─────────────────────── Signature Review Modal ─────────────────────── */

function SignatureReview({
  result, onAccept, onReprocess, onCancel, processing,
}: {
  result: SignatureProcessResult;
  onAccept: () => void;
  onReprocess: (crop?: { x: number; y: number; w: number; h: number }) => void;
  onCancel: () => void;
  processing: boolean;
}) {
  const [cropMode, setCropMode] = useState(false);

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="luxe-card rounded-xl p-5 w-full max-w-2xl space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h4 className="font-display text-lg">Review Processed Signature</h4>
            <p className="text-[11px] text-muted-foreground">
              Compare the original upload with the processed result. Accept to save, or reprocess with a manual crop for a cleaner isolation.
            </p>
          </div>
          <button onClick={onCancel} className="p-1.5 rounded-md hover:bg-muted"><X className="h-4 w-4" /></button>
        </div>

        {result.lowConfidence && !cropMode && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/5 text-amber-500 text-xs p-3">
            The signature could not be isolated cleanly. Try <b>Select Region</b> to crop just the signature before reprocessing.
          </div>
        )}

        {!cropMode ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <PreviewTile label="Original Upload" src={result.originalDataUrl} checker={false} />
            <PreviewTile label="Processed" src={result.dataUrl} checker />
          </div>
        ) : (
          <CropSelector src={result.originalDataUrl} onCancel={() => setCropMode(false)}
            onConfirm={(crop) => { setCropMode(false); onReprocess(crop); }} />
        )}

        {!cropMode && (
          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-border/60">
            <button onClick={onCancel}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-2 text-xs">
              Upload Different Image
            </button>
            <button onClick={() => setCropMode(true)} disabled={processing}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-2 text-xs disabled:opacity-60">
              <Scissors className="h-3.5 w-3.5" /> Select Region
            </button>
            <button onClick={() => onReprocess()} disabled={processing}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-2 text-xs disabled:opacity-60">
              {processing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Reprocess
            </button>
            <button onClick={onAccept} disabled={processing}
              className="inline-flex items-center gap-1.5 gold-gradient text-charcoal rounded-md px-4 py-2 text-xs font-medium disabled:opacity-60">
              <Check className="h-3.5 w-3.5" /> Accept & Use
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function PreviewTile({ label, src, checker }: { label: string; src: string; checker: boolean }) {
  return (
    <div className="space-y-1">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="rounded-md border border-border h-40 flex items-center justify-center overflow-hidden"
        style={checker
          ? { background: "repeating-conic-gradient(#e5e7eb 0% 25%, #ffffff 0% 50%) 50% / 14px 14px" }
          : { background: "#fff" }}>
        <img src={src} alt={label} className="max-h-full max-w-full object-contain" />
      </div>
    </div>
  );
}

/* Simple rectangle-crop selector: drag on the image to pick a region. */
function CropSelector({ src, onConfirm, onCancel }: {
  src: string;
  onConfirm: (crop: { x: number; y: number; w: number; h: number }) => void;
  onCancel: () => void;
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);

  const toLocal = (e: React.PointerEvent) => {
    const el = wrapRef.current;
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture(e.pointerId);
    const p = toLocal(e);
    setDragStart(p);
    setRect({ x: p.x, y: p.y, w: 0, h: 0 });
  };
  const onMove = (e: React.PointerEvent) => {
    if (!dragStart) return;
    const p = toLocal(e);
    setRect({
      x: Math.min(dragStart.x, p.x),
      y: Math.min(dragStart.y, p.y),
      w: Math.abs(p.x - dragStart.x),
      h: Math.abs(p.y - dragStart.y),
    });
  };
  const onUp = () => setDragStart(null);

  const confirm = () => {
    const img = imgRef.current;
    if (!img || !rect || rect.w < 6 || rect.h < 6) {
      onCancel();
      return;
    }
    const sx = img.naturalWidth / img.clientWidth;
    const sy = img.naturalHeight / img.clientHeight;
    onConfirm({
      x: Math.round(rect.x * sx),
      y: Math.round(rect.y * sy),
      w: Math.round(rect.w * sx),
      h: Math.round(rect.h * sy),
    });
  };

  return (
    <div className="space-y-3">
      <p className="text-[11px] text-muted-foreground">
        Drag on the image to draw a rectangle around just the signature, then confirm.
      </p>
      <div ref={wrapRef}
        className="relative inline-block max-w-full rounded-md border border-border bg-white overflow-hidden touch-none select-none"
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}>
        <img ref={imgRef} src={src} alt="Crop original"
          draggable={false}
          className="block max-h-[60vh] w-auto pointer-events-none" />
        {rect && (
          <div className="absolute border-2 border-gold bg-gold/10 pointer-events-none"
            style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }} />
        )}
      </div>
      <div className="flex items-center justify-end gap-2">
        <button onClick={onCancel}
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-2 text-xs">
          Cancel
        </button>
        <button onClick={confirm} disabled={!rect || rect.w < 6 || rect.h < 6}
          className="inline-flex items-center gap-1.5 gold-gradient text-charcoal rounded-md px-4 py-2 text-xs font-medium disabled:opacity-60">
          <Check className="h-3.5 w-3.5" /> Use This Region
        </button>
      </div>
    </div>
  );
}
