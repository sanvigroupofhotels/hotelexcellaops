import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { Check, Copy, ExternalLink, Loader2, Printer, QrCode, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useActivePropertyId } from "@/context/property-context";
import { useUserRole } from "@/hooks/use-role";
import { getPropertyDisplayName, scopedSettingKey } from "@/lib/property-domain";
import {
  buildPropertyReviewTagUrl,
  resolvePropertyGoogleReviewUrl,
} from "@/lib/review-assistant-core";

export function ReviewTagQrCard() {
  const qc = useQueryClient();
  const { isAdmin } = useUserRole();
  const propertyId = useActivePropertyId();
  const isGroupAll = !propertyId || propertyId === "all";
  const propertyName = isGroupAll ? "All Properties" : getPropertyDisplayName(propertyId);

  const settingQ = useQuery({
    queryKey: ["external-review-url-setting", propertyId || "none"],
    enabled: isAdmin && !isGroupAll,
    queryFn: async () => {
      const { data } = await supabase
        .from("app_settings" as any)
        .select("value")
        .eq("key", scopedSettingKey("external_review_url", propertyId))
        .maybeSingle();
      const val = (data as any)?.value;
      if (typeof val === "string") return val;
      if (val && typeof val === "object" && typeof val.url === "string") return val.url;
      return "";
    },
  });

  const [urlDraft, setUrlDraft] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    setUrlDraft(settingQ.data ?? "");
  }, [settingQ.data]);

  const saveM = useMutation({
    mutationFn: async () => {
      const trimmed = urlDraft.trim();
      if (trimmed && !/^https?:\/\//i.test(trimmed)) {
        throw new Error("Please enter a valid http:// or https:// Google Review URL.");
      }
      const key = scopedSettingKey("external_review_url", propertyId);
      if (!trimmed) {
        const { error } = await supabase.from("app_settings" as any).delete().eq("key", key);
        if (error) throw error;
        return "";
      }
      const { error } = await supabase
        .from("app_settings" as any)
        .upsert({ key, value: trimmed } as any, { onConflict: "key" });
      if (error) throw error;
      return trimmed;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["external-review-url-setting"] });
      qc.invalidateQueries({ queryKey: ["external-review-url"] });
      qc.invalidateQueries({ queryKey: ["public-review-context"] });
      toast.success(`Google Review link updated for ${propertyName}`);
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not save Google Review URL"),
  });

  if (!isAdmin) return null;

  const nfcUrl = isGroupAll ? "" : buildPropertyReviewTagUrl(propertyId, { source: "nfc" });
  const qrUrl = isGroupAll ? "" : buildPropertyReviewTagUrl(propertyId, { source: "qr" });
  const effectiveGoogleUrl = isGroupAll
    ? null
    : resolvePropertyGoogleReviewUrl(propertyId, urlDraft || settingQ.data);

  const handleCopy = async (text: string, key: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success(`${label} copied`);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      toast.error("Could not copy to clipboard");
    }
  };

  const handlePrintPoster = () => {
    if (!qrUrl || typeof window === "undefined") return;
    const svgEl = document.getElementById("heos-review-tag-qr-svg");
    const svgMarkup = svgEl ? svgEl.outerHTML : "";
    const w = window.open("", "_blank", "width=480,height=640");
    if (!w) {
      toast.error("Allow popups to print the QR standee card.");
      return;
    }
    w.document.write(`<!doctype html>
<html>
<head>
  <title>Review QR Card — ${propertyName}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; display:flex; align-items:center; justify-content:center; min-height:100vh; margin:0; background:#fff; color:#111; }
    .card { width: 320px; border: 2px solid #c9a24d; border-radius: 16px; padding: 28px 22px; text-align:center; }
    h1 { font-size: 20px; margin: 0 0 6px; }
    p { font-size: 13px; color: #555; margin: 0 0 18px; }
    .qr { display:inline-block; padding: 12px; border: 1px solid #e5e7eb; border-radius: 12px; }
    .foot { margin-top: 16px; font-size: 11px; color: #666; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${propertyName}</h1>
    <p>Loved your stay? Scan to share a quick 15-second review!</p>
    <div class="qr">${svgMarkup}</div>
    <div class="foot">Tap highlights · AI-assisted draft · Direct Google post</div>
  </div>
  <script>window.onload = () => { window.print(); };</script>
</body>
</html>`);
    w.document.close();
  };

  return (
    <div className="bg-card border border-border rounded-lg p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-lg text-foreground flex items-center gap-2">
            <QrCode className="h-4 w-4 text-gold" /> NFC &amp; QR Review Tag Assistant
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Write this URL onto Reception NFC standees/cards or print the QR card for rooms &amp; dining tables.
          </p>
        </div>
      </div>

      {isGroupAll ? (
        <div className="rounded-md border border-border/70 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
          Select a specific hotel (Hotel Excella or The Sunrise Inn) in the sidebar to configure its Google Review URL and NFC/QR tag link.
        </div>
      ) : (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-[11px] uppercase tracking-wider text-muted-foreground">
              Google Review URL ({propertyName})
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="url"
                value={urlDraft}
                onChange={(e) => setUrlDraft(e.target.value)}
                placeholder="https://search.google.com/local/writereview?placeid=..."
                className="flex-1 bg-input/60 border border-border rounded-md px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-gold/40"
              />
              <button
                type="button"
                onClick={() => saveM.mutate()}
                disabled={saveM.isPending}
                className="inline-flex items-center justify-center gap-1.5 gold-gradient text-charcoal rounded-md px-4 py-2 text-xs font-medium disabled:opacity-60"
              >
                {saveM.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Link
              </button>
            </div>
            {!effectiveGoogleUrl && (
              <p className="text-[11px] text-amber-400">
                No Google Review URL set yet for {propertyName}. Guests will see an appreciation message without falling back to Hotel Excella.
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-4 items-center rounded-lg border border-border/70 bg-muted/10 p-4">
            <div className="space-y-3 min-w-0">
              <div className="space-y-1">
                <div className="text-[11px] uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <Smartphone className="h-3.5 w-3.5 text-gold" /> NFC Tag URL (Write with NFC Tools)
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 truncate rounded bg-background border border-border px-2.5 py-1.5 text-[11px]">
                    {nfcUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopy(nfcUrl, "nfc", "NFC URL")}
                    className="shrink-0 inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs hover:bg-muted"
                  >
                    {copiedKey === "nfc" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    Copy
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopy(qrUrl, "qr", "QR URL")}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted"
                >
                  {copiedKey === "qr" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                  Copy QR Link
                </button>
                <button
                  type="button"
                  onClick={handlePrintPoster}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted"
                >
                  <Printer className="h-3.5 w-3.5 text-gold" /> Print QR Standee
                </button>
                <a
                  href={`/review?property=${encodeURIComponent(propertyId)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted"
                >
                  Preview Page <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            </div>

            <div className="flex flex-col items-center justify-center rounded-lg bg-white p-3 border border-border shrink-0">
              <QRCodeSVG
                id="heos-review-tag-qr-svg"
                value={qrUrl}
                size={112}
                level="M"
                includeMargin={false}
              />
              <span className="mt-1.5 text-[10px] font-medium text-neutral-700">{propertyName}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
