import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ScanFace } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAssignedKitchenId, useUserRole } from "@/hooks/use-role";
import { canAccessHomepageFaceKiosk } from "@/lib/my-hr-helpers";

/**
 * Resolves whether the currently signed-in internal hotel user can launch/use
 * the Face Attendance Kiosk (visible to Owner, Admin, Front Desk, Housekeeping,
 * and In-House Kitchen; hidden for Third-Party external kitchen vendors).
 */
export function useCanAccessFaceKiosk() {
  const { role, isKitchen, isLoading: roleLoading } = useUserRole();
  const { data: assignedKitchenId, isLoading: kitchenIdLoading } = useAssignedKitchenId();

  const kitchenQ = useQuery({
    queryKey: ["floating-kiosk-kitchen-type", assignedKitchenId],
    enabled: !roleLoading && isKitchen && !!assignedKitchenId,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data } = await supabase
        .from("kitchens" as any)
        .select("id, kitchen_type")
        .eq("id", assignedKitchenId!)
        .maybeSingle();
      return (data as unknown as { id: string; kitchen_type: string } | null) ?? null;
    },
  });

  const activeKitchen = kitchenQ.data ?? null;
  const isLoading = roleLoading || (isKitchen && (kitchenIdLoading || (!!assignedKitchenId && kitchenQ.isLoading)));
  const allowed =
    !isLoading &&
    canAccessHomepageFaceKiosk({
      role,
      isKitchen,
      activeKitchenType: activeKitchen?.kitchen_type ?? null,
    });

  return { allowed, isLoading, activeKitchen };
}

export function FloatingFaceKioskButton() {
  const navigate = useNavigate();
  const { allowed } = useCanAccessFaceKiosk();

  if (!allowed) return null;

  return (
    <button
      type="button"
      onClick={() => navigate({ to: "/staff-management/kiosk" })}
      aria-label="Open Face Kiosk"
      className="fixed bottom-6 right-6 z-40 inline-flex items-center gap-2 rounded-full gold-gradient px-4 py-3 text-xs font-semibold text-charcoal shadow-lg ring-1 ring-gold/40 hover:scale-105 transition"
    >
      <ScanFace className="h-4 w-4" />
      <span>Face Kiosk</span>
    </button>
  );
}
