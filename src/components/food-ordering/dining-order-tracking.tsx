import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  MessageCircle,
  RefreshCw,
  Send,
  Star,
  UtensilsCrossed,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { resolveFeedbackRouting } from "@/components/portal/guest-stay-feedback";
import { resolveDiningTimelineStep } from "@/lib/food-ordering-core";
import {
  getPublicReviewContextFn,
  submitPublicReviewFeedbackFn,
} from "@/lib/review-assistant.functions";
import { DEFAULT_PROPERTY_ID } from "@/lib/property-domain";

const DINING_ISSUE_CHIPS = [
  "Food Quality",
  "Delayed Delivery",
  "Wrong / Missing Item",
  "Cold Food",
] as const;

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

export interface PlacedFoodOrder {
  id: string;
  order_reference: string;
  created_at: string;
  status?: string;
  kot_statuses?: string[];
  items?: Array<{ item_name: string; quantity: number; notes?: string | null }>;
  total: number;
  subtotal: number;
  taxes: number;
  room_number: string | null;
  folio_charge_id: string | null;
  guestWhatsappUrl: string | null;
  cancelled: boolean;
}

const TIMELINE_STEPS = [
  { key: "placed", label: "Order Placed" },
  { key: "accepted", label: "Kitchen Accepted" },
  { key: "preparing", label: "Preparing" },
  { key: "delivered", label: "Delivered" },
] as const;

