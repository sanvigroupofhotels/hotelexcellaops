import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Clock, Moon, Plus, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { PermissionGate } from "@/components/permission-gate";
import { useUserRole } from "@/hooks/use-role";
import { resolveConcretePropertyId, useProperty } from "@/context/property-context";
import { getPropertyDisplayName } from "@/lib/property-domain";
import {
  listStaffShifts,
  createStaffShift,
  updateStaffShift,
  deleteStaffShift,
  listStaffHr,
  updateStaffHr,
  type StaffShiftRow,
  type LateFineType,
} from "@/lib/staff-hr-api";

export const Route = createFileRoute("/_authenticated/staff-management/shifts")({
  component: () => (
    <PermissionGate permission="staff.attendance">
      <ShiftsRosterPage />
    </PermissionGate>
  ),
});

const inputCls =
  "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40";
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

type ShiftForm = {
  property_id: string;
  name: string;
  code: string;
  start_time: string;
  end_time: string;
  is_overnight: boolean;
  grace_minutes: number;
  half_day_threshold_minutes: number;
  late_fine_type: LateFineType;
  late_fine_amount: number;
  overtime_multiplier: number;
  overtime_grace_minutes: number;
  active: boolean;
};

const emptyShift: ShiftForm = {
  property_id: "hotel-excella",
  name: "",
  code: "",
  start_time: "09:00",
  end_time: "18:00",
  is_overnight: false,
  grace_minutes: 15,
  half_day_threshold_minutes: 240,
  late_fine_type: "per_occurrence",
  late_fine_amount: 0,
  overtime_multiplier: 1.5,
  overtime_grace_minutes: 30,
  active: true,
};

