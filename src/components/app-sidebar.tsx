import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { motion, AnimatePresence } from "framer-motion";
import {
  Users, Menu, X, BedDouble, Wallet,
  MessageSquareWarning, Building2, Database,
  Home, FileBarChart, UserCog, Settings as SettingsIcon, ChevronDown,
  Cog, Palette, ShieldCheck, Plug, Building2 as Building2Alt,
  BarChart3, IndianRupee, Receipt, UsersRound, CreditCard, KeyRound, Moon, AlertTriangle, TrendingUp, CalendarDays,
  Boxes, Truck, ListChecks, MessageCircle, Wrench, Link2, Calculator, QrCode, FileText, Layers, Trash2, UserCheck, UtensilsCrossed, ChefHat, FileSpreadsheet, Landmark, Bot, Phone, PhoneCall, Search, Tag,
} from "lucide-react";
import { useNightAuditStatus } from "@/hooks/use-night-audit-status";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { useUserRole, type AppRole } from "@/hooks/use-role";
import { usePermissions } from "@/hooks/use-permissions";
import { UserMenu } from "@/components/user-menu";
import { NotificationBell as MobileNotificationBell } from "@/components/notification-bell";
import { WhatsAppPitchButton } from "@/components/whatsapp-pitch-button";
import { PropertySwitcher } from "@/components/property-switcher";
import { usePropertyBranding } from "@/hooks/use-property-branding";
import {
  filterSidebarSearchItems,
  SIDEBAR_FEATURE_KEYWORDS,
  type SearchableSidebarItem,
} from "@/lib/sidebar-search";

type NavItem = { to: string; label: string; icon: any; adminOnly?: boolean; managerOnly?: boolean; permission?: string; anyOf?: string[] };

// Order matters — items hidden by permission are skipped silently, so a single
// admin-order list also yields the correct Reception order (Bookings hidden).
const nav: NavItem[] = [
  { to: "/", label: "Dashboard", icon: Home, permission: "dashboard.view" },
  { to: "/group-dashboard", label: "Group Dashboard", icon: Layers, adminOnly: true, permission: "reporting.analytics.view" },
  { to: "/house-view", label: "House View", icon: Building2, permission: "house_view.view" },
  { to: "/calendar", label: "Calendar", icon: CalendarDays, adminOnly: true },
  // Bookings list — only Owner/Admin (Reception/Staff use House View).
  { to: "/bookings", label: "Bookings", icon: BedDouble, permission: "bookings.view" },
  { to: "/whatsapp-inbox", label: "WhatsApp Inbox", icon: MessageCircle, permission: "customers.view" },
  // End of Day group is rendered inline below (between Bookings and Due Collection).
  { to: "/dues", label: "Due Collection", icon: Receipt, permission: "dues.view" },
  { to: "/cash", label: "CashBook", icon: Wallet, permission: "cash.view" },
  { to: "/complaints", label: "Complaints", icon: MessageSquareWarning, permission: "complaints.view" },
  { to: "/customers", label: "Customers", icon: Users, permission: "customers.view" },
  { to: "/staff-management", label: "Staff Management", icon: UserCog, anyOf: ["staff.master", "staff.attendance", "staff.salary", "staff.kiosk"] },
  { to: "/my-hr", label: "My HR", icon: UserCheck, permission: "staff.self_service" },
  { to: "/master-data", label: "Master Data", icon: Database, anyOf: ["master.others"] },
];

export const roomsRatesChildren = [
  { to: "/rooms", label: "Room Master", icon: BedDouble, adminOnly: true, anyOf: ["master.rooms"] },
  { to: "/rates", label: "Rates & Pricing", icon: IndianRupee, adminOnly: true, anyOf: ["master.rates"] },
  { to: "/rates/fabhotels", label: "FabHotel Rates", icon: Tag, adminOnly: true, anyOf: ["master.rates"] },
] as const;

export const endOfDayChildren = [
  { to: "/night-audit",                   label: "Dashboard",        icon: Home,        permission: "house_view.view" },
  { to: "/night-audit/critical-tasks",    label: "Critical Tasks",   icon: AlertTriangle, permission: "house_view.view" },
  { to: "/night-audit/eod-report",        label: "End of Day Report",icon: FileBarChart, permission: "house_view.view" },
  { to: "/night-audit/history",           label: "Audit History",    icon: ShieldCheck, permission: "reporting.night_audit.view" },
] as const;