export function DiningOrderTracking({
  order,
  propertyId = DEFAULT_PROPERTY_ID,
  googleReviewUrl,
  cancelSecsLeft,
  cancelling,
  confirmCancelOpen,
  onPromptCancel,
  onDismissCancel,
  onConfirmCancel,
  onOrderMore,
  onRefreshStatus,
  refreshing = false,
}: {
  order: PlacedFoodOrder;
  propertyId?: string;
  googleReviewUrl?: string | null;
  cancelSecsLeft: number;
  cancelling: boolean;
  confirmCancelOpen: boolean;
  onPromptCancel: () => void;
  onDismissCancel: () => void;
  onConfirmCancel: () => void;
  onOrderMore: () => void;
  onRefreshStatus?: () => void;
  refreshing?: boolean;
}) {
  const [diningRating, setDiningRating] = useState<number>(0);
  const [selectedIssues, setSelectedIssues] = useState<string[]>([]);
  const [feedbackText, setFeedbackText] = useState("");
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const [submittedPrivate, setSubmittedPrivate] = useState(false);
  const submitDiningFeedback = useServerFn(submitPublicReviewFeedbackFn);
  const loadReviewContext = useServerFn(getPublicReviewContextFn);
  const reviewCtxQ = useQuery({
    queryKey: ["public-review-context", propertyId],
    queryFn: () => loadReviewContext({ data: { property: propertyId } }),
    enabled: googleReviewUrl === undefined,
    staleTime: 300_000,
  });
  const effectiveGoogleUrl =
    googleReviewUrl !== undefined ? googleReviewUrl : reviewCtxQ.data?.googleReviewUrl;

  const reviewRouting =
    diningRating > 0
      ? resolveFeedbackRouting(diningRating, {
          propertyId,
          configuredReviewUrl: effectiveGoogleUrl,
        })
      : null;
  const directGoogleUrl =
    resolveFeedbackRouting(5, {
      propertyId,
      configuredReviewUrl: effectiveGoogleUrl,
    }).googleReviewUrl ?? null;

  const toggleIssue = (issue: string) => {
    setSelectedIssues((prev) =>
      prev.includes(issue) ? prev.filter((item) => item !== issue) : [...prev, issue],
    );
  };

  const handleDiningFeedbackSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingFeedback) return;
    const summaryParts = [
      selectedIssues.length > 0 ? `Issues: ${selectedIssues.join(", ")}` : null,
      feedbackText.trim() || null,
    ].filter(Boolean);
    const combined = summaryParts.join(" — ");
    if (combined.length < 2) {
      toast.error("Please select an issue or share a brief comment.");
      return;
    }
    setSubmittingFeedback(true);
    try {
      const res = await submitDiningFeedback({
        data: {
          propertyId,
          rating: diningRating,
          feedbackText: combined,
          roomNumber: order.room_number,
          orderReference: order.order_reference,
          highlights: selectedIssues,
          source: "dining",
        },
      });
      if (res?.rateLimited) {
        toast.info("We already received your recent feedback — please call Reception if urgent.");
        return;
      }
      setSubmittedPrivate(true);
      setFeedbackText("");
      toast.success("Sent directly to Front Desk — our team is on it right away.");
    } catch (err: any) {
      toast.error(err?.message || "Could not send feedback. Please call Reception.");
    } finally {
      setSubmittingFeedback(false);
    }
  };
  const activeStep = resolveDiningTimelineStep(order.status, order.kot_statuses);

  return (
    <div className="mx-auto max-w-xl px-4 py-8 space-y-5">
      <div className="rounded-2xl border border-[#EAE6DF] bg-white p-6 shadow-sm space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span
              className={`grid h-11 w-11 shrink-0 place-items-center rounded-full ${
                order.cancelled ? "bg-rose-100 text-rose-700" : "bg-[#15803D]/15 text-[#15803D]"
              }`}
            >
              {order.cancelled ? <XCircle className="h-6 w-6" /> : <CheckCircle2 className="h-6 w-6" />}
            </span>
            <div>
              <p className="font-mono text-xs font-bold text-[#7B5802]">#{order.order_reference}</p>
              <h2 className="font-serif text-2xl font-semibold text-[#1E1B19]">
                {order.cancelled ? "Order Cancelled" : "Order Sent to Kitchen"}
              </h2>
            </div>
          </div>

          {order.room_number && (
            <span className="rounded-full border border-[#D0A54E]/50 bg-[#FBF9F6] px-3 py-1 text-xs font-semibold text-[#1E1B19]">
              Room {order.room_number}
            </span>
          )}
        </div>

        {/* 4-Step Kitchen Progress Timeline */}
        {!order.cancelled && (
          <div className="rounded-xl border border-[#EAE6DF] bg-[#FBF9F6] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#7B5802]">
                Live Order Status
              </span>
              {onRefreshStatus && (
                <button
                  type="button"
                  onClick={onRefreshStatus}
                  disabled={refreshing}
                  className="inline-flex items-center gap-1 rounded-md border border-[#EAE6DF] bg-white px-2 py-1 text-[11px] font-medium text-[#1E1B19] hover:border-[#D0A54E] disabled:opacity-60"
                >
                  {refreshing ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                  Refresh Status
                </button>
              )}
            </div>
            <div className="grid grid-cols-4 gap-2 text-center">
              {TIMELINE_STEPS.map((step, idx) => {
                const active = idx <= activeStep;
                const current = idx === activeStep;
                return (
                  <div key={step.key} className="space-y-1.5">
                    <div
                      className={`mx-auto h-2.5 w-2.5 rounded-full ${
                        active
                          ? current
                            ? "bg-[#15803D] ring-4 ring-[#15803D]/20"
                            : "bg-[#15803D]"
                          : "bg-[#EAE6DF]"
                      }`}
                    />
                    <p
                      className={`text-[11px] leading-tight font-medium ${
                        active ? "text-[#1E1B19] font-semibold" : "text-[#1E1B19]/50"
                      }`}
                    >
                      {step.label}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {order.items && order.items.length > 0 && (
          <div className="rounded-xl border border-[#EAE6DF] bg-[#FBF9F6] p-4 space-y-1.5 text-xs">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#7B5802]">Items</div>
            {order.items.map((it, i) => (
              <div key={`${it.item_name}-${i}`} className="flex justify-between gap-2 text-[#1E1B19]">
                <span>
                  {it.item_name} x {it.quantity}
                  {it.notes ? <span className="text-[#1E1B19]/60"> ({it.notes})</span> : null}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Total Summary */}
        <div className="rounded-xl border border-[#EAE6DF] bg-[#FBF9F6] p-4 space-y-1.5 text-xs">
          <div className="flex justify-between text-[#1E1B19]/75">
            <span>Subtotal</span>
            <span className="tabular-nums">{inr(order.subtotal)}</span>
          </div>
          <div className="flex justify-between text-[#1E1B19]/75">
            <span>GST</span>
            <span className="tabular-nums">{inr(order.taxes)}</span>
          </div>
          <div className="flex justify-between border-t border-[#EAE6DF] pt-1.5 text-sm font-bold text-[#1E1B19]">
            <span>{order.cancelled ? "Cancelled Total" : "Order Total"}</span>
            <span className="tabular-nums">{inr(order.total)}</span>
          </div>
        </div>

        {/* 120-Second Grace Cancellation Countdown */}
        {!order.cancelled && cancelSecsLeft > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs text-amber-900">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Clock className="h-3.5 w-3.5" />
                Grace cancellation window: <strong className="tabular-nums">{cancelSecsLeft}s</strong> left
              </span>
              {!confirmCancelOpen && (
                <button
                  type="button"
                  onClick={onPromptCancel}
                  className="font-semibold text-rose-700 hover:underline"
                >
                  Cancel Order
                </button>
              )}
            </div>

            {confirmCancelOpen && (
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-amber-200">
                <span className="text-[11px] text-amber-900">Cancel & reverse room folio charge?</span>
                <div className="flex items-center gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={onDismissCancel} disabled={cancelling}>
                    Keep
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={onConfirmCancel}
                    disabled={cancelling}
                  >
                    {cancelling ? "Cancelling…" : "Confirm Cancel"}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Actions */}
        <div className="flex flex-col sm:flex-row gap-2.5">
          {order.guestWhatsappUrl && !order.cancelled && (
            <Button
              asChild
              variant="outline"
              className="flex-1 min-h-[46px] rounded-xl border-[#15803D] text-[#15803D] hover:bg-[#15803D] hover:text-white font-semibold"
            >
              <a href={order.guestWhatsappUrl} target="_blank" rel="noreferrer">
                <MessageCircle className="h-4 w-4 mr-1.5" /> Send Order on WhatsApp
              </a>
            </Button>
          )}

          <Button
            type="button"
            onClick={onOrderMore}
            className="flex-1 min-h-[46px] rounded-xl bg-[#1E1B19] hover:bg-[#312d2a] text-[#FBF9F6] font-semibold"
          >
            <UtensilsCrossed className="h-4 w-4 mr-1.5 text-[#D0A54E]" /> Order More Food
          </Button>
        </div>

        {/* 1-Tap Dining / Stay Review Booster */}
        {!order.cancelled && (
          <div className="rounded-xl border border-[#EAE6DF] bg-[#FBF9F6] p-4 space-y-3">
            <div className="text-center space-y-2">
              <p className="text-xs sm:text-sm font-medium text-[#1E1B19]">
                {diningRating === 0
                  ? "How was your ordering experience?"
                  : reviewRouting?.mode === "google_review"
                    ? "Thank you! Tap below to share a quick Google Review."
                    : reviewRouting?.mode === "internal_appreciation"
                      ? "Thank you for the great rating! Our kitchen & front desk appreciate it."
                      : `We're sorry it wasn't 5★ — what can we fix for Order #${order.order_reference}?`}
              </p>
              <div className="flex items-center justify-center gap-1.5">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    onClick={() => {
                      setDiningRating(star);
                      if (star >= 4) setSubmittedPrivate(false);
                    }}
                    aria-label={`Rate ${star} star${star === 1 ? "" : "s"}`}
                    className="p-1.5 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-md hover:bg-[#EAE6DF]/60 transition"
                  >
                    <Star
                      className={`h-6 w-6 ${
                        diningRating >= star ? "fill-[#D0A54E] text-[#D0A54E]" : "text-[#1E1B19]/30"
                      }`}
                    />
                  </button>
                ))}
              </div>
              {reviewRouting?.mode === "google_review" && reviewRouting.googleReviewUrl && (
                <a
                  href={reviewRouting.googleReviewUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1E1B19] px-4 py-2.5 text-xs font-semibold text-[#FBF9F6] hover:bg-[#312d2a] transition"
                >
                  <ExternalLink className="h-3.5 w-3.5 text-[#D0A54E]" /> Leave a Google Review
                </a>
              )}
            </div>

            {reviewRouting?.mode === "private_recovery" && (
              <div className="pt-2 border-t border-[#EAE6DF] space-y-3 text-left">
                {submittedPrivate ? (
                  <div className="flex items-start gap-2 rounded-lg border border-emerald-500/40 bg-emerald-50 px-3 py-2.5 text-xs text-emerald-900">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700 mt-0.5" />
                    <span>
                      Sent straight to Front Desk — our team is on Order #{order.order_reference} right away.
                    </span>
                  </div>
                ) : (
                  <form onSubmit={handleDiningFeedbackSubmit} className="space-y-2.5">
                    <div className="flex flex-wrap gap-1.5">
                      {DINING_ISSUE_CHIPS.map((issue) => {
                        const active = selectedIssues.includes(issue);
                        return (
                          <button
                            key={issue}
                            type="button"
                            onClick={() => toggleIssue(issue)}
                            className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                              active
                                ? "border-[#D0A54E] bg-[#1E1B19] text-[#FBF9F6]"
                                : "border-[#EAE6DF] bg-white text-[#1E1B19] hover:border-[#D0A54E]"
                            }`}
                          >
                            {issue}
                          </button>
                        );
                      })}
                    </div>
                    <Textarea
                      rows={3}
                      value={feedbackText}
                      onChange={(e) => setFeedbackText(e.target.value)}
                      placeholder="Tell us what went wrong so Front Desk & Kitchen can fix it immediately..."
                      className="text-base sm:text-xs bg-white border-[#EAE6DF]"
                    />
                    <Button
                      type="submit"
                      disabled={
                        submittingFeedback ||
                        (selectedIssues.length === 0 && feedbackText.trim().length < 2)
                      }
                      className="w-full min-h-[44px] bg-[#1E1B19] hover:bg-[#312d2a] text-[#FBF9F6] text-xs font-semibold"
                    >
                      {submittingFeedback ? (
                        <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
                      ) : (
                        <Send className="h-4 w-4 mr-1.5 text-[#D0A54E]" />
                      )}
                      Send Privately to Front Desk
                    </Button>
                  </form>
                )}

                {directGoogleUrl && (
                  <div className="flex items-center justify-between text-[11px] text-[#1E1B19]/65 pt-1">
                    <span>Prefer to share publicly?</span>
                    <a
                      href={directGoogleUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-[#1E1B19]"
                    >
                      Or post directly on Google <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
