import { Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { motion } from "framer-motion";
import { ThemeToggle } from "@/components/theme-toggle";
import { NotificationBell } from "@/components/notification-bell";
import { WhatsAppPitchButton } from "@/components/whatsapp-pitch";
import { usePropertyBranding } from "@/hooks/use-property-branding";
import { useUserRole } from "@/hooks/use-role";

export function Topbar({
  title,
  subtitle,
  action,
  search,
  toolbar,
  hideOnMobile = false,
}: {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  /** Page-provided working search; replaces the generic placeholder search. */
  search?: React.ReactNode;
  /** Optional compact page controls rendered inside the header (desktop). */
  toolbar?: React.ReactNode;
  /** Suppress the in-flow mobile heading when a route already renders custom mobile header controls. */
  hideOnMobile?: boolean;
}) {
  const compact = !!toolbar;
  const branding = usePropertyBranding();
  const { isAdmin, isOwner } = useUserRole();
  const navigate = useNavigate();
  const [quickSearch, setQuickSearch] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  const submitQuickSearch = () => {
    const term = quickSearch.trim();
    const target = isAdmin || isOwner ? "/bookings" : "/house-view";
    void navigate({ to: target as any, search: term ? ({ q: term } as any) : ({} as any) });
  };
  return (
    <>
      {!hideOnMobile && (
        <div className="md:hidden px-4 pt-3 pb-2 flex items-center justify-between gap-2 border-b border-border/50 bg-background/40 print:hidden">
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-lg text-foreground truncate">{title}</h1>
            {subtitle && <p className="text-[11px] text-muted-foreground truncate">{subtitle}</p>}
          </div>
          {action && <div className="shrink-0 flex items-center gap-1.5">{action}</div>}
        </div>
      )}
      <motion.header
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className={`hidden md:flex flex-wrap lg:flex-nowrap sticky top-0 z-20 items-center justify-between gap-3 bg-background/70 backdrop-blur-xl border-b border-border ${compact ? "px-6 py-2.5" : "px-6 lg:px-8 py-4 lg:py-5"}`}
      >
        <div className="min-w-0 max-w-full shrink lg:shrink-0">
          <h1 className={`font-display text-foreground truncate ${compact ? "text-xl" : "text-2xl"}`}>{title}</h1>
          {subtitle && <p className="text-xs text-muted-foreground mt-0.5 truncate">{subtitle}</p>}
        </div>
        {toolbar && <div className="min-w-0 flex-1 flex justify-center">{toolbar}</div>}
        <div className="flex items-center gap-2 lg:gap-3 shrink-0 flex-wrap justify-end ml-auto">
          {search ?? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitQuickSearch();
              }}
              className="hidden md:flex items-center gap-2 px-3 py-2 rounded-md bg-card border border-border w-52 lg:w-64 focus-within:border-gold/50"
            >
              <button
                type="submit"
                aria-label="Search bookings"
                className="text-muted-foreground hover:text-gold shrink-0"
              >
                <Search className="h-4 w-4" />
              </button>
              <input
                ref={searchInputRef}
                value={quickSearch}
                onChange={(e) => setQuickSearch(e.target.value)}
                placeholder="Search bookings, guests…"
                className="bg-transparent text-sm outline-none flex-1 min-w-0 placeholder:text-muted-foreground/60"
              />
              {quickSearch ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setQuickSearch("")}
                  className="text-muted-foreground hover:text-foreground shrink-0"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : (
                <kbd className="hidden lg:inline-block text-[10px] text-muted-foreground border border-border rounded px-1.5 py-0.5">⌘K</kbd>
              )}
            </form>
          )}
          <ThemeToggle />
          <WhatsAppPitchButton />
          <NotificationBell variant="desktop" />
          <div
            title={branding.name}
            className="h-9 w-9 rounded-full gold-gradient flex items-center justify-center text-charcoal font-semibold text-xs shadow-[0_0_18px_oklch(0.82_0.13_82/0.2)]"
          >
            {branding.monogram}
          </div>
          {action}
        </div>
      </motion.header>
    </>
  );
}