const inventoryChildren = [
  { to: "/operations/inventory",         label: "Inventory Items",       icon: Boxes, permission: "operations.inventory" },
  { to: "/operations/vendors",           label: "Vendors",               icon: Truck, permission: "operations.vendors", adminOnly: true },
] as const;

const housekeepingChildren = [
  { to: "/operations/service-desk",      label: "Service Desk",          icon: ListChecks, permission: "housekeeping.view", allowRoles: ["admin", "owner", "housekeeping", "fo_staff"] as const },
  { to: "/housekeeping",                 label: "Today's Tasks",         icon: ListChecks, permission: "housekeeping.view", allowRoles: ["admin", "owner", "housekeeping", "fo_staff"] as const },
  { to: "/housekeeping/assignments",    label: "Room Assignments",     icon: UsersRound, adminOnly: true },
  // v1.1 UAT-006 — direct entry to HK work history from the operational menu.
  // The report still lives under /reporting/housekeeping (SoT); this is a
  // convenience link so ops staff don't need to leave the HK context.
  { to: "/reporting/housekeeping",       label: "Work History",          icon: ListChecks, permission: "reporting.housekeeping.view" },
  { to: "/operations/linen-types",       label: "Linen Types",           icon: ListChecks, adminOnly: true, permission: "operations.linen_types" },
  { to: "/operations/hk-issue-types",    label: "Housekeeping Issues",   icon: ListChecks, adminOnly: true, permission: "operations.hk_issue_types" },
] as const;

const foodKitchenChildren = [
  { to: "/operations/food-orders", label: "Food Orders",   icon: UtensilsCrossed, permission: "house_view.view" },
  { to: "/kitchen",                label: "Kitchen Queue", icon: ChefHat,         permission: "house_view.view" },
  { to: "/menu",                   label: "Menu Master",   icon: UtensilsCrossed, adminOnly: true },
] as const;

export const financeChildren = [
  { to: "/finance/tax-summary", label: "GST & Tax Summary", icon: FileSpreadsheet, anyOf: ["finance.view", "finance.manage"] },
  { to: "/finance/expenses",    label: "Expense Ledger",    icon: Receipt,         anyOf: ["finance.view", "finance.manage"] },
  { to: "/finance/pnl",         label: "Annual P&L / ITR",  icon: TrendingUp,      anyOf: ["finance.view", "finance.manage"] },
] as const;

const utilitiesChildren = [
  { to: "/utilities/payment-links", label: "Payment Links", icon: Link2, anyOf: ["dues.receive_payment", "house_view.add_payments", "cash.view", "finance.view"] as const },
  { to: "/utilities/gst-calculator", label: "GST Calculator", icon: Calculator, anyOf: ["bookings.create", "quotes.create", "finance.view"] as const },
  { to: "/utilities/counter-upi", label: "Counter UPI QR", icon: QrCode, anyOf: ["dues.receive_payment", "house_view.add_payments", "cash.view", "finance.view"] as const },
  { to: "/utilities/quote-estimator", label: "Stay Quote", icon: FileText, anyOf: ["quotes.view", "quotes.create", "bookings.create"] as const },
  { to: "/utilities/fabhotels-mobile-requests", label: "FabHotels Mobile Requests", icon: Phone, permission: "bookings.edit" },
] as const;

const reportingChildren = [
  { to: "/reporting/owner-dashboard", label: "Owner Dashboard",     icon: BarChart3, permission: "reporting.analytics.view", adminOnly: true },
  { to: "/reporting/crm-analytics",   label: "CRM Analytics",       icon: TrendingUp, permission: "reporting.analytics.view" },
  { to: "/reporting/payments",        label: "Payment Reports",     icon: IndianRupee, permission: "reporting.payments.view" },
  { to: "/reporting/housekeeping",    label: "Housekeeping",        icon: ListChecks, permission: "reporting.housekeeping.view" },
  { to: "/reporting/laundry",         label: "Laundry",             icon: Truck, permission: "reporting.laundry.view" },
  { to: "/reporting/staff",           label: "Staff Reporting",     icon: FileBarChart, permission: "reporting.staff.view" },
] as const;

