import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Loader2, Mic, MicOff, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useActivePropertyId } from "@/context/property-context";
import { useUserRole } from "@/hooks/use-role";
import { useAuth } from "@/lib/auth";
import {
  parseStaffVoiceIntake,
  submitStaffVoiceTickets,
  type StaffVoicePreviewItem,
} from "@/lib/guest-concierge.functions";
import { CONCIERGE_LANGS, useConciergeVoice, type ConciergeLang } from "@/lib/voice-speech";

export function StaffVoiceIntakeButton({ onSubmitted }: { onSubmitted?: () => void }) {
  const { isKitchen } = useUserRole();
  const { user } = useAuth();
  const propertyId = useActivePropertyId();
  const qc = useQueryClient();
  const parseFn = useServerFn(parseStaffVoiceIntake);
  const submitFn = useServerFn(submitStaffVoiceTickets);

  const [open, setOpen] = useState(false);
  const [lang, setLang] = useState<ConciergeLang>("en-IN");
  const [transcript, setTranscript] = useState("");
  const [parsing, setParsing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [previewItems, setPreviewItems] = useState<StaffVoicePreviewItem[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);

  const voice = useConciergeVoice(lang);

  // Third-party kitchen users must never receive staff voice intake
  if (isKitchen) return null;

  const handleParse = async (textToParse: string) => {
    const clean = textToParse.trim();
    if (!clean) return;
    setParsing(true);
    setWarnings([]);
    try {
      const res = (await parseFn({
        data: { propertyId, transcript: clean },
      })) as { previewItems: StaffVoicePreviewItem[]; warnings: string[] };
      setPreviewItems(res.previewItems);
      setWarnings(res.warnings);
    } catch (e: any) {
      toast.error(e?.message ?? "Could not parse voice command");
    } finally {
      setParsing(false);
    }
  };

  const handleConfirm = async () => {
    if (previewItems.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      await submitFn({
        data: {
          propertyId,
          userId: user?.id,
          staffName: (user?.user_metadata as any)?.display_name || user?.email || "Staff (Voice)",
          items: previewItems.map((p) => ({
            roomId: p.roomId,
            itemKey: p.itemKey,
            quantity: p.quantity,
            notes: p.notes,
          })),
        },
      });
      toast.success(`${previewItems.length} service ticket${previewItems.length > 1 ? "s" : ""} created`);
      setPreviewItems([]);
      setTranscript("");
      setOpen(false);
      qc.invalidateQueries({ queryKey: ["service-desk"] });
      qc.invalidateQueries({ queryKey: ["complaints"] });
      qc.invalidateQueries({ queryKey: ["hk-tasks"] });
      qc.invalidateQueries({ queryKey: ["hk-restock-requests"] });
      onSubmitted?.();
    } catch (e: any) {
      toast.error(e?.message ?? "Could not submit tickets");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        className="gap-1.5 border-gold/40 hover:border-gold"
      >
        <Mic className="h-3.5 w-3.5 text-gold" />
        Voice-to-Ticket
      </Button>

      <Dialog open={open} onOpenChange={(next) => !submitting && setOpen(next)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Staff Voice-to-Ticket</DialogTitle>
            <DialogDescription>
              Speak or type a request (e.g. &ldquo;Room 304 needs two water bottles and the AC is not cooling&rdquo;).
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-1">
            <div className="flex items-center gap-1.5">
              {CONCIERGE_LANGS.map((l) => (
                <button
                  key={l.value}
                  type="button"
                  onClick={() => setLang(l.value)}
                  className={`px-2 py-1 rounded text-[11px] font-medium border ${
                    lang === l.value
                      ? "bg-gold text-charcoal border-gold"
                      : "border-border text-muted-foreground"
                  }`}
                >
                  {l.label}
                </button>
              ))}
            </div>

            <div className="flex gap-2">
              <Input
                value={transcript}
                onChange={(e) => setTranscript(e.target.value)}
                placeholder="Room 304 needs 2 water bottles and AC is not cooling"
                className="text-xs flex-1"
              />
              {voice.supported && (
                <Button
                  type="button"
                  size="icon"
                  variant={voice.listening ? "destructive" : "outline"}
                  onClick={() => {
                    if (voice.listening) {
                      voice.stopListening();
                    } else {
                      voice.startListening((spoken) => {
                        setTranscript(spoken);
                        void handleParse(spoken);
                      });
                    }
                  }}
                >
                  {voice.listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={parsing || !transcript.trim()}
                onClick={() => void handleParse(transcript)}
              >
                {parsing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Preview"}
              </Button>
            </div>

            {voice.listening && (
              <div className="text-[11px] text-gold">Listening… {voice.interim}</div>
            )}
            {voice.micError && (
              <div className="text-[11px] text-amber-500">{voice.micError}</div>
            )}
            {warnings.length > 0 && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-300 space-y-0.5">
                {warnings.map((w, i) => (
                  <div key={i}>{w}</div>
                ))}
              </div>
            )}

            {previewItems.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
                  Review Tickets Before Saving ({previewItems.length})
                </div>
                {previewItems.map((p, idx) => (
                  <div
                    key={`${p.roomId}-${p.itemKey}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-md border border-border bg-secondary/30 px-3 py-2 text-xs"
                  >
                    <div>
                      <div className="font-medium text-foreground">
                        Room {p.roomNumber} · {p.quantity > 1 ? `${p.quantity} × ` : ""}{p.label}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {p.department} · {p.slaMinutes}m SLA
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPreviewItems((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1 text-muted-foreground hover:text-destructive"
                      aria-label="Remove preview item"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              disabled={previewItems.length === 0 || submitting}
              onClick={() => void handleConfirm()}
              className="gold-gradient text-charcoal"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />
              )}
              Confirm &amp; Create ({previewItems.length})
            </Button>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
