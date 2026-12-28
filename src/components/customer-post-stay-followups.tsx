import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CheckCircle2, Copy, Loader2, MessageCircle, Send, XCircle } from "lucide-react";
import { toast } from "sonner";
import {
  listCustomerPostStayFollowupsFn,
  updatePostStayFollowupFn,
} from "@/lib/post-stay-followups.functions";
import type { PostStayFollowupRow, PostStayFollowupStatus } from "@/lib/post-stay-followups-core";
import { getPropertyDisplayName } from "@/lib/property-domain";
import { phoneToWaDigits } from "@/lib/phone";
import { cn } from "@/lib/utils";

const STATUS_BADGE: Record<PostStayFollowupStatus, string> = {
  "Pending Approval": "border-amber-500/40 bg-amber-500/15 text-amber-300",
  Approved: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  Dismissed: "border-border bg-muted/40 text-muted-foreground",
  Sent: "border-sky-500/40 bg-sky-500/15 text-sky-300",
};

export function CustomerPostStayFollowups({
  customerId,
  phone,
  activePropertyId,
}: {
  customerId: string;
  phone?: string | null;
  activePropertyId: string;
}) {
  const qc = useQueryClient();
  const listFn = useServerFn(listCustomerPostStayFollowupsFn);
  const updateFn = useServerFn(updatePostStayFollowupFn);
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});

  const queryKey = ["customer-post-stay-followups", customerId, activePropertyId];
  const { data: followups = [], isLoading } = useQuery({
    queryKey,
    queryFn: () => listFn({ data: { customerId, propertyId: activePropertyId } }),
    enabled: Boolean(customerId),
  });

  const updateM = useMutation({
    mutationFn: (payload: { id: string; message_text?: string; status?: PostStayFollowupStatus }) =>
      updateFn({ data: payload }),
    onSuccess: (updated) => {
      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[updated.id];
        return next;
      });
      qc.invalidateQueries({ queryKey });
      toast.success(`Follow-up updated (${updated.status})`);
    },
    onError: (err: any) => toast.error(err?.message ?? "Failed to update follow-up"),
  });

  const waDigits = phoneToWaDigits(phone ?? "");

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Follow-up message copied");
    } catch {
      toast.error("Could not copy message");
    }
  };

  const handleOpenWhatsApp = (row: PostStayFollowupRow, text: string) => {
    if (!waDigits) {
      toast.error("No valid guest mobile number on this customer profile.");
      return;
    }
    const url = `https://wa.me/${waDigits}?text=${encodeURIComponent(text)}`;
    window.open(url, "_blank", "noopener,noreferrer");
  };

  if (isLoading) {
    return (
      <div className="luxe-card rounded-xl p-5 flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin text-gold" /> Loading post-stay follow-up drafts…
      </div>
    );
  }

  if (followups.length === 0) return null;

  return (
    <div className="luxe-card rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-lg">Post-Stay Follow-Up Drafts</h3>
          <p className="text-[11px] text-muted-foreground">
            Auto-drafted on checkout. Staff must review and send manually — messages are never auto-sent.
          </p>
        </div>
      </div>

      <div className="space-y-3">
        {followups.map((row) => {
          const text = draftEdits[row.id] ?? row.message_text;
          const isDirty = text.trim() !== row.message_text.trim();
          const isSent = row.status === "Sent";

          return (
            <div key={row.id} className="rounded-lg border border-border/80 bg-card/40 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {row.booking_id ? (
                    <Link
                      to="/bookings/$id"
                      params={{ id: row.booking_id }}
                      className="font-mono font-semibold text-gold hover:underline"
                    >
                      {row.booking_reference}
                    </Link>
                  ) : (
                    <span className="font-mono font-semibold text-muted-foreground">
                      {row.booking_reference} (Archived stay)
                    </span>
                  )}
                  <span className="text-[11px] text-muted-foreground">
                    · {getPropertyDisplayName(row.property_id)}
                  </span>
                </div>
                <span
                  className={cn(
                    "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                    STATUS_BADGE[row.status],
                  )}
                >
                  {row.status}
                </span>
              </div>

              <textarea
                rows={4}
                value={text}
                disabled={isSent || updateM.isPending}
                onChange={(e) => setDraftEdits((prev) => ({ ...prev, [row.id]: e.target.value }))}
                className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-xs resize-y disabled:opacity-60"
              />

              <div className="flex flex-wrap items-center gap-2">
                {isDirty && !isSent && (
                  <button
                    type="button"
                    disabled={updateM.isPending || !text.trim()}
                    onClick={() => updateM.mutate({ id: row.id, message_text: text.trim() })}
                    className="inline-flex items-center gap-1 rounded-md border border-gold/40 bg-gold-soft px-2.5 py-1 text-[11px] font-medium text-gold hover:opacity-90 disabled:opacity-50"
                  >
                    Save Draft
                  </button>
                )}

                {row.status !== "Approved" && row.status !== "Sent" && (
                  <button
                    type="button"
                    disabled={updateM.isPending}
                    onClick={() =>
                      updateM.mutate({
                        id: row.id,
                        status: "Approved",
                        ...(isDirty && text.trim() ? { message_text: text.trim() } : {}),
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                  </button>
                )}

                {row.status !== "Dismissed" && row.status !== "Sent" && (
                  <button
                    type="button"
                    disabled={updateM.isPending}
                    onClick={() => updateM.mutate({ id: row.id, status: "Dismissed" })}
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
                  >
                    <XCircle className="h-3.5 w-3.5" /> Dismiss
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => handleCopy(text)}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-[11px] font-medium hover:border-gold/40"
                >
                  <Copy className="h-3.5 w-3.5" /> Copy
                </button>

                {waDigits && row.status !== "Dismissed" && (
                  <button
                    type="button"
                    onClick={() => handleOpenWhatsApp(row, text)}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25"
                  >
                    <MessageCircle className="h-3.5 w-3.5" /> Open WhatsApp
                  </button>
                )}

                {row.status !== "Sent" && row.status !== "Dismissed" && (
                  <button
                    type="button"
                    disabled={updateM.isPending}
                    onClick={() =>
                      updateM.mutate({
                        id: row.id,
                        status: "Sent",
                        ...(isDirty && text.trim() ? { message_text: text.trim() } : {}),
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" /> Mark Sent
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
