import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { MessageCircle, ArrowLeft, Check, X, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Topbar } from "@/components/topbar";
import { PermissionGate } from "@/components/permission-gate";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useActivePropertyId, useProperty } from "@/context/property-context";
import { listBookings } from "@/lib/bookings-api";
import { listCustomers } from "@/lib/customers-api";
import { listLeads } from "@/lib/leads.functions";
import { computeGuestSegmentProfiles } from "@/lib/guest-segments";
import {
  buildLifecycleFollowupQueue,
  LIFECYCLE_STAGES,
  type LifecycleQueueItem,
  type LifecycleStageId,
} from "@/lib/lifecycle-followups";
import {
  listPropertyPostStayFollowupsFn,
  updatePostStayFollowupFn,
} from "@/lib/post-stay-followups.functions";
import {
  listLifecycleFollowupEventsFn,
  recordLifecycleFollowupEventFn,
} from "@/lib/lifecycle-followups.functions";
import { getDirectPromoCodes } from "@/lib/app-settings-api";
import { pickFeaturedPromoCode } from "@/lib/promo-codes";
import { phoneToWaDigits } from "@/lib/phone";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/follow-up-queue")({
  component: () => (
    <PermissionGate permission="customers.view" redirectTo="/house-view">
      <FollowUpQueuePage />
    </PermissionGate>
  ),
});