const logsHistoryChildren = [
  { to: "/reporting/activity",        label: "Audit Log",           icon: ShieldCheck, adminOnly: true },
  { to: "/operations/copilot-log",    label: "Copilot Audit Log",   icon: Bot,         adminOnly: true },
  { to: "/operations/voice-ai",       label: "Voice AI",            icon: PhoneCall,   permission: "voice_ai.manage" },
] as const;

const usersChildren = [
  { to: "/users/management", label: "User Management", icon: UsersRound, permission: "users.manage_users" },
  { to: "/users/roles",      label: "Role Management", icon: ShieldCheck, permission: "users.manage_roles" },
  { to: "/users/access",     label: "Access Management", icon: KeyRound, permission: "users.manage_access" },
] as const;

export const settingsChildren = [
  { to: "/settings/general",          label: "General",             icon: Building2Alt, permission: "settings.general", allowRoles: ["admin", "owner", "fo_staff"] as const },
  { to: "/settings/operations",       label: "Operations",          icon: Cog,          adminOnly: true, permission: "settings.operations" },
  { to: "/settings/branding",         label: "Branding",            icon: Palette,      adminOnly: true, permission: "settings.branding" },
  { to: "/settings/crm",              label: "CRM & Notifications", icon: Users,        adminOnly: true, permission: "settings.general" },
  { to: "/settings/documents",        label: "Documents Retention", icon: ShieldCheck,  adminOnly: true, permission: "settings.documents" },
  { to: "/settings/payment-settings", label: "Payment Settings",    icon: CreditCard,   adminOnly: true, permission: "settings.payment_settings" },
  { to: "/settings/integrations",     label: "Integrations",        icon: Plug,         adminOnly: true, permission: "settings.integrations" },
  { to: "/settings/recycle-bin",      label: "Recycle Bin",         icon: Trash2,       adminOnly: true, permission: "settings.general" },
] as const;

function BrandHeader() {
  const branding = usePropertyBranding();
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => { setImgFailed(false); }, [branding.logo_url, branding.id]);

  return (
    <Link to="/" className="flex items-center gap-3 px-2 py-1 group min-w-0">
      <div className="h-10 min-w-10 max-w-[120px] px-1 shrink-0 rounded-md gold-gradient flex items-center justify-center shadow-[0_0_24px_oklch(0.82_0.13_82/0.25)] overflow-hidden">
        {branding.logo_url && !imgFailed ? (
          <img
            src={branding.logo_url}
            alt={branding.name}
            className="h-full w-auto max-w-full object-contain"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <span className="font-display text-base font-semibold text-charcoal tracking-tight">
            {branding.monogram}
          </span>
        )}
      </div>
      <div className="leading-tight min-w-0">
        <div className="font-display text-sm md:text-base tracking-wide text-foreground uppercase truncate">
          {branding.name}
        </div>
      </div>
    </Link>
  );
}

export type SidebarGroupChild = {
  to: string;
  label: string;
  icon: any;
  adminOnly?: boolean;
  permission?: string;
  anyOf?: readonly string[];
  allowRoles?: readonly AppRole[];
};

export function getVisibleGroupItems<T extends SidebarGroupChild>(
  children: ReadonlyArray<T>,
  ctx: {
    isAdmin: boolean;
    isLoading: boolean;
    has: (permission: string) => boolean;
    hasAny: (permissions: string[]) => boolean;
    role?: AppRole;
  },
): T[] {
  return children.filter((c) => {
    if (ctx.isLoading) return false;
    if (c.adminOnly && !ctx.isAdmin) return false;
    if (c.allowRoles && ctx.role && c.allowRoles.includes(ctx.role)) return true;
    if (c.permission && !ctx.has(c.permission)) return false;
    if (c.anyOf && !ctx.hasAny([...c.anyOf])) return false;
    return true;
  });
}

export function isGroupSectionActive(
  pathname: string,
  prefix: string,
  children: ReadonlyArray<{ to: string }>,
): boolean {
  return (
    (prefix ? pathname.startsWith(prefix) : false) ||
    children.some((c) => pathname === c.to || pathname.startsWith(c.to + "/"))
  );
}

/**
 * Generic expandable group used for Rooms & Rates, Reporting, Settings, etc.
 * Supports both prefix matching and exact/nested child route matching.
 */
