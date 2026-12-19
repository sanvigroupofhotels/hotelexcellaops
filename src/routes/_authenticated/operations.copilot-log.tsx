import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Bot, Loader2, Mic, MessageSquare, RefreshCw, ShieldAlert } from "lucide-react";
import { Topbar } from "@/components/topbar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useActivePropertyId, useProperty } from "@/context/property-context";
import { useUserRole } from "@/hooks/use-role";
import { useAuth } from "@/lib/auth";
import { isSuperAdminPaymentEmail } from "@/lib/payment-ocr-validation";
import { listCopilotInteractions } from "@/lib/copilot.functions";

export const Route = createFileRoute("/_authenticated/operations/copilot-log")({
  component: CopilotAuditLogPage,
  head: () => ({
    meta: [{ title: "Copilot Audit Log — Hotel Excella" }],
  }),
});

function CopilotAuditLogPage() {
  const activePropertyId = useActivePropertyId();
  const { isAllPropertiesMode } = useProperty();
  const { role, isAdmin, isLoading: roleLoading } = useUserRole();
  const { user } = useAuth();
  const isSuperAdmin = isSuperAdminPaymentEmail(user?.email, role);
  const canView = isSuperAdmin || isAdmin;

  const fetchLogs = useServerFn(listCopilotInteractions);
  const [searchText, setSearchText] = useState("");

  const { data: rows = [], isLoading, refetch, isFetching } = useQuery({
    queryKey: ["copilot-interactions", isAllPropertiesMode ? "all" : activePropertyId],
    enabled: canView,
    queryFn: () =>
      fetchLogs({
        data: {
          property_id: isAllPropertiesMode ? undefined : activePropertyId,
          limit: 200,
        },
      }),
  });

  if (roleLoading) {
    return (
      <div className="p-12 flex justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-gold" />
      </div>
    );
  }

  if (!canView) {
    return (
      <>
        <Topbar title="Copilot Audit Log" />
        <div className="px-4 md:px-8 py-12 text-center space-y-2">
          <ShieldAlert className="h-6 w-6 text-amber-400 mx-auto" />
          <p className="text-sm text-muted-foreground">Super Admin / Admin access only.</p>
        </div>
      </>
    );
  }

  const q = searchText.trim().toLowerCase();
  const filtered = q
    ? rows.filter((r: any) =>
        `${r.staff_name} ${r.staff_role} ${r.raw_prompt} ${r.resulting_booking_reference ?? ""} ${JSON.stringify(r.extracted_intent ?? {})}`
          .toLowerCase()
          .includes(q),
      )
    : rows;

  return (
    <>
      <Topbar title="Copilot Audit Log" />
      <div className="px-4 md:px-8 py-6 max-w-6xl mx-auto space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-xl flex items-center gap-2">
              <Bot className="h-5 w-5 text-gold" /> Copilot Staff Interactions
            </h2>
            <p className="text-xs text-muted-foreground">
              Chronological audit log of staff voice &amp; text prompts, extracted intents, and converted bookings.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Input
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Search staff, prompt, booking ref..."
              className="h-8 w-56 text-xs"
            />
            <Button size="sm" variant="outline" onClick={() => void refetch()} disabled={isFetching} className="gap-1.5">
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </div>
        </div>

        {isLoading ? (
          <div className="p-12 flex justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-gold" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="luxe-card rounded-xl p-8 text-center text-sm text-muted-foreground">
            No Copilot interactions recorded yet.
          </div>
        ) : (
          <div className="space-y-2.5">
            {filtered.map((r: any) => (
              <div key={r.id} className="luxe-card rounded-xl p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">{r.staff_name}</span>
                    <span className="rounded-full border border-border px-2 py-0.5 text-[10.5px] text-muted-foreground">
                      {r.staff_role}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[10.5px] text-muted-foreground">
                      {r.input_mode === "voice" ? <Mic className="h-3 w-3 text-gold" /> : <MessageSquare className="h-3 w-3 text-gold" />}
                      {r.input_mode}
                    </span>
                    {r.resulting_booking_reference && (
                      <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-mono text-emerald-400">
                        {r.resulting_booking_reference}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {new Date(r.created_at).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}
                  </span>
                </div>
                <div className="text-sm text-foreground bg-secondary/30 rounded-md px-3 py-2 border border-border/60">
                  {r.raw_prompt}
                </div>
                {r.extracted_intent && (
                  <pre className="text-[11px] text-muted-foreground bg-black/20 rounded-md px-3 py-2 overflow-x-auto">
                    {JSON.stringify(r.extracted_intent, null, 2)}
                  </pre>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