function FollowUpQueuePage() {
  const qc = useQueryClient();
  const activePropertyId = useActivePropertyId();
  const { activeProperty, isAllPropertiesMode } = useProperty();
  const fetchLeads = useServerFn(listLeads);
  const fetchPostStay = useServerFn(listPropertyPostStayFollowupsFn);
  const updatePostStay = useServerFn(updatePostStayFollowupFn);
  const fetchLifecycleEvents = useServerFn(listLifecycleFollowupEventsFn);
  const recordLifecycleEvent = useServerFn(recordLifecycleFollowupEventFn);

  const [stageFilter, setStageFilter] = useState<LifecycleStageId | "all">("all");
  const [editedMessages, setEditedMessages] = useState<Record<string, string>>({});
  const [dismissedIds, setDismissedIds] = useState<Record<string, boolean>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const leadsQ = useQuery({
    queryKey: ["followup-leads", activePropertyId],
    queryFn: () => fetchLeads({ data: { property_id: activePropertyId } }),
    enabled: !isAllPropertiesMode,
  });
  const bookingsQ = useQuery({
    queryKey: ["followup-bookings", activePropertyId],
    queryFn: () => listBookings(activePropertyId),
    enabled: !isAllPropertiesMode,
  });
  const customersQ = useQuery({
    queryKey: ["customers"],
    queryFn: listCustomers,
    enabled: !isAllPropertiesMode,
  });
  const postStayQ = useQuery({
    queryKey: ["followup-post-stay", activePropertyId],
    queryFn: () => fetchPostStay({ data: { propertyId: activePropertyId } }),
    enabled: !isAllPropertiesMode,
  });
  const lifecycleEventsQ = useQuery({
    queryKey: ["followup-lifecycle-events", activePropertyId],
    queryFn: () => fetchLifecycleEvents({ data: { propertyId: activePropertyId } }),
    enabled: !isAllPropertiesMode,
  });
  const promoQ = useQuery({
    queryKey: ["app-settings", "direct_promo_codes", activePropertyId],
    queryFn: () => getDirectPromoCodes(activePropertyId),
    enabled: !isAllPropertiesMode,
  });

  const queueItems = useMemo(() => {
    if (isAllPropertiesMode) return [];
    const segmentSummary = computeGuestSegmentProfiles({
      customers: customersQ.data ?? [],
      bookings: (bookingsQ.data ?? []) as any[],
      propertyId: activePropertyId,
    });
    const lapsedProfiles = segmentSummary.profiles.filter((p) => p.segments.has("lapsed_90d"));
    return buildLifecycleFollowupQueue({
      propertyId: activePropertyId,
      leads: (leadsQ.data ?? []) as any[],
      bookings: (bookingsQ.data ?? []) as any[],
      postStayFollowups: postStayQ.data ?? [],
      persistedEvents: lifecycleEventsQ.data ?? [],
      customers: customersQ.data ?? [],
      lapsedProfiles,
      featuredPromoCode: pickFeaturedPromoCode(promoQ.data?.rules ?? []),
    }).filter((item) => !dismissedIds[item.id]);
  }, [
    isAllPropertiesMode,
    customersQ.data,
    bookingsQ.data,
    leadsQ.data,
    postStayQ.data,
    lifecycleEventsQ.data,
    promoQ.data,
    activePropertyId,
    dismissedIds,
  ]);

  const countsByStage = useMemo(() => {
    const counts: Record<LifecycleStageId, number> = {
      abandoned_enquiry: 0,
      pre_arrival: 0,
      post_stay_review: 0,
      win_back_90d: 0,
    };
    for (const item of queueItems) counts[item.stage] += 1;
    return counts;
  }, [queueItems]);

  const visibleItems = useMemo(
    () => (stageFilter === "all" ? queueItems : queueItems.filter((i) => i.stage === stageFilter)),
    [queueItems, stageFilter],
  );

  const handleSendWhatsApp = async (item: LifecycleQueueItem) => {
    const text = (editedMessages[item.id] ?? item.messageText).trim();
    const digits = phoneToWaDigits(item.phone);
    if (!digits) {
      toast.error("Invalid guest phone number");
      return;
    }
    const url = `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
    window.open(url, "_blank", "noopener,noreferrer");

    if (item.postStayFollowupId) {
      setBusyId(item.id);
      try {
        await updatePostStay({
          data: {
            id: item.postStayFollowupId,
            message_text: text,
            status: "Sent",
          },
        });
        await qc.invalidateQueries({ queryKey: ["followup-post-stay", activePropertyId] });
        toast.success("Marked post-stay follow-up as Sent");
      } catch (e: any) {
        toast.error(e?.message ?? "Opened WhatsApp, but failed to update draft status");
      } finally {
        setBusyId(null);
      }
    } else {
      setDismissedIds((prev) => ({ ...prev, [item.id]: true }));
      if (item.stage !== "post_stay_review") {
        try {
          await recordLifecycleEvent({
            data: {
              propertyId: item.propertyId,
              stage: item.stage,
              entityKey: item.entityKey,
              status: "sent",
            },
          });
          void qc.invalidateQueries({ queryKey: ["followup-lifecycle-events", activePropertyId] });
        } catch {
          // Graceful fallback when migration is pending
        }
      }
      toast.success("Opened WhatsApp draft for staff send");
    }
  };

  const handleDismiss = async (item: LifecycleQueueItem) => {
    if (item.postStayFollowupId) {
      setBusyId(item.id);
      try {
        await updatePostStay({
          data: { id: item.postStayFollowupId, status: "Dismissed" },
        });
        await qc.invalidateQueries({ queryKey: ["followup-post-stay", activePropertyId] });
        toast.success("Follow-up dismissed");
      } catch (e: any) {
        toast.error(e?.message ?? "Failed to dismiss draft");
      } finally {
        setBusyId(null);
      }
      return;
    }
    setDismissedIds((prev) => ({ ...prev, [item.id]: true }));
    if (item.stage !== "post_stay_review") {
      try {
        await recordLifecycleEvent({
          data: {
            propertyId: item.propertyId,
            stage: item.stage,
            entityKey: item.entityKey,
            status: "dismissed",
          },
        });
        void qc.invalidateQueries({ queryKey: ["followup-lifecycle-events", activePropertyId] });
      } catch {
        // Graceful fallback when migration is pending
      }
    }
  };

  const isLoading =
    leadsQ.isLoading ||
    bookingsQ.isLoading ||
    customersQ.isLoading ||
    postStayQ.isLoading ||
    lifecycleEventsQ.isLoading;

  return (
    <>
      <Topbar
        title="Lifecycle Follow-Up Queue"
        subtitle={`Staff-approved 1-click WhatsApp drafts · ${activeProperty?.name ?? "Select a property"}`}
      />
      <div className="px-4 md:px-8 py-6 space-y-5 max-w-[1200px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            to="/customers"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-gold"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Customers & Segments
          </Link>
          <span className="text-[11px] text-muted-foreground">
            Zero automated sends — staff approves and sends via 1-click WhatsApp.
          </span>
        </div>

        {isAllPropertiesMode ? (
          <div className="luxe-card rounded-xl p-8 text-center space-y-2">
            <Sparkles className="h-6 w-6 text-gold mx-auto" />
            <h3 className="font-display text-base">Select a specific property</h3>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              Switch from All Properties to Hotel Excella or The Sunrise Inn in the top property switcher so follow-up messages and review links stay strictly property-isolated.
            </p>
          </div>
        ) : (
          <>
            <div className="flex gap-1.5 overflow-x-auto -mx-1 px-1">
              <button
                type="button"
                onClick={() => setStageFilter("all")}
                className={cn(
                  "px-3 py-1.5 rounded-full text-xs whitespace-nowrap border transition",
                  stageFilter === "all"
                    ? "bg-gold-soft border-gold/40 text-gold"
                    : "border-border bg-card hover:border-gold/40",
                )}
              >
                All <span className="ml-1 text-muted-foreground tabular-nums">{queueItems.length}</span>
              </button>
              {LIFECYCLE_STAGES.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  title={st.description}
                  onClick={() => setStageFilter(st.id)}
                  className={cn(
                    "px-3 py-1.5 rounded-full text-xs whitespace-nowrap border transition",
                    stageFilter === st.id
                      ? "bg-gold-soft border-gold/40 text-gold"
                      : "border-border bg-card hover:border-gold/40",
                  )}
                >
                  {st.label} <span className="ml-1 text-muted-foreground tabular-nums">{countsByStage[st.id]}</span>
                </button>
              ))}
            </div>

            {isLoading && (
              <div className="luxe-card rounded-xl p-10 text-center text-sm text-muted-foreground">
                Loading lifecycle follow-ups…
              </div>
            )}

            {!isLoading && visibleItems.length === 0 && (
              <div className="luxe-card rounded-xl p-10 text-center text-sm text-muted-foreground">
                No pending follow-ups in this stage for {activeProperty?.name}.
              </div>
            )}

            <div className="space-y-3">
              {visibleItems.map((item) => {
                const stageMeta = LIFECYCLE_STAGES.find((s) => s.id === item.stage);
                const value = editedMessages[item.id] ?? item.messageText;
                return (
                  <div key={item.id} className="luxe-card rounded-xl p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium">{item.guestName}</span>
                          <span className="inline-flex items-center rounded-full border border-gold/40 bg-gold-soft px-2 py-0.5 text-[10px] text-gold">
                            {stageMeta?.label}
                          </span>
                          <span className="text-[11px] font-mono text-muted-foreground">{item.phone}</span>
                        </div>
                        <div className="text-xs text-muted-foreground mt-0.5">
                          {item.referenceLabel} · {item.contextSummary}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busyId === item.id}
                          onClick={() => void handleDismiss(item)}
                        >
                          <X className="h-3.5 w-3.5 mr-1" /> Dismiss
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyId === item.id}
                          onClick={() => void handleSendWhatsApp(item)}
                          className="gold-gradient text-charcoal"
                        >
                          <MessageCircle className="h-3.5 w-3.5 mr-1" />
                          {item.postStayFollowupId ? "Approve & Send WhatsApp" : "Send on WhatsApp"}
                          <Check className="h-3 w-3 ml-1 opacity-75" />
                        </Button>
                      </div>
                    </div>
                    <Textarea
                      rows={4}
                      value={value}
                      onChange={(e) => setEditedMessages((prev) => ({ ...prev, [item.id]: e.target.value }))}
                      className="text-xs bg-background/70"
                    />
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </>
  );
}
