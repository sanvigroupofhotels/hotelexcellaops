import { MessageCircle } from "lucide-react";

export const WHATSAPP_PITCH_EVENT_NAME = "heos:open-pitch";

export function openWhatsAppPitch() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(WHATSAPP_PITCH_EVENT_NAME));
}

export function WhatsAppPitchButton({ className = "" }: { className?: string }) {
  return (
    <button
      onClick={openWhatsAppPitch}
      aria-label="Share welcome pitch on WhatsApp"
      title="Share welcome pitch"
      className={`p-2 rounded-md text-muted-foreground hover:text-primary ${className}`}
    >
      <MessageCircle className="h-5 w-5" />
    </button>
  );
}
