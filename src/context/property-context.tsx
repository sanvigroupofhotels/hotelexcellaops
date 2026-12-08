import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useUserRole } from "@/hooks/use-role";
import { registerDynamicProperties } from "@/lib/property-domain";

const STORAGE_KEY = "heos_active_property_id";
const DEFAULT_PROPERTY_ID = "hotel-excella";

export interface Property {
  id: string;
  name: string;
  code: string;
  booking_prefix: string;
  invoice_prefix: string;
  phone?: string | null;
  address?: string | null;
  legal_name?: string | null;
  email?: string | null;
  gstin?: string | null;
  logo_url?: string | null;
  active: boolean;
}

type PropertyContextValue = {
  properties: Property[];
  activePropertyId: string;
  activeProperty: Property | null;
  canSwitchProperty: boolean;
  isLoading: boolean;
  setActivePropertyId: (propertyId: string) => void;
};

const PropertyContext = createContext<PropertyContextValue | null>(null);

function readStoredPropertyId(): string {
  if (typeof window === "undefined") return DEFAULT_PROPERTY_ID;
  try {
    return window.localStorage.getItem(STORAGE_KEY) || DEFAULT_PROPERTY_ID;
  } catch {
    return DEFAULT_PROPERTY_ID;
  }
}

async function listActiveProperties(): Promise<Property[]> {
  const { data, error } = await supabase
    .from("properties")
    .select("*")
    .eq("active", true)
    .order("name");
  if (error) throw error;
  return (data ?? []) as unknown as Property[];
}

async function loadAssignedPropertyId(userId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("profiles")
    .select("assigned_property_id")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw error;
  return (data as { assigned_property_id?: string | null } | null)?.assigned_property_id ?? null;
}

export function PropertyProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { isAdmin, isOwner, isLoading: roleLoading } = useUserRole();
  const [activePropertyId, setActivePropertyIdState] = useState(DEFAULT_PROPERTY_ID);
  useEffect(() => { setActivePropertyIdState(readStoredPropertyId()); }, []);
  const propertiesQuery = useQuery({
    queryKey: ["properties", "active", user?.id],
    queryFn: listActiveProperties,
    enabled: !!user,
    staleTime: 5 * 60_000,
  });
  const assignedPropertyQuery = useQuery({
    queryKey: ["profile", user?.id, "assigned-property"],
    queryFn: () => user ? loadAssignedPropertyId(user.id) : Promise.resolve(null),
    enabled: !!user,
    staleTime: 5 * 60_000,
  });
  const properties = propertiesQuery.data ?? [];
  useEffect(() => {
    if (properties.length > 0) registerDynamicProperties(properties);
  }, [properties]);
  const canSwitchProperty = isAdmin || isOwner;
  const lockedPropertyId = !canSwitchProperty
    ? (assignedPropertyQuery.data || DEFAULT_PROPERTY_ID)
    : null;
  const visibleProperties = useMemo(() => {
    if (!lockedPropertyId) return properties;
    const matched = properties.filter((p) => p.id === lockedPropertyId);
    return matched.length ? matched : properties.filter((p) => p.id === DEFAULT_PROPERTY_ID);
  }, [lockedPropertyId, properties]);

  useEffect(() => {
    if (roleLoading || propertiesQuery.isLoading || assignedPropertyQuery.isLoading || properties.length === 0) return;
    const validIds = new Set(visibleProperties.map((property) => property.id));
    const preferredId = lockedPropertyId ?? activePropertyId;
    const nextId = validIds.has(preferredId)
      ? preferredId
      : (validIds.has(DEFAULT_PROPERTY_ID) ? DEFAULT_PROPERTY_ID : visibleProperties[0]?.id ?? DEFAULT_PROPERTY_ID);
    if (nextId !== activePropertyId) setActivePropertyIdState(nextId);
    try { window.localStorage.setItem(STORAGE_KEY, nextId); } catch { /* storage is optional */ }
  }, [activePropertyId, assignedPropertyQuery.isLoading, lockedPropertyId, properties.length, propertiesQuery.isLoading, roleLoading, visibleProperties]);

  const setActivePropertyId = useCallback((propertyId: string) => {
    if (!canSwitchProperty || !properties.some((property) => property.id === propertyId)) return;
    setActivePropertyIdState(propertyId);
    try { window.localStorage.setItem(STORAGE_KEY, propertyId); } catch { /* storage is optional */ }
    for (const queryKey of [
      ["rooms"],
      ["room-rates"],
      ["rate-overrides"],
      ["bookings"],
      ["house-view"],
      ["dashboard"],
      ["cash-tx"],
      ["cash-tx-home"],
      ["cash-current-balance-home"],
      ["cash-audit-active"],
      ["cash-audit-history"],
      ["booking-payments-today-home"],
      ["night-audit-pending"],
      ["hk-tasks"],
      ["hk-assignment-rooms"],
      ["complaints"],
      ["laundry-queue"],
      ["laundry-batches"],
      ["payment-links-console"],
      ["leads"],
      ["quotes"],
      ["notifications"],
      ["owner-dashboard"],
      ["branding-settings"],
      ["ops-settings"],
      ["ops-time-labels"],
      ["app-settings"],
      ["payments-reports"],
      ["reporting-hk"],
      ["reporting-laundry"],
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }, [canSwitchProperty, properties, queryClient]);

  const effectiveActivePropertyId = lockedPropertyId ?? activePropertyId;

  const value = useMemo<PropertyContextValue>(() => ({
    properties: visibleProperties,
    activePropertyId: effectiveActivePropertyId,
    activeProperty: visibleProperties.find((property) => property.id === effectiveActivePropertyId) ?? null,
    canSwitchProperty,
    isLoading: roleLoading || propertiesQuery.isLoading || assignedPropertyQuery.isLoading,
    setActivePropertyId,
  }), [assignedPropertyQuery.isLoading, canSwitchProperty, effectiveActivePropertyId, propertiesQuery.isLoading, roleLoading, setActivePropertyId, visibleProperties]);

  return <PropertyContext.Provider value={value}>{children}</PropertyContext.Provider>;
}

/** Active property for code outside React (booking writes). Falls back to the default hotel. */
export function getActivePropertyIdSnapshot(): string {
  return readStoredPropertyId();
}

/** Provider-safe active property id; defaults to the original hotel outside the staff shell. */
export function useActivePropertyId(): string {
  return useContext(PropertyContext)?.activePropertyId ?? DEFAULT_PROPERTY_ID;
}

export function useProperty(): PropertyContextValue {
  const value = useContext(PropertyContext);
  if (!value) throw new Error("useProperty must be used within PropertyProvider");
  return value;
}