function ExpandableGroup({
  label, icon: Icon, prefix, children, onNavigate, pathname, badge,
}: {
  label: string;
  icon: any;
  prefix: string;
  children: ReadonlyArray<SidebarGroupChild>;
  onNavigate?: () => void;
  pathname: string;
  badge?: number;
}) {
  const { isAdmin, role } = useUserRole();
  const { has, hasAny, isLoading } = usePermissions();
  const sectionActive = isGroupSectionActive(pathname, prefix, children);
  const [open, setOpen] = useState(sectionActive);
  useEffect(() => { if (sectionActive) setOpen(true); }, [sectionActive]);

  const visible = getVisibleGroupItems(children, { isAdmin, isLoading, has, hasAny, role });

  if (visible.length === 0) return null;

  return (
    <div>
      <button
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "relative w-full flex items-center gap-3 rounded-md px-3 py-2.5 text-sm transition-all duration-200",
          sectionActive ? "text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/60",
        )}
        aria-expanded={open}
      >
        {sectionActive && (
          <motion.div layoutId="sidebar-active" className="absolute inset-0 rounded-md bg-gold-soft border border-gold/30"
            transition={{ type: "spring", stiffness: 380, damping: 30 }} />
        )}
        <Icon className={cn("relative h-4 w-4 shrink-0", sectionActive && "text-gold")} />
        <span className="relative flex-1 text-left">{label}</span>
        {typeof badge === "number" && badge > 0 && (
          <span className="relative inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-destructive text-destructive-foreground text-[10px] font-semibold tabular-nums">
            {badge}
          </span>
        )}
        <ChevronDown className={cn("relative h-3.5 w-3.5 transition-transform", open && "rotate-180")} />
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }} className="overflow-hidden"
          >
            <div className="pl-7 mt-1 space-y-0.5">
              {visible.map((c) => {
                const active = pathname === c.to || pathname.startsWith(c.to + "/");
                const ChildIcon = c.icon;
                return (
                  <Link key={c.to} to={c.to} onClick={onNavigate}
                    className={cn(
                      "flex items-center gap-2 rounded-md px-3 py-1.5 text-[12px] transition",
                      active ? "text-gold bg-gold-soft/60 border border-gold/30" : "text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/40",
                    )}>
                    <ChildIcon className="h-3.5 w-3.5" /> {c.label}
                  </Link>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function NavItems({
  onNavigate,
  searchQuery = "",
  onClearSearch,
}: {
  onNavigate?: () => void;
  searchQuery?: string;
  onClearSearch?: () => void;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { role, isAdmin, isOwner, canManage, isHousekeeping, isKitchen } = useUserRole();
  const { has, hasAny, isLoading } = usePermissions();
  const naStatus = useNightAuditStatus();
  const liveLeadsQ = useQuery({
    queryKey: ["leads-live-count"],
    enabled: !isHousekeeping && !isKitchen && has("customers.view"),
    refetchInterval: 60_000,
    queryFn: async () => {
      const { count } = await supabase.from("leads").select("id", { count: "exact", head: true }).eq("status", "Interested");
      return count ?? 0;
    },
  });
  const liveLeads = liveLeadsQ.data ?? 0;

  // Kitchen role: isolated portal showing Kitchen Queue, Menu Items, and My HR (when staff.self_service is granted).
  if (isKitchen) {
    const kitchenNav = [
      { to: "/kitchen", label: "Kitchen Queue", icon: ChefHat },
      { to: "/menu", label: "Menu Items", icon: UtensilsCrossed },
      ...(has("staff.self_service")
        ? [{ to: "/my-hr", label: "My HR & Payslips", icon: UserCheck }]
        : []),
    ];
    const filteredKitchen = searchQuery.trim()
      ? filterSidebarSearchItems(
          kitchenNav.map((k) => ({ ...k, keywords: SIDEBAR_FEATURE_KEYWORDS[k.to] })),
          searchQuery,
        )
      : kitchenNav;
    return (
      <nav className="flex-1 px-3 space-y-1 overflow-y-auto">
        {filteredKitchen.length === 0 ? (
          <div className="px-3 py-4 text-xs text-muted-foreground text-center">No matching menu or feature.</div>
        ) : filteredKitchen.map((item) => {
          const active = pathname === item.to || pathname.startsWith(item.to + "/");
          const Icon = item.icon;
          return (
            <Link
              key={item.to}
              to={item.to}
              onClick={onNavigate}
              className={cn(
                "relative flex items-center gap-3 rounded-md px-3 py-2.5 text-sm transition-all duration-200",
                active ? "text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/60",
              )}
            >
              {active && (
                <motion.div layoutId="sidebar-active" className="absolute inset-0 rounded-md bg-gold-soft border border-gold/30"
                  transition={{ type: "spring", stiffness: 380, damping: 30 }} />
              )}
              <Icon className={cn("relative h-4 w-4 shrink-0", active && "text-gold")} />
              <span className="relative flex-1">{item.label}</span>
            </Link>
          );
        })}
      </nav>
    );
  }

  // Housekeeping role: sidebar shows "Today's Tasks" + "Laundry" (if granted) + "My HR" self-service (if granted).
  if (isHousekeeping) {
    const active = pathname === "/housekeeping" || pathname.startsWith("/housekeeping/");
    const laundryActive = pathname === "/laundry" || pathname.startsWith("/laundry/");
    const myHrActive = pathname === "/my-hr" || pathname.startsWith("/my-hr/");
    return (
      <nav className="flex-1 px-3 space-y-1 overflow-y-auto">
        <Link
          to="/housekeeping"
          onClick={onNavigate}
          className={cn(
            "relative flex items-center gap-3 rounded-md px-3 py-2.5 text-sm transition-all duration-200",
            active ? "text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/60",
          )}
        >
          {active && (
            <motion.div layoutId="sidebar-active" className="absolute inset-0 rounded-md bg-gold-soft border border-gold/30"
              transition={{ type: "spring", stiffness: 380, damping: 30 }} />
          )}
          <ListChecks className={cn("relative h-4 w-4 shrink-0", active && "text-gold")} />
          <span className="relative flex-1">Today's Tasks</span>
        </Link>
        {(has("laundry.view") || has("laundry.manage")) && (
          <Link
            to="/laundry"
            onClick={onNavigate}
            className={cn(
              "relative flex items-center gap-3 rounded-md px-3 py-2.5 text-sm transition-all duration-200",
              laundryActive ? "text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/60",
            )}
          >
            {laundryActive && (
              <motion.div layoutId="sidebar-active" className="absolute inset-0 rounded-md bg-gold-soft border border-gold/30"
                transition={{ type: "spring", stiffness: 380, damping: 30 }} />
            )}
            <Layers className={cn("relative h-4 w-4 shrink-0", laundryActive && "text-gold")} />
            <span className="relative flex-1">Laundry</span>
          </Link>
        )}
        {has("staff.self_service") && (
          <Link
            to="/my-hr"
            onClick={onNavigate}
            className={cn(
              "relative flex items-center gap-3 rounded-md px-3 py-2.5 text-sm transition-all duration-200",
              myHrActive ? "text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/60",
            )}
          >
            {myHrActive && (
              <motion.div layoutId="sidebar-active" className="absolute inset-0 rounded-md bg-gold-soft border border-gold/30"
                transition={{ type: "spring", stiffness: 380, damping: 30 }} />
            )}
            <UserCheck className={cn("relative h-4 w-4 shrink-0", myHrActive && "text-gold")} />
            <span className="relative flex-1">My HR & Payslips</span>
          </Link>
        )}
      </nav>
    );
  }

  const visible = nav.filter((n) => {
    if (isLoading) return false;
    if (n.adminOnly && !isAdmin) return false;
    if (n.managerOnly && !canManage) return false;
    if (n.permission && !has(n.permission)) return false;
    if (n.anyOf && !hasAny(n.anyOf)) return false;
    return true;
  });

  const cleanSearch = searchQuery.trim();
  if (cleanSearch) {
    const groupCtx = { isAdmin, isLoading, has, hasAny, role };
    const searchable: SearchableSidebarItem[] = [];
    for (const item of visible) {
      searchable.push({
        to: item.to,
        label: item.label,
        icon: item.icon,
        keywords: SIDEBAR_FEATURE_KEYWORDS[item.to],
      });
    }
    const groups: Array<{ label: string; children: ReadonlyArray<SidebarGroupChild> }> = [
      ...(isAdmin ? [{ label: "Rooms & Rates", children: roomsRatesChildren }] : []),
      { label: "End of Day", children: endOfDayChildren },
      { label: "Housekeeping", children: housekeepingChildren },
      { label: "Inventory", children: inventoryChildren },
      { label: "Food & Kitchen", children: foodKitchenChildren },
      { label: "Utilities", children: utilitiesChildren },
      { label: "Reporting", children: reportingChildren },
      { label: "Finance", children: financeChildren },
      { label: "Logs History", children: logsHistoryChildren },
      { label: "Users", children: usersChildren },
      { label: "Settings", children: settingsChildren },
    ];
    for (const g of groups) {
      for (const c of getVisibleGroupItems(g.children, groupCtx)) {
        searchable.push({
          to: c.to,
          label: c.label,
          group: g.label,
          icon: c.icon,
          keywords: SIDEBAR_FEATURE_KEYWORDS[c.to],
        });
      }
    }
    if (isAdmin || isOwner || has("laundry.view") || has("laundry.manage")) {
      searchable.push({
        to: "/laundry",
        label: "Laundry",
        icon: Truck,
        keywords: SIDEBAR_FEATURE_KEYWORDS["/laundry"],
      });
    }
    const matches = filterSidebarSearchItems(searchable, cleanSearch);
    return (
      <nav className="flex-1 px-3 space-y-1 overflow-y-auto" aria-label="Sidebar search results">
        {matches.length === 0 ? (
          <div className="px-3 py-4 text-xs text-muted-foreground text-center">
            No matching menu or feature.
          </div>
        ) : (
          matches.map((m) => {
            const active = pathname === m.to || (m.to !== "/" && pathname.startsWith(m.to + "/"));
            const Icon = m.icon;
            return (
              <Link
                key={`${m.group ?? "root"}::${m.to}`}
                to={m.to}
                onClick={() => {
                  onClearSearch?.();
                  onNavigate?.();
                }}
                className={cn(
                  "flex items-center gap-2.5 rounded-md px-3 py-2 text-xs transition",
                  active
                    ? "text-gold bg-gold-soft/60 border border-gold/30"
                    : "text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/50",
                )}
              >
                <Icon className={cn("h-3.5 w-3.5 shrink-0", active && "text-gold")} />
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">{m.label}</span>
                {m.group && (
                  <span className="shrink-0 text-[10px] text-muted-foreground truncate max-w-[90px]">
                    {m.group}
                  </span>
                )}
              </Link>
            );
          })
        )}
      </nav>
    );
  }

  return (
    <nav className="flex-1 px-3 space-y-1 overflow-y-auto">
      {visible.map((item, i) => {
        const active = pathname === item.to || (item.to !== "/" && pathname.startsWith(item.to));
        const Icon = item.icon;
        return (
          <div key={item.to}>
            <motion.div
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: 0.03 * i, duration: 0.3 }}
            >
              <Link
                to={item.to}
                onClick={onNavigate}
                className={cn(
                  "relative flex items-center gap-3 rounded-md px-3 py-2.5 text-sm transition-all duration-200 group",
                  active ? "text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/60",
                )}
              >
                {active && (
                  <motion.div
                    layoutId="sidebar-active"
                    className="absolute inset-0 rounded-md bg-gold-soft border border-gold/30"
                    transition={{ type: "spring", stiffness: 380, damping: 30 }}
                  />
                )}
                <Icon className={cn("relative h-4 w-4 shrink-0", active && "text-gold")} />
                <span className="relative flex-1">{item.label}</span>
                {item.to === "/whatsapp-inbox" && liveLeads > 0 && (
                  <span className="relative rounded-full bg-gold px-1.5 text-[10px] font-semibold text-primary-foreground">{liveLeads}</span>
                )}
              </Link>
            </motion.div>
            {item.to === "/calendar" && (
              <ExpandableGroup
                label="Rooms & Rates" icon={BedDouble} prefix=""
                children={roomsRatesChildren} onNavigate={onNavigate} pathname={pathname}
              />
            )}
            {(item.to === "/bookings"
              || (item.to === "/house-view" && !visible.some((v) => v.to === "/bookings"))) && (
              <ExpandableGroup
                label="End of Day" icon={Moon} prefix="/night-audit"
                children={endOfDayChildren} onNavigate={onNavigate} pathname={pathname}
                badge={(naStatus.data?.pendingCount ?? 0) > 0 ? naStatus.data!.pendingCount : undefined}
              />
            )}
          </div>
        );
      })}
      {/* Housekeeping group — Today's Tasks + Linen Types + Issue Types */}
      <ExpandableGroup
        label="Housekeeping" icon={ListChecks} prefix="/housekeeping"
        children={housekeepingChildren} onNavigate={onNavigate} pathname={pathname}
      />
      {/* Laundry — sits next to Housekeeping in the sidebar. */}
      {(isAdmin || isOwner || has("laundry.view") || has("laundry.manage")) && (() => {
        const active = pathname === "/laundry" || pathname.startsWith("/laundry/");
        return (
          <Link
            to="/laundry"
            onClick={onNavigate}
            className={cn(
              "relative flex items-center gap-3 rounded-md px-3 py-2.5 text-sm transition-all duration-200",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/60",
            )}
          >
            {active && (
              <motion.div layoutId="sidebar-active" className="absolute inset-0 rounded-md bg-gold-soft border border-gold/30"
                transition={{ type: "spring", stiffness: 380, damping: 30 }} />
            )}
            <Truck className={cn("relative h-4 w-4 shrink-0", active && "text-gold")} />
            <span className="relative flex-1">Laundry</span>
          </Link>
        );
      })()}
      {/* Inventory (promoted from Operations menu). Charge Catalog moved to
          Master Data → Finance; Linen / HK Issues moved into Housekeeping. */}
      <ExpandableGroup
        label="Inventory" icon={Boxes} prefix="/operations/inventory"
        children={inventoryChildren} onNavigate={onNavigate} pathname={pathname}
      />
      <ExpandableGroup
        label="Food & Kitchen" icon={UtensilsCrossed} prefix="/operations/food-orders"
        children={foodKitchenChildren} onNavigate={onNavigate} pathname={pathname}
      />
      <ExpandableGroup
        label="Utilities" icon={Wrench} prefix="/utilities"
        children={utilitiesChildren} onNavigate={onNavigate} pathname={pathname}
      />
      <ExpandableGroup
        label="Reporting" icon={FileBarChart} prefix=""
        children={reportingChildren} onNavigate={onNavigate} pathname={pathname}
      />
      <ExpandableGroup
        label="Logs History" icon={ShieldCheck} prefix=""
        children={logsHistoryChildren} onNavigate={onNavigate} pathname={pathname}
      />
      <ExpandableGroup
        label="Finance" icon={Landmark} prefix="/finance"
        children={financeChildren} onNavigate={onNavigate} pathname={pathname}
      />
      <ExpandableGroup
        label="Users" icon={UsersRound} prefix="/users"
        children={usersChildren} onNavigate={onNavigate} pathname={pathname}
      />
      <ExpandableGroup
        label="Settings" icon={SettingsIcon} prefix="/settings"
        children={settingsChildren} onNavigate={onNavigate} pathname={pathname}
      />
    </nav>
  );
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const [searchQuery, setSearchQuery] = useState("");
  const navigate = useNavigate();
  const { isAdmin, isOwner, isHousekeeping, isKitchen, role } = useUserRole();
  const { has, hasAny, isLoading } = usePermissions();

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      setSearchQuery("");
      return;
    }
    if (e.key === "Enter" && searchQuery.trim()) {
      const groupCtx = { isAdmin, isLoading, has, hasAny, role };
      const items: SearchableSidebarItem[] = [];
      if (isKitchen) {
        items.push(
          { to: "/kitchen", label: "Kitchen Queue", icon: ChefHat },
          { to: "/menu", label: "Menu Items", icon: UtensilsCrossed },
        );
        if (has("staff.self_service")) {
          items.push({ to: "/my-hr", label: "My HR & Payslips", icon: UserCheck });
        }
      } else if (isHousekeeping) {
        items.push({ to: "/housekeeping", label: "Today's Tasks", icon: ListChecks });
        if (has("laundry.view") || has("laundry.manage")) {
          items.push({ to: "/laundry", label: "Laundry", icon: Layers });
        }
        if (has("staff.self_service")) {
          items.push({ to: "/my-hr", label: "My HR & Payslips", icon: UserCheck });
        }
      } else {
        for (const n of nav) {
          if (isLoading) continue;
          if (n.adminOnly && !isAdmin) continue;
          if (n.managerOnly && !(role === "admin" || role === "owner")) continue;
          if (n.permission && !has(n.permission)) continue;
          if (n.anyOf && !hasAny(n.anyOf)) continue;
          items.push({ to: n.to, label: n.label, icon: n.icon });
        }
        const sidebarGroups: Array<{ label: string; children: ReadonlyArray<SidebarGroupChild> }> = [
          ...(isAdmin ? [{ label: "Rooms & Rates", children: roomsRatesChildren }] : []),
          { label: "End of Day", children: endOfDayChildren },
          { label: "Housekeeping", children: housekeepingChildren },
          { label: "Inventory", children: inventoryChildren },
          { label: "Food & Kitchen", children: foodKitchenChildren },
          { label: "Utilities", children: utilitiesChildren },
          { label: "Reporting", children: reportingChildren },
          { label: "Finance", children: financeChildren },
          { label: "Logs History", children: logsHistoryChildren },
          { label: "Users", children: usersChildren },
          { label: "Settings", children: settingsChildren },
        ];
        for (const g of sidebarGroups) {
          for (const c of getVisibleGroupItems(g.children, groupCtx)) {
            items.push({ to: c.to, label: c.label, group: g.label, icon: c.icon });
          }
        }
        if (isAdmin || isOwner || has("laundry.view") || has("laundry.manage")) {
          items.push({ to: "/laundry", label: "Laundry", icon: Truck });
        }
      }
      const first = filterSidebarSearchItems(items, searchQuery)[0];
      if (first) {
        setSearchQuery("");
        onNavigate?.();
        void navigate({ to: first.to as any });
      }
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="px-4 py-6 pr-12 flex items-center justify-between gap-2">
        <BrandHeader />
      </div>
      <div className="px-4 pb-3">
        <PropertySwitcher />
      </div>
      <div className="px-4 pb-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="Search menu or feature…"
            aria-label="Search sidebar"
            className="w-full rounded-md border border-border bg-input/60 pl-8 pr-7 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-gold/40 focus:border-gold/50"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear sidebar search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
      <div className="luxe-divider mx-4 mb-3" />
      <NavItems
        onNavigate={onNavigate}
        searchQuery={searchQuery}
        onClearSearch={() => setSearchQuery("")}
      />
      <div className="hidden md:flex items-center justify-between gap-2 px-3 py-3 border-t border-border/50">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Account</span>
        <UserMenu />
      </div>
    </div>
  );
}

export function AppSidebar() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="md:hidden sticky top-0 z-40 flex items-center justify-between gap-2 px-3 py-3 bg-background/80 backdrop-blur-lg border-b border-border print:hidden">
        <div className="flex min-w-0 flex-1 overflow-hidden items-center gap-2"><BrandHeader /></div>
        <div className="flex items-center gap-1.5 shrink-0">
          <WhatsAppPitchButton />
          <MobileNotificationBell variant="mobile" />
          <UserMenu />
          <button onClick={() => setOpen(true)} className="h-9 w-9 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground" aria-label="Open menu">
            <Menu className="h-5 w-5" />
          </button>
        </div>
      </div>

      {open && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[60] md:hidden print:hidden">
          <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setOpen(false)} />
          <motion.aside
            initial={{ x: -300 }} animate={{ x: 0 }} exit={{ x: -300 }}
            transition={{ type: "spring", stiffness: 320, damping: 32 }}
            className="absolute left-0 top-0 h-full w-72 bg-sidebar border-r border-sidebar-border"
          >
            <button onClick={() => setOpen(false)} className="absolute top-4 right-4 p-2 text-muted-foreground hover:text-foreground">
              <X className="h-5 w-5" />
            </button>
            <SidebarContent onNavigate={() => setOpen(false)} />
          </motion.aside>
        </motion.div>
      )}

      <aside className="hidden md:flex fixed inset-y-0 left-0 w-64 bg-sidebar border-r border-sidebar-border flex-col z-30 print:hidden">
        <SidebarContent />
      </aside>
    </>
  );
}
