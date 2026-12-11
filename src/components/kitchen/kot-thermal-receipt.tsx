import { useEffect } from "react";
import { createPortal } from "react-dom";
import type { KitchenKotWithItems } from "@/lib/food-ordering-api";
import { FOOD_SAC_CODE } from "@/lib/food-ordering-core";

export type ThermalPaperWidth = "80mm" | "58mm";
export type KotPrintCopyType = "vendor" | "hotel";

export interface KotThermalPrintPayload {
  kot: KitchenKotWithItems;
  hotelName: string;
  paperWidth: ThermalPaperWidth;
  copyType: KotPrintCopyType;
  foodTaxRate?: number;
}

export const KOT_PAPER_WIDTH_STORAGE_KEY = "heos:kot-paper-width";

export function readPreferredThermalWidth(): ThermalPaperWidth {
  if (typeof window === "undefined") return "80mm";
  try {
    const raw = window.localStorage.getItem(KOT_PAPER_WIDTH_STORAGE_KEY);
    return raw === "58mm" ? "58mm" : "80mm";
  } catch {
    return "80mm";
  }
}

export function savePreferredThermalWidth(width: ThermalPaperWidth): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(KOT_PAPER_WIDTH_STORAGE_KEY, width);
  } catch {
    // ignore storage limits
  }
}

function formatReceiptInr(n: number): string {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

/**
 * Pure thermal KOT layout formatter so tests can verify copy privacy & width settings
 * without requiring a live browser print dialog.
 */
export function buildThermalKotReceiptModel(payload: KotThermalPrintPayload) {
  const { kot, hotelName, paperWidth, copyType } = payload;
  const isThirdParty = kot.kitchen?.kitchen_type === "third_party";
  const showVendorPrices = copyType === "vendor" && isThirdParty;
  const showHotelTotals = copyType === "hotel";
  const taxRate = payload.foodTaxRate ?? 0.05;
  const estimatedTax = Math.round((Number(kot.guest_subtotal) || 0) * taxRate);

  return {
    paperWidth,
    contentWidthMm: paperWidth === "58mm" ? 48 : 72,
    copyLabel: copyType === "vendor" ? "KITCHEN COPY (KOT)" : "HOTEL / BILLING COPY",
    hotelName,
    kitchenName: kot.kitchen?.name || "Kitchen",
    kotReference: kot.kot_reference,
    orderReference: kot.order_reference,
    roomLabel: kot.room_number?.trim() ? `Room ${kot.room_number.trim()}` : "Walk-In / Dining",
    guestName: kot.guest_name,
    orderTime: new Date(kot.created_at).toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }),
    orderNotes: kot.order_notes?.trim() || null,
    items: kot.items.map((it) => ({
      quantity: it.quantity,
      name: it.item_name,
      notes: it.notes?.trim() || null,
      amount: showHotelTotals
        ? it.guest_line_total
        : showVendorPrices
          ? it.vendor_line_total
          : null,
    })),
    showVendorPrices,
    showHotelTotals,
    vendorTotal: showVendorPrices ? Number(kot.vendor_total || 0) : null,
    hotelSubtotal: showHotelTotals ? Number(kot.guest_subtotal || 0) : null,
    hotelTax: showHotelTotals ? estimatedTax : null,
    hotelTotal: showHotelTotals ? Number(kot.guest_subtotal || 0) + estimatedTax : null,
  };
}

/**
 * Portal-rendered 58mm / 80mm thermal receipt sheet that invokes `window.print()`
 * while isolating page print rules via `body.printing-kot`.
 */
