import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { AdminOnly } from "@/components/admin-only";
import { listMasterData, createMasterData, updateMasterData, deleteMasterData, type MasterDataRow } from "@/lib/master-data-api";
import { PAYMENT_MODE_ROLE_OPTIONS } from "@/lib/payment-mode-policy";
import { getPaymentSettings, setPaymentSettings, DEFAULT_PAYMENT_SETTINGS, type PaymentSettings } from "@/lib/app-settings-api";
import { listExpenseTypes, createExpenseType, updateExpenseType, type ExpenseTypeRow } from "@/lib/cash-api";
import { listComplaintCategories, createComplaintCategory, updateComplaintCategory } from "@/lib/complaints-api";
import { useActivePropertyId } from "@/context/property-context";
import { ITR_EXPENSE_HEADS } from "@/lib/finance";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Plus, Trash2, Loader2, ChevronRight, Pencil } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/master-data")({ component: MasterDataPage });

/**
 * Master Data hub — single source of truth for dropdowns across the app.
 * Grouped by domain. Each sub-tab edits one category.
 *
 * Two editor flavours:
 * - CategoryEditor → generic `master_data` rows (value/label/sort_order/active)
 * - NameMasterEditor → dedicated tables with `{name, active}` (Staff, Expense Types, Complaint Categories)
 *
 * The hub also surfaces deep-links to existing dedicated masters that already have
 * full CRUD (Rooms, Rates) so users have a single entry point.
 */
type LookupDef = { kind: "lookup"; key: string; label: string; placeholder?: string };
type NameMasterKey = "expense_types" | "complaint_categories";
type NameDef = { kind: "name"; key: NameMasterKey; label: string; placeholder?: string };
type SettingsKey = "payment_settings";
type SettingsDef = { kind: "settings"; key: SettingsKey; label: string };
type ChargeCatalogDef = { kind: "charge_catalog"; key: "charge_catalog"; label: string };
type CategoryDef = LookupDef | NameDef | SettingsDef | ChargeCatalogDef;
type GroupDef = { label: string; categories: CategoryDef[]; deepLinks?: { label: string; to: string }[] };


const GROUPS: GroupDef[] = [
  {
    label: "General",
    categories: [
      { kind: "lookup", key: "lead_source", label: "Lead Sources", placeholder: "e.g. Agoda" },
      { kind: "lookup", key: "tag", label: "Customer Tags", placeholder: "e.g. VIP" },
    ],
  },
  {
    label: "Rooms",
    categories: [
      { kind: "lookup", key: "room_category", label: "Room Categories", placeholder: "e.g. Suite" },
      { kind: "lookup", key: "room_status", label: "Room Statuses", placeholder: "e.g. Available" },
      { kind: "lookup", key: "block_reason", label: "Block Reasons", placeholder: "e.g. Maintenance" },
    ],
    deepLinks: [
      { label: "Manage Rooms & Inventory", to: "/rooms" },
      { label: "Rates & Inventory Calendar", to: "/rates" },
    ],
  },
  {
    label: "Finance",
    categories: [
      // Wired to Add Payment modal (`useMasterData("payment_method")`) —
      // the DB `value` column is the stable identifier the Cash Book trigger
      // matches on, so admins may safely rename `label` without breaking
      // Cash routing.
      { kind: "lookup", key: "payment_method", label: "Payment Modes", placeholder: "e.g. UPI" },
      { kind: "charge_catalog", key: "charge_catalog", label: "Charge Catalog" },
      // Removed 2026-07-12 (UAT-028):
      //   `expense_category` master had entries but zero code references
      //     (ripgrep audit — cash-book uses the dedicated `expense_types` table).
      //   `tax` master had entries but pricing/tax lives in
      //     `app_settings.key='tax'` — not in master_data.
      // Any legacy rows in the DB are left in place for audit; the UI simply
      // no longer surfaces them.
    ],
  },
  {
    label: "Operations",
    categories: [
      { kind: "lookup", key: "issue_type", label: "Issue Types", placeholder: "e.g. Plumbing" },
      { kind: "lookup", key: "issue_priority", label: "Priorities", placeholder: "e.g. High" },
      { kind: "lookup", key: "cancellation_reason", label: "Cancellation Reasons", placeholder: "e.g. No Show" },
      { kind: "lookup", key: "override_reason", label: "Override Reasons", placeholder: "e.g. VIP Guest" },
      { kind: "lookup", key: "complaint_status", label: "Complaint Statuses", placeholder: "e.g. In Progress" },
      { kind: "lookup", key: "inventory_category", label: "Inventory Categories", placeholder: "e.g. Beverages" },
    ],
  },
  {
    label: "CashBook Masters",
    categories: [
      { kind: "name", key: "expense_types", label: "Expense Types", placeholder: "e.g. Laundry" },
      { kind: "lookup", key: "income_category", label: "Income Categories", placeholder: "e.g. Donation" },
    ],
  },

  {
    label: "Complaints",
    categories: [
      { kind: "name", key: "complaint_categories", label: "Complaint Categories", placeholder: "e.g. Plumbing" },
    ],
  },
  {
    label: "Templates",
    categories: [
      { kind: "lookup", key: "whatsapp_template", label: "WhatsApp Templates", placeholder: "Template content" },
      { kind: "lookup", key: "message_template", label: "Message Templates", placeholder: "Template content" },
    ],
  },
];