function ShiftsRosterPage() {
  const qc = useQueryClient();
  const { isAdmin } = useUserRole();
  const { activePropertyId, isAllPropertiesMode, properties } = useProperty();

  const { data: shifts = [] } = useQuery({
    queryKey: ["staff-shifts", activePropertyId],
    queryFn: () => listStaffShifts({ propertyId: activePropertyId }),
  });

  const { data: staff = [] } = useQuery({
    queryKey: ["staff-hr-active", activePropertyId],
    queryFn: () => listStaffHr(true, activePropertyId),
  });

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<StaffShiftRow | null>(null);
  const [form, setForm] = useState<ShiftForm>(emptyShift);

  function openNew() {
    setEditing(null);
    setForm({ ...emptyShift, property_id: resolveConcretePropertyId(activePropertyId) });
    setOpen(true);
  }

  function openEdit(s: StaffShiftRow) {
    setEditing(s);
    setForm({
      property_id: s.property_id,
      name: s.name,
      code: s.code ?? "",
      start_time: s.start_time.slice(0, 5),
      end_time: s.end_time.slice(0, 5),
      is_overnight: s.is_overnight,
      grace_minutes: s.grace_minutes,
      half_day_threshold_minutes: s.half_day_threshold_minutes,
      late_fine_type: s.late_fine_type,
      late_fine_amount: Number(s.late_fine_amount ?? 0),
      overtime_multiplier: Number(s.overtime_multiplier ?? 1.5),
      overtime_grace_minutes: s.overtime_grace_minutes ?? 30,
      active: s.active,
    });
    setOpen(true);
  }

  const saveShift = useMutation({
    mutationFn: async () => {
      if (!form.name.trim()) throw new Error("Shift name is required");
      const payload: any = {
        property_id: resolveConcretePropertyId(form.property_id),
        name: form.name.trim(),
        code: form.code.trim() || null,
        start_time: form.start_time.length === 5 ? `${form.start_time}:00` : form.start_time,
        end_time: form.end_time.length === 5 ? `${form.end_time}:00` : form.end_time,
        is_overnight: form.is_overnight || form.end_time <= form.start_time,
        grace_minutes: Math.max(0, Number(form.grace_minutes) || 0),
        half_day_threshold_minutes: Math.max(60, Number(form.half_day_threshold_minutes) || 240),
        late_fine_type: form.late_fine_type,
        late_fine_amount: Math.max(0, Number(form.late_fine_amount) || 0),
        overtime_multiplier: Math.max(1, Number(form.overtime_multiplier) || 1.5),
        overtime_grace_minutes: Math.max(0, Number(form.overtime_grace_minutes) || 30),
        active: form.active,
      };
      if (editing) await updateStaffShift(editing.id, payload);
      else await createStaffShift(payload);
    },
    onSuccess: () => {
      toast.success(editing ? "Shift updated" : "Shift created");
      qc.invalidateQueries({ queryKey: ["staff-shifts"] });
      setOpen(false);
    },
    onError: (e: any) => toast.error(e.message ?? "Failed to save shift"),
  });

  const removeShift = useMutation({
    mutationFn: deleteStaffShift,
    onSuccess: () => {
      toast.success("Shift deleted");
      qc.invalidateQueries({ queryKey: ["staff-shifts"] });
    },
    onError: (e: any) => toast.error(e.message ?? "Cannot delete shift"),
  });

  const assignShift = useMutation({
    mutationFn: async ({ staffId, shiftId }: { staffId: string; shiftId: string | null }) => {
      await updateStaffHr(staffId, { default_shift_id: shiftId });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["staff-hr"] });
      qc.invalidateQueries({ queryKey: ["staff-hr-active"] });
      toast.success("Assigned shift updated");
    },
    onError: (e: any) => toast.error(e.message ?? "Failed to assign shift"),
  });

  const toggleWeekOffDay = useMutation({
    mutationFn: async ({ staffRow, dayIdx }: { staffRow: any; dayIdx: number }) => {
      const curr: number[] = Array.isArray(staffRow.weekly_off_days) ? staffRow.weekly_off_days : [0];
      const next = curr.includes(dayIdx) ? curr.filter((d) => d !== dayIdx) : [...curr, dayIdx].sort();
      await updateStaffHr(staffRow.id, { weekly_off_days: next });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["staff-hr"] });
      qc.invalidateQueries({ queryKey: ["staff-hr-active"] });
    },
    onError: (e: any) => toast.error(e.message ?? "Failed to update week off"),
  });

  return (
    <div className="min-h-screen">
      <Topbar title="Shifts & Roster" subtitle="Configure 24×7 hotel shifts, late fines, overtime rules & weekly offs" />
      <main className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <Clock className="h-5 w-5 text-gold" />
            <h2 className="font-display text-xl">Shift Templates</h2>
          </div>
          {isAdmin && (
            <Button onClick={openNew}>
              <Plus className="h-4 w-4" /> Add Shift
            </Button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {shifts.length === 0 && (
            <div className="col-span-full luxe-card rounded-xl p-6 text-center text-sm text-muted-foreground">
              No shifts configured yet. Add Morning, Evening, or Night Audit shifts.
            </div>
          )}
          {shifts.map((s) => (
            <div key={s.id} className="luxe-card rounded-xl p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-display text-base">{s.name}</span>
                    {s.is_overnight && (
                      <span className="inline-flex items-center gap-1 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 px-1.5 py-0.5 text-[10px]">
                        <Moon className="h-3 w-3" /> Overnight
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground font-mono mt-0.5">
                    {s.start_time.slice(0, 5)} → {s.end_time.slice(0, 5)}
                    {isAllPropertiesMode && ` · ${getPropertyDisplayName(s.property_id)}`}
                  </div>
                </div>
                {isAdmin && (
                  <div className="flex gap-1">
                    <Button variant="ghost" size="icon" onClick={() => openEdit(s)}>
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button variant="ghost" size="icon" onClick={() => removeShift.mutate(s.id)}>
                      <Trash2 className="h-3.5 w-3.5 text-red-400" />
                    </Button>
                  </div>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground border-t border-border/50 pt-2">
                <div>Grace: <b className="text-foreground">{s.grace_minutes} min</b></div>
                <div>OT Rate: <b className="text-foreground">{s.overtime_multiplier}×</b></div>
                <div>Half-Day &lt; <b className="text-foreground">{Math.round(s.half_day_threshold_minutes / 60)}h</b></div>
                <div>
                  Late Fine:{" "}
                  <b className="text-foreground">
                    {s.late_fine_type === "none" || !s.late_fine_amount
                      ? "None"
                      : `₹${s.late_fine_amount}${s.late_fine_type === "per_minute" ? "/min" : "/late"}`}
                  </b>
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="space-y-3">
          <h2 className="font-display text-xl">Staff Shift & Week-Off Roster</h2>
          <div className="rounded-md border border-border overflow-x-auto bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead>Default Shift</TableHead>
                  <TableHead>Weekly Off Days</TableHead>
                  <TableHead className="text-center">Alt Sat (2nd/4th)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {staff.length === 0 && (
                  <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground py-6">No active staff</TableCell></TableRow>
                )}
                {staff.map((st) => {
                  const propShifts = shifts.filter((sh) => sh.property_id === (st.property_id ?? "hotel-excella") && sh.active);
                  const offs = Array.isArray(st.weekly_off_days) ? st.weekly_off_days : [0];
                  return (
                    <TableRow key={st.id}>
                      <TableCell>
                        <div className="font-medium">{st.name}</div>
                        <div className="text-[11px] text-muted-foreground">{st.designation ?? st.department ?? "Staff"}</div>
                      </TableCell>
                      <TableCell>
                        <select
                          disabled={!isAdmin}
                          className="bg-input/60 border border-border rounded px-2 py-1 text-xs"
                          value={st.default_shift_id ?? ""}
                          onChange={(e) => assignShift.mutate({ staffId: st.id, shiftId: e.target.value || null })}
                        >
                          <option value="">Unassigned (8h default)</option>
                          {propShifts.map((sh) => (
                            <option key={sh.id} value={sh.id}>
                              {sh.name} ({sh.start_time.slice(0, 5)}–{sh.end_time.slice(0, 5)})
                            </option>
                          ))}
                        </select>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {WEEKDAYS.map((lbl, idx) => {
                            const active = offs.includes(idx);
                            return (
                              <button
                                key={lbl}
                                disabled={!isAdmin}
                                onClick={() => toggleWeekOffDay.mutate({ staffRow: st, dayIdx: idx })}
                                className={
                                  "px-2 py-0.5 rounded text-[11px] border transition " +
                                  (active
                                    ? "bg-gold/20 border-gold/40 text-gold font-medium"
                                    : "border-border text-muted-foreground hover:text-foreground")
                                }
                              >
                                {lbl}
                              </button>
                            );
                          })}
                        </div>
                      </TableCell>
                      <TableCell className="text-center">
                        <Switch
                          disabled={!isAdmin}
                          checked={!!st.alternate_week_off}
                          onCheckedChange={(v) => updateStaffHr(st.id, { alternate_week_off: v }).then(() => qc.invalidateQueries({ queryKey: ["staff-hr-active"] }))}
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </div>
      </main>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Shift" : "Create Shift"}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            {(isAllPropertiesMode || !editing) && properties.length > 0 && (
              <Field label="Property">
                <select className={inputCls} value={form.property_id} onChange={(e) => setForm({ ...form, property_id: e.target.value })}>
                  {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Field>
            )}
            <Field label="Shift Name *">
              <input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Night Audit" />
            </Field>
            <Field label="Short Code">
              <input className={inputCls} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="NGT" />
            </Field>
            <Field label="Start Time">
              <input type="time" className={inputCls} value={form.start_time} onChange={(e) => setForm({ ...form, start_time: e.target.value })} />
            </Field>
            <Field label="End Time">
              <input type="time" className={inputCls} value={form.end_time} onChange={(e) => setForm({ ...form, end_time: e.target.value })} />
            </Field>
            <Field label="Grace Minutes">
              <input type="number" className={inputCls} value={form.grace_minutes} onChange={(e) => setForm({ ...form, grace_minutes: Number(e.target.value) || 0 })} />
            </Field>
            <Field label="Half-Day Min Threshold (mins)">
              <input type="number" className={inputCls} value={form.half_day_threshold_minutes} onChange={(e) => setForm({ ...form, half_day_threshold_minutes: Number(e.target.value) || 240 })} />
            </Field>
            <Field label="Late Fine Rule">
              <select className={inputCls} value={form.late_fine_type} onChange={(e) => setForm({ ...form, late_fine_type: e.target.value as LateFineType })}>
                <option value="none">No Late Fine</option>
                <option value="per_occurrence">Flat per Late Day (₹)</option>
                <option value="per_minute">Per Late Minute (₹)</option>
              </select>
            </Field>
            <Field label="Late Fine Amount (₹)">
              <input type="number" className={inputCls} value={form.late_fine_amount} onChange={(e) => setForm({ ...form, late_fine_amount: Number(e.target.value) || 0 })} />
            </Field>
            <Field label="Overtime Multiplier (e.g. 1.5)">
              <input type="number" step="0.1" className={inputCls} value={form.overtime_multiplier} onChange={(e) => setForm({ ...form, overtime_multiplier: Number(e.target.value) || 1.5 })} />
            </Field>
            <Field label="OT Grace (mins)">
              <input type="number" className={inputCls} value={form.overtime_grace_minutes} onChange={(e) => setForm({ ...form, overtime_grace_minutes: Number(e.target.value) || 30 })} />
            </Field>
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <Switch checked={form.is_overnight} onCheckedChange={(v) => setForm({ ...form, is_overnight: v })} />
              Overnight shift (crosses midnight)
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => saveShift.mutate()} disabled={saveShift.isPending}>
              {saveShift.isPending ? "Saving..." : "Save Shift"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      {children}
    </div>
  );
}
