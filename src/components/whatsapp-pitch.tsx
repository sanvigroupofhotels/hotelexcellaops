import { useEffect, useState } from "react";
import { Copy, Send } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useCurrentStaff } from "@/hooks/use-current-staff";
import { useProperty } from "@/context/property-context";
import { buildPitch, waLink } from "@/lib/whatsapp-pitch";
import { WHATSAPP_PITCH_EVENT_NAME, WhatsAppPitchButton, openWhatsAppPitch } from "@/components/whatsapp-pitch-button";

export { openWhatsAppPitch, WhatsAppPitchButton };

/** Mounted once (in the signed-in layout). Opens from anywhere via openWhatsAppPitch(). */
export function WhatsAppPitchDialog() {
  const staff = useCurrentStaff();
  const { activePropertyId, activeProperty } = useProperty();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [phone, setPhone] = useState("");

  useEffect(() => {
    const h = () => setOpen(true);
    window.addEventListener(WHATSAPP_PITCH_EVENT_NAME, h);
    return () => window.removeEventListener(WHATSAPP_PITCH_EVENT_NAME, h);
  }, []);
  useEffect(() => {
    if (open) {
      setText(buildPitch(staff.email, { propertyId: activePropertyId, propertyName: activeProperty?.name, phone: activeProperty?.phone }));
    }
  }, [open, staff.email, activePropertyId, activeProperty?.name, activeProperty?.phone]);

  const digits = phone.replace(/\D/g, "");
  const validPhone = digits.length >= 10;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-lg w-[calc(100vw-1.5rem)] max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display">Share Welcome Pitch</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <Input
            inputMode="tel"
            placeholder="Guest mobile (10 digits)"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={12} className="text-xs" />
          <div className="flex gap-2">
            <Button
              className="flex-1"
              disabled={!validPhone}
              onClick={() => window.open(waLink(phone, text), "_blank")}
            >
              <Send className="h-4 w-4 mr-1" /> Open WhatsApp
            </Button>
            <Button
              variant="outline"
              onClick={async () => {
                await navigator.clipboard.writeText(text);
                toast.success("Copied");
              }}
            >
              <Copy className="h-4 w-4 mr-1" /> Copy
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