const inputCls = "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40";

function MasterDataPage() {
  return (
    <AdminOnly>
      <Topbar title="Master Data" subtitle="Single source of truth for dropdowns across the app" />
      <Content />
    </AdminOnly>
  );
}

function Content() {
  const [activeGroup, setActiveGroup] = useState(GROUPS[0].label);
  const group = GROUPS.find((g) => g.label === activeGroup)!;
  const [activeCat, setActiveCat] = useState<string | null>(group.categories[0]?.key ?? null);

  const cat = group.categories.find((c) => c.key === activeCat);

  return (
    <div className="px-4 md:px-6 py-5 md:py-8 max-w-[1100px] space-y-5">
      {/* Group nav — horizontally scrollable on mobile */}
      <div className="luxe-card rounded-xl p-2 flex gap-1 overflow-x-auto">
        {GROUPS.map((g) => (
          <button key={g.label} onClick={() => { setActiveGroup(g.label); setActiveCat(g.categories[0]?.key ?? null); }}
            className={cn("shrink-0 px-3 py-2 rounded-md text-xs whitespace-nowrap",
              g.label === activeGroup ? "bg-gold-soft text-gold border border-gold/40" : "text-muted-foreground hover:text-foreground")}>
            {g.label}
          </button>
        ))}
      </div>

      {/* Category sub-nav inside the active group */}
      {group.categories.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {group.categories.map((c) => (
            <button key={c.key} onClick={() => setActiveCat(c.key)}
              className={cn("px-3 py-1.5 rounded-md text-[11px] border",
                c.key === activeCat ? "bg-gold-soft border-gold/40 text-gold" : "border-border text-muted-foreground hover:text-foreground")}>
              {c.label}
            </button>
          ))}
        </div>
      )}

      {cat && cat.kind === "lookup" && (
        <CategoryEditor category={cat.key} title={cat.label} placeholder={cat.placeholder} />
      )}
      {cat && cat.kind === "name" && (
        <NameMasterEditor masterKey={cat.key} title={cat.label} placeholder={cat.placeholder} />
      )}
      {cat && cat.kind === "settings" && cat.key === "payment_settings" && (
        <PaymentSettingsEditor />
      )}
      {cat && cat.kind === "charge_catalog" && (
        <ChargeCatalogPanel />
      )}


      {/* Deep-links to dedicated CRUD pages */}
      {group.deepLinks && group.deepLinks.length > 0 && (
        <div className="luxe-card rounded-xl p-4 space-y-2">
          <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Linked Masters</div>
          {group.deepLinks.map((l) => (
            <Link key={l.to + l.label} to={l.to as any} className="flex items-center justify-between rounded-md bg-secondary/30 hover:bg-secondary/60 transition px-3 py-2 text-sm">
              <span>{l.label}</span>
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function CategoryEditor({ category, title, placeholder }: { category: string; title: string; placeholder?: string }) {
  const qc = useQueryClient();
  const { data: rows = [], isLoading } = useQuery({ queryKey: ["master-data", category], queryFn: () => listMasterData(category) });
  const [newLabel, setNewLabel] = useState("");

  const create = useMutation({
    mutationFn: () => createMasterData({
      category,
      value: newLabel.trim(),
      label: newLabel.trim(),
      sort_order: (rows.at(-1)?.sort_order ?? 0) + 10,
    }),
    onSuccess: () => { setNewLabel(""); qc.invalidateQueries({ queryKey: ["master-data", category] }); toast.success("Added"); },
    onError: (e: any) => toast.error(e.message),
  });
  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<MasterDataRow> }) => updateMasterData(id, patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["master-data", category] }),
    onError: (e: any) => toast.error(e.message),
  });
  const del = useMutation({
    mutationFn: (id: string) => deleteMasterData(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["master-data", category] }); toast.success("Deleted"); },
    onError: (e: any) => toast.error(e.message),
  });

  const isPaymentMethod = category === "payment_method";

  return (
    <div className="luxe-card rounded-xl p-4 md:p-5 space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-display text-lg md:text-xl">{title}</h3>
        {isPaymentMethod && (
          <span className="text-[11px] text-muted-foreground">
            Super Admin (<span className="text-gold">shobhan.india@gmail.com</span>) always has access to all modes.
          </span>
        )}
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <input className={inputCls} placeholder={placeholder ?? "New entry"} value={newLabel}
          onChange={(e) => setNewLabel(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && newLabel.trim()) create.mutate(); }} />
        <button onClick={() => create.mutate()} disabled={!newLabel.trim() || create.isPending}
          className="shrink-0 inline-flex items-center justify-center gap-1.5 gold-gradient text-charcoal rounded-md px-4 py-2 text-xs font-medium disabled:opacity-60">
          <Plus className="h-3.5 w-3.5" /> Add
        </button>
      </div>

      {isLoading ? (
        <div className="p-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>
      ) : (
        <div className="rounded-md border border-border divide-y divide-border">
          {rows.length === 0 && <div className="p-4 text-xs text-muted-foreground text-center">No entries yet.</div>}
          {rows.map((r) => {
            const currentRoles = r.allowed_roles ?? [];
            return (
              <div key={r.id} className="p-2.5 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input className="w-full sm:w-auto sm:flex-1 min-w-0 bg-input/60 border border-border rounded-md px-2 py-1.5 text-sm" defaultValue={r.label}
                    onBlur={(e) => { if (e.target.value !== r.label) update.mutate({ id: r.id, patch: { label: e.target.value } }); }} />
                  <input type="text" inputMode="numeric" pattern="[0-9]*" className="w-16 bg-input/60 border border-border rounded-md px-2 py-1.5 text-xs" defaultValue={r.sort_order}
                    onBlur={(e) => { const raw = e.target.value.replace(/[^0-9]/g, ""); const v = raw === "" ? 0 : Number(raw); e.target.value = String(v); if (v !== r.sort_order) update.mutate({ id: r.id, patch: { sort_order: v } }); }} title="Sort order" />
                  <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <input type="checkbox" className="h-4 w-4 accent-gold" checked={r.active} onChange={(e) => update.mutate({ id: r.id, patch: { active: e.target.checked } })} />
                    Active
                  </label>
                  <button onClick={() => { if (confirm("Delete this entry?")) del.mutate(r.id); }}
                    className="p-1.5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                {isPaymentMethod && (
                  <div className="pl-1 pt-1 flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="text-muted-foreground uppercase tracking-wider text-[10px]">Allowed Roles:</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {PAYMENT_MODE_ROLE_OPTIONS.map((opt) => {
                        const enabled = currentRoles.includes(opt.value);
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => {
                              const next = enabled
                                ? currentRoles.filter((role) => role !== opt.value)
                                : [...currentRoles, opt.value];
                              update.mutate({ id: r.id, patch: { allowed_roles: next } });
                            }}
                            className={cn(
                              "rounded-full border px-2.5 py-0.5 text-[11px] transition",
                              enabled
                                ? "border-gold/60 bg-gold-soft text-gold font-medium"
                                : "border-border bg-card text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {opt.label} ({opt.value})
                          </button>
                        );
                      })}
                    </div>
                    <input
                      type="text"
                      defaultValue={(r.allowed_user_emails ?? []).join(", ")}
                      placeholder="Allowed user emails (comma-separated)"
                      onBlur={(e) => {
                        const nextEmails = e.target.value
                          .split(",")
                          .map((s) => s.trim().toLowerCase())
                          .filter(Boolean);
                        const prev = (r.allowed_user_emails ?? []).join(", ");
                        if (nextEmails.join(", ") !== prev) {
                          update.mutate({
                            id: r.id,
                            patch: { allowed_user_emails: nextEmails.length > 0 ? nextEmails : null },
                          });
                        }
                      }}
                      className="w-full sm:flex-1 min-w-0 bg-input/40 border border-border rounded px-2 py-1 text-[11px]"
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Inline CRUD editor for `{ name, active }`-shaped tables (Staff, Expense Types,
 * Complaint Categories). Deactivation is non-destructive — existing references
 * keep working, the entry just disappears from new-dropdown options.
 */
function NameMasterEditor({ masterKey, title, placeholder }: { masterKey: NameMasterKey; title: string; placeholder?: string }) {
  const qc = useQueryClient();
  const queryKey = ["name-master", masterKey];
  const isExpenseTypes = masterKey === "expense_types";

  const list = async (): Promise<
    Array<{
      id: string;
      name: string;
      active: boolean;
      itr_head?: string;
      default_gst_rate?: number;
      default_itc_eligible?: boolean;
      is_capex_default?: boolean;
    }>
  > => {
    if (isExpenseTypes) return listExpenseTypes(false);
    return (await listComplaintCategories(false)).map((r) => ({ id: r.id, name: r.name, active: r.active }));
  };
  const create = async (name: string) => {
    if (isExpenseTypes) return createExpenseType(name);
    return createComplaintCategory(name);
  };
  const update = async (
    id: string,
    patch: Partial<
      Pick<
        ExpenseTypeRow,
        "name" | "active" | "itr_head" | "default_gst_rate" | "default_itc_eligible" | "is_capex_default"
      >
    >,
  ) => {
    if (isExpenseTypes) return updateExpenseType(id, patch);
    return updateComplaintCategory(id, { name: patch.name, active: patch.active });
  };

  const { data: rows = [], isLoading } = useQuery({ queryKey, queryFn: list });
  const [newName, setNewName] = useState("");
  const [editingExpenseType, setEditingExpenseType] = useState<ExpenseTypeRow | null>(null);

  const createMut = useMutation({
    mutationFn: () => create(newName.trim()),
    onSuccess: () => { setNewName(""); qc.invalidateQueries({ queryKey }); toast.success("Added"); },
    onError: (e: any) => toast.error(e.message),
  });
  const updateMut = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Parameters<typeof update>[1] }) => update(id, patch),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: ["expense-types"] });
    },
    onError: (e: any) => toast.error(e.message),
  });

  return (
    <div className="luxe-card rounded-xl p-4 md:p-5 space-y-4">
      <div className="flex items-baseline justify-between gap-2 flex-wrap">
        <h3 className="font-display text-lg md:text-xl">{title}</h3>
        <span className="text-[10px] text-muted-foreground">Deactivation hides from new dropdowns; existing records are preserved.</span>
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <input className={inputCls} placeholder={placeholder ?? "New entry"} value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && newName.trim()) createMut.mutate(); }} />
        <button onClick={() => createMut.mutate()} disabled={!newName.trim() || createMut.isPending}
          className="shrink-0 inline-flex items-center justify-center gap-1.5 gold-gradient text-charcoal rounded-md px-4 py-2 text-xs font-medium disabled:opacity-60">
          <Plus className="h-3.5 w-3.5" /> Add
        </button>
      </div>

      {isLoading ? (
        <div className="p-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>
      ) : (
        <div className="rounded-md border border-border divide-y divide-border">
          {rows.length === 0 && <div className="p-4 text-xs text-muted-foreground text-center">No entries yet.</div>}
          {rows.map((r) => (
            <div key={r.id} className="p-2.5 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <input className="w-full sm:w-auto sm:flex-1 min-w-0 bg-input/60 border border-border rounded-md px-2 py-1.5 text-sm" defaultValue={r.name}
                  onBlur={(e) => { if (e.target.value !== r.name && e.target.value.trim()) updateMut.mutate({ id: r.id, patch: { name: e.target.value.trim() } }); }} />
                {isExpenseTypes && (
                  <button
                    type="button"
                    onClick={() => setEditingExpenseType(r as ExpenseTypeRow)}
                    className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-[11px] hover:border-gold/40 hover:text-gold"
                    title="Configure ITR Head & GST Defaults"
                  >
                    <Pencil className="h-3 w-3" /> Tax / ITR
                  </button>
                )}
                <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <input type="checkbox" className="h-4 w-4 accent-gold" checked={r.active}
                    onChange={(e) => updateMut.mutate({ id: r.id, patch: { active: e.target.checked } })} />
                  Active
                </label>
              </div>
              {isExpenseTypes && (
                <button
                  type="button"
                  onClick={() => setEditingExpenseType(r as ExpenseTypeRow)}
                  className="flex flex-wrap items-center gap-1.5 text-left"
                >
                  <span className="rounded border border-border bg-secondary/40 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    {r.itr_head || "Other Operating Expense"}
                  </span>
                  <span className="rounded border border-gold/30 bg-gold-soft/20 px-1.5 py-0.5 text-[10px] text-gold">
                    {Number(r.default_gst_rate ?? 0)}% GST
                  </span>
                  {r.default_itc_eligible && (
                    <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-400">
                      ITC Eligible
                    </span>
                  )}
                  {r.is_capex_default && (
                    <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">
                      Capex Default
                    </span>
                  )}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {editingExpenseType && (
        <ExpenseTypeConfigDialog
          row={editingExpenseType}
          onClose={() => setEditingExpenseType(null)}
          onSave={async (patch) => {
            await updateMut.mutateAsync({ id: editingExpenseType.id, patch });
            toast.success("Expense type defaults updated");
            setEditingExpenseType(null);
          }}
        />
      )}
    </div>
  );
}

function ExpenseTypeConfigDialog({
  row,
  onClose,
  onSave,
}: {
  row: ExpenseTypeRow;
  onClose: () => void;
  onSave: (patch: {
    itr_head: string;
    default_gst_rate: number;
    default_itc_eligible: boolean;
    is_capex_default: boolean;
  }) => Promise<void>;
}) {
  const [itrHead, setItrHead] = useState<string>(row.itr_head || "Other Operating Expenses");
  const [gstRate, setGstRate] = useState<number>(Number(row.default_gst_rate ?? 0));
  const [itcEligible, setItcEligible] = useState<boolean>(Boolean(row.default_itc_eligible));
  const [isCapex, setIsCapex] = useState<boolean>(Boolean(row.is_capex_default));
  const [saving, setSaving] = useState(false);

  const headOptions = (ITR_EXPENSE_HEADS as readonly string[]).includes(itrHead)
    ? [...ITR_EXPENSE_HEADS]
    : [itrHead, ...ITR_EXPENSE_HEADS];

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Tax &amp; ITR Defaults · {row.name}</DialogTitle>
          <DialogDescription>
            Defaults pre-filled when importing or recording expenses under this category.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-xs py-1">
          <label className="block space-y-1">
            <span className="text-muted-foreground">Default ITR Head</span>
            <select
              value={itrHead}
              onChange={(e) => {
                setItrHead(e.target.value);
                if (e.target.value === "Capital Expenditure (Capex)") setIsCapex(true);
              }}
              className={inputCls}
            >
              {headOptions.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-muted-foreground">Default GST Rate (%)</span>
            <select
              value={String(gstRate)}
              onChange={(e) => setGstRate(Number(e.target.value))}
              className={inputCls}
            >
              {[0, 5, 12, 18, 28].map((r) => (
                <option key={r} value={String(r)}>
                  {r}%
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center justify-between py-1">
            <span>Default ITC Eligible</span>
            <Switch checked={itcEligible} onCheckedChange={setItcEligible} />
          </div>
          <div className="flex items-center justify-between py-1">
            <span>Is Capex Default</span>
            <Switch checked={isCapex} onCheckedChange={setIsCapex} />
          </div>
        </div>
        <DialogFooter>
          <button type="button" onClick={onClose} className="px-3 py-2 text-xs">
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onSave({
                  itr_head: itrHead,
                  default_gst_rate: gstRate,
                  default_itc_eligible: itcEligible,
                  is_capex_default: isCapex,
                });
              } finally {
                setSaving(false);
              }
            }}
            className="inline-flex items-center gap-1.5 gold-gradient text-charcoal rounded-md px-4 py-2 text-xs font-medium disabled:opacity-60"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save Defaults
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PaymentSettingsEditor() {
  const qc = useQueryClient();
  const propertyId = useActivePropertyId();
  const { data, isLoading } = useQuery({
    queryKey: ["app-settings", "payment_settings", propertyId],
    queryFn: () => getPaymentSettings(propertyId),
  });
  const [draftState, setDraftState] = useState<{ propertyId: string; values: PaymentSettings; dirty: boolean }>({
    propertyId,
    values: DEFAULT_PAYMENT_SETTINGS,
    dirty: false,
  });
  useEffect(() => { if (data) setDraftState({ propertyId, values: data, dirty: false }); }, [data, propertyId]);
  const draft = draftState.propertyId === propertyId ? draftState.values : DEFAULT_PAYMENT_SETTINGS;
  const dirty = draftState.propertyId === propertyId && draftState.dirty;
  const saveMut = useMutation({
    mutationFn: () => {
      if (draftState.propertyId !== propertyId) throw new Error("Settings not loaded");
      return setPaymentSettings(draft, propertyId);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["app-settings", "payment_settings"] });
      setDraftState((s) => ({ ...s, dirty: false }));
      toast.success("Payment settings saved");
    },
    onError: (e: any) => toast.error(e.message ?? "Save failed"),
  });
  const update = (patch: Partial<PaymentSettings>) =>
    setDraftState((s) => ({ propertyId, values: { ...(s.propertyId === propertyId ? s.values : DEFAULT_PAYMENT_SETTINGS), ...patch }, dirty: true }));

  if (isLoading || draftState.propertyId !== propertyId) return <div className="luxe-card rounded-xl p-6 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>;

  return (
    <div className="luxe-card rounded-xl p-5 space-y-4">
      <div>
        <h4 className="font-display text-lg">Payment Settings</h4>
        <p className="text-xs text-muted-foreground">Default payment options applied to every new booking. Can be overridden per booking.</p>
      </div>
      <div className="space-y-3">
        <ToggleRow label="Allow Full Payment" checked={draft.allow_full_payment} onChange={(v) => update({ allow_full_payment: v })} />
        <ToggleRow label="Allow Part Payment" checked={draft.allow_part_payment} onChange={(v) => update({ allow_part_payment: v })} />
        <div className="flex items-center justify-between gap-3 py-1">
          <div>
            <div className="text-sm">Default Part Payment Percentage</div>
            <div className="text-[11px] text-muted-foreground">Used when guest opens the payment link.</div>
          </div>
          <div className="flex items-center gap-1">
            <input
              type="text" inputMode="numeric" pattern="[0-9]*"
              value={draft.default_part_percent === 0 ? "" : String(draft.default_part_percent)}
              onChange={(e) => {
                const raw = e.target.value.replace(/[^0-9]/g, "");
                if (raw === "") { update({ default_part_percent: 0 }); return; }
                update({ default_part_percent: Math.min(100, Number(raw)) });
              }}
              onBlur={(e) => { if (!e.target.value) update({ default_part_percent: 1 }); }}
              className="w-20 bg-input/60 border border-border rounded-md px-2 py-1.5 text-sm text-right"
            />
            <span className="text-sm text-muted-foreground">%</span>
          </div>
        </div>
        <ToggleRow label="Allow Pay At Hotel" checked={draft.allow_pay_at_hotel} onChange={(v) => update({ allow_pay_at_hotel: v })} />
      </div>
      <div className="flex justify-end">
        <button onClick={() => saveMut.mutate()} disabled={!dirty || saveMut.isPending}
          className="gold-gradient text-charcoal text-sm font-medium px-4 py-2 rounded-md disabled:opacity-50 inline-flex items-center gap-2">
          {saveMut.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
          Save Settings
        </button>
      </div>
    </div>
  );
}

function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
      <span className="text-sm">{label}</span>
      <input type="checkbox" className="h-4 w-4 accent-gold" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/**
 * ChargeCatalogPanel — Finance tab entry that surfaces Charge Catalog
 * inline as a proper master (UAT-028). The full CRUD editor already lives
 * at /operations/charge-catalog; we render a compact preview + deep-link
 * primary action so admins land in a single Master Data hub instead of
 * chasing a separate route.
 */
function ChargeCatalogPanel() {
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["charge-catalog", "active"],
    queryFn: async () => {
      const { listChargeCatalog } = await import("@/lib/charge-catalog-api");
      return listChargeCatalog({ activeOnly: false });
    },
  });
  return (
    <div className="luxe-card rounded-xl p-4 md:p-5 space-y-4">
      <div className="flex items-baseline justify-between gap-2 flex-wrap">
        <div>
          <h3 className="font-display text-lg md:text-xl">Charge Catalog</h3>
          <p className="text-xs text-muted-foreground">
            Master list of chargeable items surfaced in the In-house Charges dialog.
          </p>
        </div>
        <Link to="/operations/charge-catalog" className="text-xs text-gold hover:underline inline-flex items-center gap-1">
          Open Full Editor <ChevronRight className="h-3.5 w-3.5" />
        </Link>
      </div>
      {isLoading ? (
        <div className="p-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>
      ) : rows.length === 0 ? (
        <div className="p-6 text-center text-xs text-muted-foreground">No catalog entries yet.</div>
      ) : (
        <div className="rounded-md border border-border divide-y divide-border max-h-80 overflow-y-auto">
          {rows.map((r: any) => (
            <div key={r.id} className="px-3 py-2 flex items-center justify-between text-sm">
              <span className={cn(!r.active && "text-muted-foreground line-through")}>{r.label}</span>
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                {r.active ? "Active" : "Inactive"}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

