import { useState } from "react";
import { ChevronDown, ChevronUp, Pencil, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatGuestParty, type PricingBreakdown } from "@/lib/pricing";

/**
 * Shared collapsible Pricing Summary used across Quote/Booking forms,
 * Booking Preview, Confirmations, and Invoices.
 *
 * Collapsed: shows only the Final Amount.
 * Expanded: Main Stay Charges → Additional Stay Charges (itemised) → Subtotal
 *           → Discount → Taxable → Tax → Final.
 *
 * When `editable` is set (admin/manager only), the Final Amount becomes
 * editable and a "Taxes Included" switch appears. Override is persisted by
 * the parent via `onOverrideChange` + `onTaxesIncludedChange`.
 */
export function PricingBreakdownCard({
  roomCharges: _roomCharges,
  extraCharges: _extraCharges,
  pricing,
  defaultOpen = true,
  title = "Pricing Summary",
  className,
  nights,
  guests,
  party,
  editable = false,
  overrideValue,
  onOverrideChange,
  onTaxesIncludedChange,
  inHouseCharges = [],
}: {
  /** Legacy prop — kept for backwards compatibility but no longer rendered separately. */
  roomCharges?: number;
  /** Legacy prop — kept for backwards compatibility but no longer rendered separately. */
  extraCharges?: number;
  pricing: PricingBreakdown;
  defaultOpen?: boolean;
  title?: string;
  className?: string;
  nights?: number;
  guests?: number;
  party?: { adults?: number | null; children?: number | null; guests?: number | null };
  /** When true, render override controls (admin/manager only). */
  editable?: boolean;
  /** Current persisted override (null = no override). */
  overrideValue?: number | null;
  onOverrideChange?: (v: number | null) => void;
  onTaxesIncludedChange?: (v: boolean) => void;
  /** Optional itemized in-house folio charges (e.g. Food, Laundry, Extra Bed). */
  inHouseCharges?: Array<{
    id?: string;
    category: string;
    other_description?: string | null;
    quantity?: number | null;
    amount: number;
  }>;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string>("");
  const chargesTotal = inHouseCharges.reduce((s, c) => s + (Number(c.amount) || 0), 0);
  return (
    <div className={cn("luxe-card rounded-xl p-5", className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between mb-2"
        aria-expanded={open}
      >
        <h4 className="font-display text-lg">{title}</h4>
        <span className="text-xs text-muted-foreground inline-flex items-center gap-1">
          {open ? "Hide" : "Show"} breakdown
          {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </span>
      </button>

      {open && (
        <div className="space-y-3 mb-3">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">
              Main Stay Charges{nights ? ` · ${nights}N` : ""}{party || guests ? ` · ${formatGuestParty(party ?? { guests: guests ?? 0 })}` : ""}
            </div>
            <Row label="Room Charges" value={pricing.mainStayCharges} />
          </div>

          {pricing.additionalStayCharges > 0 && (
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Additional Stay Charges</div>
              {pricing.additionalLineItems.map((li) => (
                <Row
                  key={li.label}
                  label={
                    li.discount && li.discount > 0 && li.standardValue
                      ? `${li.label} (Std ₹${li.standardValue.toLocaleString("en-IN")} − ₹${li.discount.toLocaleString("en-IN")})`
                      : li.label
                  }
                  value={li.value}
                />
              ))}
            </div>
          )}

          {inHouseCharges.length > 0 && chargesTotal > 0 && (
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">
                In-House Charges <span className="normal-case text-muted-foreground/70">(tax incl.)</span>
              </div>
              {inHouseCharges.map((c, idx) => (
                <Row
                  key={c.id ?? `${c.category}-${idx}`}
                  label={`${c.category}${c.category === "Other" && c.other_description ? ` · ${c.other_description}` : ""}${Number(c.quantity ?? 1) !== 1 ? ` × ${Number(c.quantity)}` : ""}`}
                  value={Number(c.amount) || 0}
                />
              ))}
            </div>
          )}

          <div className="pt-1 border-t border-border/60 space-y-0.5">
            <Row label="Subtotal" value={pricing.itemsTotal + chargesTotal} />
            {pricing.discount > 0 && <Row label="Discount" value={-pricing.discount} percent={pricing.discountPercent} />}
            <Row label="Taxable Amount" value={pricing.subtotal} />
            <Row label={`Tax (${Math.round(pricing.taxRate * 100)}%)`} value={pricing.taxes} />
          </div>
        </div>
      )}

      <div className="luxe-divider my-2" />
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium flex items-center gap-1.5">
          Final Booking Amount
          {pricing.overrideApplied && (
            <span className="rounded-sm bg-gold-soft border border-gold/40 text-gold text-[9px] uppercase tracking-wider px-1.5 py-0.5">Override</span>
          )}
        </span>
        {editing ? (
          <div className="flex items-center gap-1.5">
            <span className="text-sm">₹</span>
            <input
              type="text"
              inputMode="decimal"
              pattern="[0-9]*[.]?[0-9]*"
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1"))}
              onBlur={() => {
                const n = Number(draft);
                if (draft.trim() === "" || !Number.isFinite(n)) {
                  onOverrideChange?.(null);
                } else {
                  onOverrideChange?.(Math.max(0, n));
                }
                setEditing(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                if (e.key === "Escape") { setDraft(""); setEditing(false); }
              }}
              className="w-32 bg-input/60 border border-gold/40 rounded-md px-2 py-1 text-right text-lg font-display tabular-nums focus:outline-none focus:ring-2 focus:ring-gold/40"
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => { if (editable) { setDraft(String(pricing.total)); setEditing(true); } }}
            className={cn("font-display text-2xl gold-text-gradient tabular-nums inline-flex items-center gap-1.5", editable && "hover:opacity-80 cursor-text")}
            title={editable ? "Click to edit total" : undefined}
          >
            ₹{(pricing.total + chargesTotal).toLocaleString("en-IN")}
            {editable && <Pencil className="h-3.5 w-3.5 opacity-50" />}
          </button>
        )}
      </div>

      {pricing.securityDeposit > 0 && (
        <div className="mt-2 pt-2 border-t border-border/60 space-y-1">
          <Row label="Refundable Security Deposit (0% GST)" value={pricing.securityDeposit} />
          <div className="flex items-baseline justify-between gap-2 pt-0.5">
            <span className="text-sm font-medium text-foreground">Grand Total Payable</span>
            <span className="font-display text-xl text-gold tabular-nums">
              ₹{pricing.grandTotal.toLocaleString("en-IN")}
            </span>
          </div>
        </div>
      )}

      {editable && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 accent-gold"
              checked={pricing.taxesIncluded}
              onChange={(e) => onTaxesIncludedChange?.(e.target.checked)}
            />
            <span>Taxes Included in Total</span>
          </label>
          {pricing.overrideApplied && (
            <button
              type="button"
              onClick={() => { onOverrideChange?.(null); setDraft(""); }}
              className="inline-flex items-center gap-1 text-gold hover:underline"
            >
              <RotateCcw className="h-3 w-3" /> Reset to computed
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function PaymentSummaryCard({
  total,
  paid,
  balance,
  className,
}: {
  total: number;
  paid: number;
  balance: number;
  className?: string;
}) {
  return (
    <div className={cn("luxe-card rounded-xl p-5", className)}>
      <h4 className="font-display text-lg mb-3">Payment Summary</h4>
      <Row label="Total Booking Amount" value={total} />
      <Row label="Amount Paid" value={-Math.abs(paid)} mute={!paid} />
      <div className="luxe-divider my-2" />
      <div className="flex items-baseline justify-between">
        <span className="text-sm font-medium">Balance Due</span>
        <span className="font-display text-xl text-gold">
          ₹{balance.toLocaleString("en-IN")}
        </span>
      </div>
    </div>
  );
}

function Row({ label, value, mute, percent }: { label: string; value: number; mute?: boolean; percent?: number }) {
  return (
    <div className={cn("flex items-center justify-between py-1 text-sm", mute && "text-muted-foreground/60")}>
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("tabular-nums", value < 0 && "text-success")}>
        {value === 0 ? "—" : `${value < 0 ? "-" : ""}₹${Math.abs(value).toLocaleString("en-IN")}`}
        {percent !== undefined && ` (${percent}%)`}
      </span>
    </div>
  );
}

/**
 * Sticky pricing footer for mobile (Booking new/edit). Always renders the
 * collapsible PricingBreakdownCard above the primary action button(s).
 */
export function StickyPricingFooter({
  pricing,
  actions,
  className,
  editable,
  overrideValue,
  onOverrideChange,
  onTaxesIncludedChange,
}: {
  pricing: PricingBreakdown;
  actions?: React.ReactNode;
  className?: string;
  editable?: boolean;
  overrideValue?: number | null;
  onOverrideChange?: (v: number | null) => void;
  onTaxesIncludedChange?: (v: boolean) => void;
}) {
  return (
    <div
      className={cn(
        "fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 backdrop-blur shadow-lg lg:hidden",
        className,
      )}
    >
      <div className="max-w-[1400px] mx-auto p-3 space-y-2">
        <PricingBreakdownCard
          pricing={pricing}
          defaultOpen={false}
          className="!p-3"
          editable={editable}
          overrideValue={overrideValue}
          onOverrideChange={onOverrideChange}
          onTaxesIncludedChange={onTaxesIncludedChange}
        />
        {actions}
      </div>
    </div>
  );
}
