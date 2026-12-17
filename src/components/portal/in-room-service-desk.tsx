import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { CheckCircle2, Clock, Loader2, Sparkles, Wifi, Tv, Thermometer, Droplets, Info, Wrench } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  GUEST_SERVICE_CATALOG,
  type RoomGuideNotes,
} from "@/lib/guest-service-desk";
import { submitRoomServiceRequest } from "@/lib/portal.functions";

interface Props {
  propertyId: string;
  roomNumber: string;
  roomType?: string;
  guideNotes?: RoomGuideNotes | null;
  token?: string;
}

export function InRoomServiceDesk({
  propertyId,
  roomNumber,
  roomType,
  guideNotes,
  token,
}: Props) {
  const submitFn = useServerFn(submitRoomServiceRequest);
  const [note, setNote] = useState("");
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);
  const [lastSubmitted, setLastSubmitted] = useState<{
    label: string;
    department: string;
    slaMinutes: number;
  } | null>(null);

  const handleRequest = async (key: string) => {
    setSubmittingKey(key);
    try {
      const res = (await submitFn({
        data: {
          propertyId,
          roomNumber,
          itemKey: key,
          notes: note.trim() || undefined,
          token,
        },
      })) as { ok: boolean; label: string; department: string; slaMinutes: number };
      setLastSubmitted({
        label: res.label,
        department: res.department,
        slaMinutes: res.slaMinutes,
      });
      setNote("");
      toast.success(`${res.label} sent to ${res.department} (ETA ~${res.slaMinutes} min)`);
    } catch (e: any) {
      toast.error(e?.message ?? "Could not submit service request");
    } finally {
      setSubmittingKey(null);
    }
  };

  const hasGuide = Boolean(
    guideNotes &&
      (guideNotes.wifi_ssid ||
        guideNotes.wifi_password ||
        guideNotes.tv_instructions ||
        guideNotes.ac_notes ||
        guideNotes.hot_water ||
        guideNotes.checkout_note ||
        guideNotes.custom_notes),
  );

  const hkItems = GUEST_SERVICE_CATALOG.filter((i) => i.department === "Housekeeping");
  const maintItems = GUEST_SERVICE_CATALOG.filter((i) => i.department === "Maintenance");

  return (
    <div className="space-y-4">
      {hasGuide && guideNotes && (
        <Card className="p-5 space-y-3 border-gold/30">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-base flex items-center gap-2">
              <Info className="h-4 w-4 text-gold" /> Room {roomNumber} Guide
            </h3>
            {roomType && (
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">
                {roomType}
              </span>
            )}
          </div>
          <div className="grid sm:grid-cols-2 gap-2.5 text-xs">
            {(guideNotes.wifi_ssid || guideNotes.wifi_password) && (
              <div className="rounded-md border border-border bg-secondary/30 p-2.5 space-y-0.5">
                <div className="font-medium flex items-center gap-1.5 text-foreground">
                  <Wifi className="h-3.5 w-3.5 text-gold" /> Wi-Fi
                </div>
                {guideNotes.wifi_ssid && <div>Network: <span className="font-mono">{guideNotes.wifi_ssid}</span></div>}
                {guideNotes.wifi_password && <div>Password: <span className="font-mono">{guideNotes.wifi_password}</span></div>}
              </div>
            )}
            {guideNotes.tv_instructions && (
              <div className="rounded-md border border-border bg-secondary/30 p-2.5 space-y-0.5">
                <div className="font-medium flex items-center gap-1.5 text-foreground">
                  <Tv className="h-3.5 w-3.5 text-gold" /> TV &amp; Remote
                </div>
                <div className="text-muted-foreground">{guideNotes.tv_instructions}</div>
              </div>
            )}
            {guideNotes.ac_notes && (
              <div className="rounded-md border border-border bg-secondary/30 p-2.5 space-y-0.5">
                <div className="font-medium flex items-center gap-1.5 text-foreground">
                  <Thermometer className="h-3.5 w-3.5 text-gold" /> AC / Climate
                </div>
                <div className="text-muted-foreground">{guideNotes.ac_notes}</div>
              </div>
            )}
            {guideNotes.hot_water && (
              <div className="rounded-md border border-border bg-secondary/30 p-2.5 space-y-0.5">
                <div className="font-medium flex items-center gap-1.5 text-foreground">
                  <Droplets className="h-3.5 w-3.5 text-gold" /> Hot Water
                </div>
                <div className="text-muted-foreground">{guideNotes.hot_water}</div>
              </div>
            )}
          </div>
          {(guideNotes.checkout_note || guideNotes.custom_notes) && (
            <div className="text-xs text-muted-foreground border-t border-border/50 pt-2 space-y-1">
              {guideNotes.checkout_note && <div>Check-out: {guideNotes.checkout_note}</div>}
              {guideNotes.custom_notes && <div>{guideNotes.custom_notes}</div>}
            </div>
          )}
        </Card>
      )}

      <Card className="p-5 space-y-4">
        <div>
          <h3 className="font-display text-base flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-gold" /> Quick Room Service · Room {roomNumber}
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Tap any item below to send an instant request straight to our team.
          </p>
        </div>

        <Input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Optional note (e.g. please knock gently, 2 pillows)..."
          className="text-xs"
        />

        {lastSubmitted && (
          <div className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>
              <strong>{lastSubmitted.label}</strong> routed to{" "}
              <strong>{lastSubmitted.department}</strong> · Target response{" "}
              {lastSubmitted.slaMinutes} min.
            </span>
          </div>
        )}

        <div className="space-y-3">
          <div>
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-2">
              Housekeeping &amp; Amenities
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {hkItems.map((item) => {
                const busy = submittingKey === item.key;
                return (
                  <Button
                    key={item.key}
                    type="button"
                    variant="outline"
                    disabled={submittingKey !== null}
                    onClick={() => void handleRequest(item.key)}
                    className="h-auto py-2.5 px-3 flex items-center justify-between gap-2 text-left hover:border-gold/60"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-foreground">{item.label}</div>
                      <div className="text-[10.5px] text-muted-foreground truncate">{item.description}</div>
                    </div>
                    <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground">
                      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Clock className="h-3 w-3 text-gold" />}
                      {item.slaMinutes}m
                    </span>
                  </Button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5">
              <Wrench className="h-3 w-3" /> Maintenance &amp; Tech Support
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {maintItems.map((item) => {
                const busy = submittingKey === item.key;
                return (
                  <Button
                    key={item.key}
                    type="button"
                    variant="outline"
                    disabled={submittingKey !== null}
                    onClick={() => void handleRequest(item.key)}
                    className="h-auto py-2.5 px-3 flex items-center justify-between gap-2 text-left hover:border-gold/60"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-foreground">{item.label}</div>
                      <div className="text-[10.5px] text-muted-foreground truncate">{item.description}</div>
                    </div>
                    <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground">
                      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Clock className="h-3 w-3 text-gold" />}
                      {item.slaMinutes}m
                    </span>
                  </Button>
                );
              })}
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}
