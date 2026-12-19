import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useUserRole } from "@/hooks/use-role";
import { registerDynamicProperties } from "@/lib/property-domain";

const STORAGE_KEY = "heos_active_property_id";
const DEFAULT_PROPERTY_ID = "hotel-excella";
export const ALL_PROPERTIES_ID = "all" as const;
export type ActivePropertySelection = string | typeof ALL_PROPERTIES_ID;

export function isAllProperties(propertyId?: string | null): boolean {
  return propertyId === ALL_PROPERTIES_ID;
}

export function scopedPropertyFilter(propertyId?: string | null): string | undefined {
  const clean = (propertyId ?? "").trim();
  if (!clean || clean === ALL_PROPERTIES_ID) return undefined;
  return clean;
}

export function resolveConcretePropertyId(propertyId?: string | null): string {
  return scopedPropertyFilter(propertyId) ?? DEFAULT_PROPERTY_ID;
}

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
  pan?: string | null;
  state_code?: string | null;
  gst_filing_frequency?: string | null;
  gst_recognition_basis?: string | null;
  logo_url?: string | null;
  active: boolean;
}

type PropertyContextValue = {
  properties: Property[];
  activePropertyId: ActivePropertySelection;
  activeProperty: Property | null;
  isAllPropertiesMode: boolean;
  canSwitchProperty: boolean;
  isLoading: boolean;
  setActivePropertyId: (propertyId: ActivePropertySelection) => void;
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
  const [hydratedStorage, setHydratedStorage] = useState(false);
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
    let preferredId = lockedPropertyId ?? activePropertyId;
    if (canSwitchProperty && !hydratedStorage) {
      preferredId = readStoredPropertyId();
      setHydratedStorage(true);
    }
    const allowAll = canSwitchProperty && preferredId === ALL_PROPERTIES_ID;
    const nextId = allowAll
      ? ALL_PROPERTIES_ID
      : validIds.has(preferredId)
        ? preferredId
        : (validIds.has(DEFAULT_PROPERTY_ID) ? DEFAULT_PROPERTY_ID : visibleProperties[0]?.id ?? DEFAULT_PROPERTY_ID);
    if (nextId !== activePropertyId) setActivePropertyIdState(nextId);
    if (canSwitchProperty) {
      try { window.localStorage.setItem(STORAGE_KEY, nextId); } catch { /* storage is optional */ }
    }
  }, [activePropertyId, assignedPropertyQuery.isLoading, canSwitchProperty, hydratedStorage, lockedPropertyId, properties.length, propertiesQuery.isLoading, roleLoading, visibleProperties]);

  const setActivePropertyId = useCallback((propertyId: ActivePropertySelection) => {
    if (!canSwitchProperty) return;
    if (propertyId !== ALL_PROPERTIES_ID && !properties.some((property) => property.id === propertyId)) return;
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
      ["night-audit-history-sessions"],
      ["eod-session"],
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
      ["staff-hr"],
      ["staff-hr-active"],
      ["attendance"],
      ["advances"],
      ["salary-payments"],
      ["inventory-items"],
      ["inventory-movements"],
      ["charge-catalog"],
      ["tasks"],
      ["activity-log"],
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }, [canSwitchProperty, properties, queryClient]);

  const effectiveActivePropertyId = lockedPropertyId ?? activePropertyId;
  const isAllPropertiesMode = canSwitchProperty && effectiveActivePropertyId === ALL_PROPERTIES_ID;

  const value = useMemo<PropertyContextValue>(() => ({
    properties: visibleProperties,
    activePropertyId: effectiveActivePropertyId,
    activeProperty: isAllPropertiesMode
      ? null
      : visibleProperties.find((property) => property.id === effectiveActivePropertyId) ?? null,
    isAllPropertiesMode,
    canSwitchProperty,
    isLoading: roleLoading || propertiesQuery.isLoading || assignedPropertyQuery.isLoading,
    setActivePropertyId,
  }), [assignedPropertyQuery.isLoading, canSwitchProperty, effectiveActivePropertyId, isAllPropertiesMode, propertiesQuery.isLoading, roleLoading, setActivePropertyId, visibleProperties]);

  return <PropertyContext.Provider value={value}>{children}</PropertyContext.Provider>;
}

/** Active selection snapshot including `"all"` when Group View is selected. */
export function getRawActivePropertyIdSnapshot(): ActivePropertySelection {
  return readStoredPropertyId();
}

/** Concrete property id for writes / creation forms; defaults from `"all"` to DEFAULT_PROPERTY_ID. */
export function getActivePropertyIdSnapshot(): string {
  return resolveConcretePropertyId(readStoredPropertyId());
}

/** Provider-safe active property id (or `"all"`); defaults to the original hotel outside the staff shell. */
export function useActivePropertyId(): ActivePropertySelection {
  return useContext(PropertyContext)?.activePropertyId ?? DEFAULT_PROPERTY_ID;
}

export function useProperty(): PropertyContextValue {
  const value = useContext(PropertyContext);
  if (!value) throw new Error("useProperty must be used within PropertyProvider");
  return value;
}
