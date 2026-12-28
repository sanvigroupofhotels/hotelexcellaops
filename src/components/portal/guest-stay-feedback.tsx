import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import {
  DEFAULT_PROPERTY_ID,
  getPropertyDisplayName,
  normalizePropertyId,
} from "@/lib/property-domain";
import { submitRoomServiceRequest } from "@/lib/portal.functions";
import {
  AssistedReviewWriter,
  StarRatingPicker,
  type PrivateFeedbackSubmission,
} from "@/components/portal/assisted-review-writer";
import {
  DEFAULT_EXCELLA_GOOGLE_REVIEW_URL,
  resolvePropertyGoogleReviewUrl,
} from "@/lib/review-assistant-core";

export const GOOGLE_REVIEW_URL = DEFAULT_EXCELLA_GOOGLE_REVIEW_URL;

export function isReviewBoosterEligible(params: {
  hasOpenComplaints: boolean;
  balanceDue: number;
  status?: string | null;
}): boolean {
  if (params.hasOpenComplaints) return false;
  if (Number(params.balanceDue || 0) > 0) return false;
  const st = String(params.status ?? "").trim();
  return st === "Checked-In" || st === "Checked-Out";
}

export function buildWhatsAppReviewRequestUrl(params: {
  phone?: string | null;
  guestName?: string | null;
  propertyName: string;
  reviewUrl: string;
}): string | null {
  const digits = String(params.phone ?? "").replace(/\D/g, "");
  if (digits.length < 10) return null;
  const waDigits = digits.length === 10 ? `91${digits}` : digits;
  const greeting = params.guestName?.trim() ? `Hi ${params.guestName.trim()}, ` : "Hello, ";
  const msg = `${greeting}thank you for staying with ${params.propertyName}! If you enjoyed your stay, we'd love a quick 1-tap Google review:\n${params.reviewUrl}`;
  return `https://wa.me/${waDigits}?text=${encodeURIComponent(msg)}`;
}

export function getRoomFeedbackStorageKey(roomToken: string): string {
  return `heos_room_rated_${roomToken}`;
}

export function resolveFeedbackRouting(
  stars: number,
  opts?: { propertyId?: string | null; configuredReviewUrl?: string | null },
): {
  mode: "google_review" | "internal_appreciation" | "private_recovery";
  googleReviewUrl: string | null;
  priority: "normal" | "urgent";
} {
  if (stars >= 4) {
    const customUrl = String(opts?.configuredReviewUrl ?? "").trim();
    if (customUrl) {
      return {
        mode: "google_review",
        googleReviewUrl: customUrl,
        priority: "normal",
      };
    }
    const pid = opts?.propertyId ? normalizePropertyId(opts.propertyId) : DEFAULT_PROPERTY_ID;
    if (pid === DEFAULT_PROPERTY_ID) {
      return {
        mode: "google_review",
        googleReviewUrl: GOOGLE_REVIEW_URL,
        priority: "normal",
      };
    }
    return {
      mode: "internal_appreciation",
      googleReviewUrl: null,
      priority: "normal",
    };
  }
  return {
    mode: "private_recovery",
    googleReviewUrl: null,
    priority: "urgent",
  };
}

function readStoredRating(roomToken: string): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(getRoomFeedbackStorageKey(roomToken));
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
  } catch {
    return null;
  }
}

function persistRating(roomToken: string, stars: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(getRoomFeedbackStorageKey(roomToken), String(stars));
  } catch {
    /* ignore storage errors */
  }
}

export function GuestStayFeedback({
  roomToken,
  roomNumber,
  propertyId,
  externalReviewUrl,
}: {
  roomToken: string;
  roomNumber: string;
  propertyId?: string;
  externalReviewUrl?: string | null;
}) {
  const submitFn = useServerFn(submitRoomServiceRequest);
  const { data: configuredUrl } = useQuery({
    queryKey: ["external-review-url", propertyId ?? DEFAULT_PROPERTY_ID],
    enabled: Boolean(propertyId) && externalReviewUrl === undefined,
    staleTime: 300_000,
    queryFn: async () => {
      const { data } = await supabase
        .from("app_settings" as any)
        .select("value")
        .eq("key", `external_review_url:${normalizePropertyId(propertyId)}`)
        .maybeSingle();
      const val = (data as any)?.value;
      return typeof val === "string" ? val : typeof val?.url === "string" ? val.url : null;
    },
  });
  const [storedRating, setStoredRating] = useState<number | null>(() => readStoredRating(roomToken));
  const [stars, setStars] = useState<number>(() => storedRating ?? 0);
  const [hoverStars, setHoverStars] = useState<number>(0);
  const [submitting, setSubmitting] = useState(false);
  const [submittedPrivate, setSubmittedPrivate] = useState(false);

  const resolvedPropertyId = normalizePropertyId(propertyId ?? DEFAULT_PROPERTY_ID);
  const propertyName = getPropertyDisplayName(resolvedPropertyId);
  const resolvedGoogleUrl = resolvePropertyGoogleReviewUrl(
    resolvedPropertyId,
    externalReviewUrl !== undefined ? externalReviewUrl : configuredUrl,
  );

  const handleStarSelect = (value: number) => {
    setStars(value);
    if (value >= 4) {
      persistRating(roomToken, value);
      setStoredRating(value);
    }
  };

  const handlePrivateSubmit = async (payload: PrivateFeedbackSubmission) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await submitFn({
        data: {
          roomToken,
          itemKey: "service_recovery",
          quantity: 1,
          notes: `[${payload.stars}/5 Stay Feedback] ${payload.feedbackText}`,
          requestSource: "guest_qr",
          priority: "urgent",
        },
      });
      persistRating(roomToken, payload.stars);
      setStoredRating(payload.stars);
      setSubmittedPrivate(true);
      toast.success("Sent directly to Front Desk — our team is on it right away.");
    } catch (err: any) {
      toast.error(err?.message ?? "Could not send feedback. Please call Reception.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card className="p-5 space-y-3 border-gold/30">
      <div className="space-y-1">
        <h3 className="font-display text-base text-foreground">
          How is your stay in Room {roomNumber}?
        </h3>
        <p className="text-xs text-muted-foreground">
          Tap a star to share quick feedback with our team.
        </p>
      </div>

      <StarRatingPicker
        stars={stars}
        hoverStars={hoverStars}
        onHover={setHoverStars}
        onSelect={handleStarSelect}
      />

      {stars > 0 && (
        <AssistedReviewWriter
          propertyId={resolvedPropertyId}
          propertyName={propertyName}
          googleReviewUrl={resolvedGoogleUrl}
          stars={stars}
          defaultRoomNumber={roomNumber}
          showRoomNumberInput={false}
          submittedPrivate={submittedPrivate || (storedRating !== null && storedRating <= 3)}
          submittingPrivate={submitting}
          onSubmitPrivateFeedback={handlePrivateSubmit}
        />
      )}
    </Card>
  );
}
