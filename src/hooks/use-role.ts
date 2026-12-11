import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { hasAdministratorAccess } from "@/lib/access-policy";

/**
 * Application roles — HEOS v1.0 (finalized 2026-07-09, Shipment 3).
 *
 * The four supported roles are:
 *   - admin        — full platform control (user management, masters)
 *   - owner        — same page and operational access as admin
 *   - fo_staff     — front-office (reception + hosting)
 *   - housekeeping — cleaning & service task engine
 *
 * The Postgres `app_role` enum still carries historical `reception` and
 * `staff` values purely for schema compatibility with old audit rows; a
 * DB trigger (`user_roles_block_legacy_role`) rejects any new write of
 * those values. The `roles` catalog and `user_roles` table only carry
 * the four active roles. There is no read-time coalescing anymore.
 */
export type AppRole = "admin" | "owner" | "fo_staff" | "housekeeping" | "kitchen";

export const ACTIVE_ROLES: readonly AppRole[] = [
  "admin", "owner", "fo_staff", "housekeeping", "kitchen",
] as const;

const RANK: Record<AppRole, number> = { admin: 1, owner: 2, fo_staff: 3, housekeeping: 4, kitchen: 5 };

export const ROLE_LABEL: Record<AppRole, string> = {
  admin: "Super Admin",
  owner: "Admin",
  fo_staff: "Front Office",
  housekeeping: "Housekeeping",
  kitchen: "Kitchen",
};

/** Defensive normalizer for any wire value that ever surfaces (dead audit rows).
 *  Legacy values still map to safe active roles; no user will actually carry them. */
function normalize(role: string | null | undefined): AppRole {
  if (role === "admin" || role === "owner" || role === "fo_staff" || role === "housekeeping" || role === "kitchen") return role;
  if (role === "reception") return "fo_staff";
  if (role === "staff") return "housekeeping";
  return "housekeeping";
}

/**
 * Returns the current user's role. Defaults to "housekeeping" while loading
 * or if no role row exists yet. Cached for 5 minutes — change is rare.
 */
export function useUserRole() {
  const { user } = useAuth();
  const { data, isLoading } = useQuery({
    queryKey: ["user-role", user?.id],
    queryFn: async (): Promise<AppRole> => {
      if (!user) return "housekeeping";
      const { data } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", user.id);
      const roles = ((data ?? []) as any[]).map((r) => normalize(r.role));
      if (roles.length === 0) return "housekeeping";
      return roles.sort((a, b) => (RANK[a] ?? 99) - (RANK[b] ?? 99))[0] ?? "housekeeping";
    },
    enabled: !!user,
    staleTime: 5 * 60_000,
  });
  const role = data ?? "housekeeping";
  return {
    role,
    isAdmin: hasAdministratorAccess([role]),
    isOwner: role === "owner",
    isFoStaff: role === "fo_staff",
    isHousekeeping: role === "housekeeping",
    isKitchen: role === "kitchen",
    canManage: role === "admin" || role === "owner",
    isLoading,
  };
}

/**
 * Returns the current user's assigned kitchen ID (when scoped to a single kitchen).
 * Null means the user can access all kitchens of their assigned property.
 */
export function useAssignedKitchenId() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["user-assigned-kitchen", user?.id],
    queryFn: async (): Promise<string | null> => {
      if (!user) return null;
      const { data } = await supabase
        .from("profiles" as any)
        .select("assigned_kitchen_id")
        .eq("id", user.id)
        .maybeSingle();
      return ((data as any)?.assigned_kitchen_id as string | null) ?? null;
    },
    enabled: !!user,
    staleTime: 5 * 60_000,
  });
}
