import { createFileRoute, Link, Navigate, Outlet, useRouterState } from "@tanstack/react-router";
import { FileSpreadsheet, Receipt, TrendingUp } from "lucide-react";
import { cn } from "@/lib/utils";
import { usePermissions } from "@/hooks/use-permissions";
import { useUserRole } from "@/hooks/use-role";

export const Route = createFileRoute("/_authenticated/finance")({
  component: FinanceLayout,
});

const TABS = [
  { to: "/finance/tax-summary", label: "GST & Tax Summary", icon: FileSpreadsheet },
  { to: "/finance/expenses", label: "Expense Ledger", icon: Receipt },
  { to: "/finance/pnl", label: "Annual P&L / ITR", icon: TrendingUp },
] as const;

function FinanceLayout() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { hasAny, isLoading } = usePermissions();
  const { isAdmin, isOwner, isLoading: roleLoading } = useUserRole();

  if (isLoading || roleLoading) {
    return (
      <div className="p-20 flex justify-center text-sm text-muted-foreground">
        Loading finance access…
      </div>
    );
  }

  const allowed = isAdmin || isOwner || hasAny(["finance.view", "finance.manage"]);
  if (!allowed) return <Navigate to="/" replace />;

  if (pathname === "/finance" || pathname === "/finance/") {
    return <Navigate to="/finance/tax-summary" replace />;
  }

  return (
    <div className="min-h-screen">
      <div className="border-b border-border bg-card/40 sticky top-0 z-20 backdrop-blur">
        <div className="px-4 md:px-6 py-3 flex items-center gap-2 overflow-x-auto max-w-[1600px]">
          <div className="font-display text-sm text-muted-foreground tracking-wider uppercase mr-3 shrink-0">
            Finance Engine
          </div>
          {TABS.map((t) => {
            const active = pathname.startsWith(t.to);
            const Icon = t.icon;
            return (
              <Link
                key={t.to}
                to={t.to}
                className={cn(
                  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs whitespace-nowrap border transition",
                  active
                    ? "bg-gold-soft border-gold/40 text-gold"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="h-3.5 w-3.5" /> {t.label}
              </Link>
            );
          })}
        </div>
      </div>
      <Outlet />
    </div>
  );
}