export function KotThermalPrintPortal({
  payload,
  onDone,
}: {
  payload: KotThermalPrintPayload | null;
  onDone: () => void;
}) {
  useEffect(() => {
    if (!payload || typeof window === "undefined") return;
    document.body.classList.add("printing-kot");

    const cleanup = () => {
      document.body.classList.remove("printing-kot");
      onDone();
    };
    window.addEventListener("afterprint", cleanup, { once: true });

    const t = window.setTimeout(() => {
      window.print();
    }, 60);

    return () => {
      window.clearTimeout(t);
      window.removeEventListener("afterprint", cleanup);
      document.body.classList.remove("printing-kot");
    };
  }, [payload, onDone]);

  if (!payload || typeof document === "undefined") return null;
  const model = buildThermalKotReceiptModel(payload);
  const pageSizeRule = `@page { size: ${model.paperWidth} auto; margin: 2mm; }`;

  return createPortal(
    <div
      className="kot-print-portal hidden print:block"
      aria-hidden="true"
    >
      <style>{pageSizeRule}</style>
      <div
        style={{
          width: `${model.contentWidthMm}mm`,
          fontFamily: "'Courier New', Courier, monospace",
          fontSize: model.paperWidth === "58mm" ? "11px" : "12px",
          lineHeight: 1.35,
          color: "#000",
          background: "#fff",
          padding: "2mm 0",
        }}
      >
        <div style={{ textAlign: "center", borderBottom: "1px dashed #000", paddingBottom: "4px", marginBottom: "6px" }}>
          <div style={{ fontWeight: 700, fontSize: model.paperWidth === "58mm" ? "12px" : "14px", textTransform: "uppercase" }}>
            {model.hotelName}
          </div>
          <div style={{ fontWeight: 700, fontSize: "11px" }}>{model.copyLabel}</div>
          <div style={{ fontSize: "10px" }}>{model.kitchenName}</div>
        </div>

        <div style={{ marginBottom: "6px", borderBottom: "1px dashed #000", paddingBottom: "4px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
            <span>KOT: {model.kotReference}</span>
            <span>{model.roomLabel}</span>
          </div>
          <div>Order: #{model.orderReference}</div>
          <div>Guest: {model.guestName}</div>
          <div>Time: {model.orderTime}</div>
        </div>

        <div style={{ marginBottom: "6px", borderBottom: "1px dashed #000", paddingBottom: "4px" }}>
          {model.items.map((it, idx) => (
            <div key={idx} style={{ marginBottom: "4px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: "4px", fontWeight: 700 }}>
                <span>
                  {it.quantity} x {it.name}
                </span>
                {it.amount != null && <span>{formatReceiptInr(it.amount)}</span>}
              </div>
              {it.notes && (
                <div style={{ paddingLeft: "10px", fontSize: "10px", fontStyle: "italic" }}>
                  Note: {it.notes}
                </div>
              )}
            </div>
          ))}
        </div>

        {model.orderNotes && (
          <div style={{ marginBottom: "6px", borderBottom: "1px dashed #000", paddingBottom: "4px", fontWeight: 700 }}>
            SPL NOTE: {model.orderNotes}
          </div>
        )}

        {model.showVendorPrices && model.vendorTotal != null && (
          <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, marginBottom: "6px" }}>
            <span>VENDOR PAYABLE</span>
            <span>{formatReceiptInr(model.vendorTotal)}</span>
          </div>
        )}

        {model.showHotelTotals && model.hotelTotal != null && (
          <div style={{ marginBottom: "6px" }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Subtotal</span>
              <span>{formatReceiptInr(model.hotelSubtotal ?? 0)}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Food GST (SAC {FOOD_SAC_CODE})</span>
              <span>{formatReceiptInr(model.hotelTax ?? 0)}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, borderTop: "1px dashed #000", paddingTop: "3px", marginTop: "3px" }}>
              <span>GRAND TOTAL</span>
              <span>{formatReceiptInr(model.hotelTotal)}</span>
            </div>
          </div>
        )}

        <div style={{ textAlign: "center", fontSize: "10px", marginTop: "8px" }}>
          --- THANK YOU ---
        </div>
      </div>
    </div>,
    document.body,
  );
}
