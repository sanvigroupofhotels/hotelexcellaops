import { createFileRoute, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  AlertTriangle,
  ArrowRightLeft,
  Camera,
  Check,
  ChefHat,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Pencil,
  Plus,
  Printer,
  QrCode,
  Search,
  Sparkles,
  Trash2,
  Upload,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Topbar } from "@/components/topbar";
import { useActivePropertyId, useProperty } from "@/context/property-context";
import { useAssignedKitchenId, useUserRole } from "@/hooks/use-role";
import { supabase } from "@/integrations/supabase/client";
import excellaMenuCsv from "@/data/excella-menu.csv?raw";
import { compressUploadImage } from "@/lib/compress-upload-image";
import { MAX_PDF_FILE_BYTES, renderPdfPagesToJpegs } from "@/lib/pdf-to-images";
import { extractMenuItemsFromFilesFn } from "@/lib/menu-photo-ocr.functions";
import {
  buildMenuPhotoReviewItems,
  classifyMenuUploadFile,
  dedupeExtractedMenuItems,
  normalizeMenuItemKey,
  toMenuItemUpsertPayload,
  type ExtractedMenuDietary,
  type ExtractedMenuItem,
  type MenuExtractFileInput,
  type MenuPhotoReviewItem,
} from "@/lib/menu-photo-ocr";
import {
  buildRoomFoodQrUrl,
  computeVendorLandedCost,
  exportMenuCsv,
  resolveMenuImageUrl,
  MEAL_SECTIONS,
  MEAL_SECTION_LABELS,
  resolveItemMealSection,
  suggestGuestPrice,
  validateKitchenServiceHours,
  validateKitchenWaGroupUrl,
  type KitchenRow,
  type KitchenServiceHours,
  type KitchenServiceSlot,
  type KitchenType,
  type MealSection,
  type MenuItemRow,
} from "@/lib/food-ordering-core";
import { getKitchenWaGroupUrl, setKitchenWaGroupUrl } from "@/lib/app-settings-api";
import { cloneMenuFromPropertyFn } from "@/lib/food-ordering.functions";
import { reassignMenuItemsKitchenFn } from "@/lib/menu-reassignment.functions";
import { saveDishWithOptionalReassignment } from "@/lib/menu-reassignment";
import { emitMenuPriceChangedAlert } from "@/lib/notification-engine";
import {
  approveMenuItemsBulk,
  deleteKitchen,
  deleteMenuItem,
  importMenuCsvToKitchen,
  listKitchens,
  listMenuItems,
  recalculateKitchenMenuMargins,
  toggleMenuItemStock,
  upsertKitchen,
  upsertMenuItem,
} from "@/lib/food-ordering-api";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/menu")({
  component: MenuMasterPage,
  head: () => ({ meta: [
    { title: "Menu Master — Sanvi Group HEOS" },
    { name: "description", content: "Manage hotel kitchen menus, availability and approved guest prices." },
    { property: "og:title", content: "Menu Master — Sanvi Group HEOS" },
    { property: "og:description", content: "Manage hotel kitchen menus, availability and approved guest prices." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
});

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

function MenuMasterPage() {
  const qc = useQueryClient();
  const propertyId = useActivePropertyId();
  const { properties, activeProperty } = useProperty();
  const { isAdmin, isKitchen, isLoading: roleLoading } = useUserRole();
  const { data: assignedKitchenId, isLoading: kitchenIdLoading } = useAssignedKitchenId();
  const searchParams = useSearch({ strict: false }) as { kitchen?: string; status?: string } | undefined;

  const [selectedPropertyId, setSelectedPropertyId] = useState<string>("");
  const effectivePropertyId =
    propertyId === "all" ? (selectedPropertyId || properties[0]?.id || "") : propertyId;
  const [selectedKitchenId, setSelectedKitchenId] = useState<string>(searchParams?.kitchen ?? "");
  const [search, setSearch] = useState("");
  const [catFilter, setCatFilter] = useState("All");
  const [pendingOnly, setPendingOnly] = useState(searchParams?.status === "pending");

  useEffect(() => {
    if (searchParams?.kitchen) setSelectedKitchenId(searchParams.kitchen);
    if (searchParams?.status === "pending") setPendingOnly(true);
  }, [searchParams?.kitchen, searchParams?.status]);

  const [kitchenModalOpen, setKitchenModalOpen] = useState(false);
  const [editingKitchen, setEditingKitchen] = useState<KitchenRow | null>(null);
  const [dishModalOpen, setDishModalOpen] = useState(false);
  const [editingDish, setEditingDish] = useState<MenuItemRow | null>(null);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [marginSyncOpen, setMarginSyncOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const extractFiles = useServerFn(extractMenuItemsFromFilesFn);
  const [photoExtracting, setPhotoExtracting] = useState(false);
  const [photoReviewItems, setPhotoReviewItems] = useState<MenuPhotoReviewItem[] | null>(null);
  const [extractProgressLabel, setExtractProgressLabel] = useState("Extracting…");

  const kitchenReady = !roleLoading && (!isKitchen || (!kitchenIdLoading && Boolean(assignedKitchenId)));
  const kitchensQ = useQuery({
    queryKey: ["kitchens", effectivePropertyId, isKitchen ? "vendor" : "staff"],
    queryFn: () => listKitchens(effectivePropertyId, { vendorSafe: isKitchen }),
    enabled: kitchenReady,
  });

  const kitchens = kitchensQ.data ?? [];
  const activeKitchenId =
    isKitchen && assignedKitchenId
      ? assignedKitchenId
      : selectedKitchenId && kitchens.some((k) => k.id === selectedKitchenId)
        ? selectedKitchenId
        : kitchens[0]?.id ?? "";

  useEffect(() => {
    if (!selectedKitchenId && kitchens.length > 0) {
      setSelectedKitchenId(kitchens[0].id);
    }
  }, [kitchens, selectedKitchenId]);

  const activeKitchen = useMemo(
    () => kitchens.find((k) => k.id === activeKitchenId) ?? null,
    [kitchens, activeKitchenId],
  );

  const itemsQ = useQuery({
    queryKey: ["menu-items", effectivePropertyId, activeKitchenId, isKitchen ? "vendor" : "staff"],
    queryFn: () =>
      listMenuItems({
        propertyId: effectivePropertyId,
        kitchenId: activeKitchenId || undefined,
        vendorSafe: isKitchen,
      }),
    enabled: Boolean(activeKitchenId) && kitchenReady,
  });

  const items = itemsQ.data ?? [];

  const pendingItems = useMemo(
    () => items.filter((it) => it.pricing_status === "pending_review" || it.guest_price == null),
    [items],
  );

  const categories = useMemo(() => {
    const set = new Set<string>();
    items.forEach((it) => set.add(it.category));
    return ["All", ...Array.from(set)];
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((it) => {
      if (pendingOnly && it.pricing_status !== "pending_review" && it.guest_price != null) return false;
      if (catFilter !== "All" && it.category !== catFilter) return false;
      if (q) {
        const hay = `${it.name} ${it.category} ${it.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, pendingOnly, catFilter, search]);

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ["menu-items"] });
    qc.invalidateQueries({ queryKey: ["kitchens"] });
    qc.invalidateQueries({ queryKey: ["public-food-menu"] });
  };

  const canReassignKitchen = isAdmin && !isKitchen;
  const reassignFn = useServerFn(reassignMenuItemsKitchenFn);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [moveModalOpen, setMoveModalOpen] = useState(false);

  useEffect(() => {
    setSelectedIds(new Set());
  }, [activeKitchenId, effectivePropertyId]);

  const otherKitchens = useMemo(
    () => kitchens.filter((k) => k.id !== activeKitchenId),
    [kitchens, activeKitchenId],
  );

  const selectedItems = useMemo(
    () => items.filter((it) => selectedIds.has(it.id)),
    [items, selectedIds],
  );

  const stockMut = useMutation({
    mutationFn: ({ id, next }: { id: string; next: boolean }) => toggleMenuItemStock(id, next),
    onSuccess: invalidateAll,
    onError: (e: any) => toast.error(e?.message || "Failed to update stock"),
  });

  const deleteDishMut = useMutation({
    mutationFn: (id: string) => deleteMenuItem(id),
    onSuccess: () => {
      invalidateAll();
      toast.success("Dish removed");
    },
    onError: (e: any) => toast.error(e?.message || "Could not delete dish"),
  });

  const importDefaultMut = useMutation({
    mutationFn: async () => {
      if (!activeKitchen) throw new Error("Create or select a kitchen first.");
      return importMenuCsvToKitchen({
        propertyId: effectivePropertyId,
        kitchen: activeKitchen,
        csvText: excellaMenuCsv,
        isThirdPartyUploader: isKitchen && activeKitchen.kitchen_type === "third_party",
      });
    },
    onSuccess: (res) => {
      invalidateAll();
      toast.success(`Imported ${res.imported} dishes from Excella default menu`);
    },
    onError: (e: any) => toast.error(e?.message || "CSV import failed"),
  });

  const cloneFromExcella = useServerFn(cloneMenuFromPropertyFn);
  const cloneExcellaMut = useMutation({
    mutationFn: async () => {
      if (!activeKitchen) throw new Error("Create or select a kitchen first.");
      return cloneFromExcella({
        data: {
          sourcePropertyId: "hotel-excella",
          targetPropertyId: effectivePropertyId,
          targetKitchenId: activeKitchen.id,
        },
      });
    },
    onSuccess: (res: any) => {
      invalidateAll();
      toast.success(`Copied ${res?.cloned ?? 0} dishes from Hotel Excella into ${activeKitchen?.name}`);
    },
    onError: (e: any) => toast.error(e?.message || "Could not copy menu from Hotel Excella"),
  });

  const bulkApproveMut = useMutation({
    mutationFn: async (marginPct: number) => {
      if (!activeKitchen) throw new Error("Select a kitchen first");
      return approveMenuItemsBulk({
        items: pendingItems,
        kitchen: activeKitchen,
        marginPercent: marginPct,
        roundTo: 5,
      });
    },
    onSuccess: (count) => {
      invalidateAll();
      toast.success(`Approved & published ${count} dishes to guest menu`);
    },
    onError: (e: any) => toast.error(e?.message || "Bulk approval failed"),
  });

  async function tryExtractDocxTextClient(file: File): Promise<string> {
    if (typeof DecompressionStream === "undefined") return "";
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      const dec = new TextDecoder("utf-8");

      const decodeXmlEntry = async (compression: number, dataStart: number, compSize: number): Promise<string> => {
        const dataEnd = dataStart + compSize;
        if (dataEnd > buf.length || compSize <= 0) return "";
        const slice = buf.subarray(dataStart, dataEnd);
        let xml = "";
        if (compression === 0) {
          xml = dec.decode(slice);
        } else if (compression === 8) {
          const ds = new DecompressionStream("deflate-raw");
          const stream = new Blob([slice]).stream().pipeThrough(ds);
          xml = await new Response(stream).text();
        }
        return xml
          .replace(/<\/w:p>/g, "\n")
          .replace(/<\/w:tr>/g, "\n")
          .replace(/<\/w:tc>/g, " | ")
          .replace(/<[^>]+>/g, "")
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/[ \t]+/g, " ")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
      };

      // 1) Central Directory lookup (handles streaming ZIPs with bit-3 data descriptors where local compSize === 0)
      for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
        if (view.getUint32(i, true) === 0x06054b50) {
          const cdOffset = view.getUint32(i + 16, true);
          const cdSize = view.getUint32(i + 12, true);
          let cdPos = cdOffset;
          const cdEnd = Math.min(buf.length, cdOffset + cdSize);
          while (cdPos + 46 <= cdEnd && view.getUint32(cdPos, true) === 0x02014b50) {
            const compression = view.getUint16(cdPos + 10, true);
            const compSize = view.getUint32(cdPos + 20, true);
            const nameLen = view.getUint16(cdPos + 28, true);
            const extraLen = view.getUint16(cdPos + 30, true);
            const commentLen = view.getUint16(cdPos + 32, true);
            const localHeaderOffset = view.getUint32(cdPos + 42, true);
            const name = dec.decode(buf.subarray(cdPos + 46, cdPos + 46 + nameLen));
            if (name === "word/document.xml" && compSize > 0 && localHeaderOffset + 30 < buf.length) {
              const lNameLen = view.getUint16(localHeaderOffset + 26, true);
              const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
              const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
              const text = await decodeXmlEntry(compression, dataStart, compSize);
              if (text) return text;
            }
            cdPos += 46 + nameLen + extraLen + commentLen;
          }
          break;
        }
      }

      // 2) Fallback: sequential local file header scan
      let offset = 0;
      while (offset + 30 < buf.length) {
        if (view.getUint32(offset, true) !== 0x04034b50) break;
        const compression = view.getUint16(offset + 8, true);
        const compSize = view.getUint32(offset + 18, true);
        const nameLen = view.getUint16(offset + 26, true);
        const extraLen = view.getUint16(offset + 28, true);
        const nameStart = offset + 30;
        const name = dec.decode(buf.subarray(nameStart, nameStart + nameLen));
        const dataStart = nameStart + nameLen + extraLen;
        if (compSize === 0) break;
        if (name === "word/document.xml") {
          return await decodeXmlEntry(compression, dataStart, compSize);
        }
        offset = dataStart + compSize;
      }
    } catch {
      // Fallback to server-side ASCII extraction
    }
    return "";
  }

  async function handleMenuExtractUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const selectedFiles = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!selectedFiles.length || !activeKitchen) return;
    if (selectedFiles.length > 20) {
      toast.error("Please select up to 20 files at a time.");
      return;
    }
    setPhotoExtracting(true);
    try {
      const allExtracted: ExtractedMenuItem[] = [];
      const fileErrors: string[] = [];
      const skipped: string[] = [];
      let processedCount = 0;

      for (let i = 0; i < selectedFiles.length; i++) {
        const file = selectedFiles[i];
        const kind = classifyMenuUploadFile(file);
        if (kind === "unsupported") {
          skipped.push(file.name);
          continue;
        }
        if (kind === "pdf" && file.size > MAX_PDF_FILE_BYTES) {
          fileErrors.push(`${file.name}: PDF is larger than 50 MB`);
          continue;
        }
        if (kind !== "image" && kind !== "pdf" && file.size > 10 * 1024 * 1024) {
          fileErrors.push(`${file.name}: File is larger than 10 MB`);
          continue;
        }

        if (kind === "pdf") {
          setExtractProgressLabel(`Opening PDF ${file.name}…`);
          try {
            const rendered = await renderPdfPagesToJpegs(file, {
              onProgress: (p, total) => setExtractProgressLabel(`Preparing page ${p}/${total} of ${file.name}…`),
            });
            if (rendered.truncated) {
              toast.warning(`"${file.name}" has ${rendered.totalPages} pages — extracting the first ${rendered.pages.length}.`);
            }
            let anyPageOk = false;
            for (const pg of rendered.pages) {
              setExtractProgressLabel(`Extracting ${pg.name}…`);
              try {
                const res = await extractFiles({
                  data: { files: [{ name: pg.name, mimeType: "image/jpeg", kind: "image", dataUrl: pg.dataUrl }] },
                });
                if (res.fileErrors?.length) fileErrors.push(...res.fileErrors);
                if (res.items?.length) allExtracted.push(...res.items);
                if ((res.processedCount ?? 0) > 0) anyPageOk = true;
              } catch (pageErr: any) {
                fileErrors.push(`${pg.name}: ${pageErr?.message || "Extraction failed"}`);
              }
            }
            if (anyPageOk) processedCount++;
          } catch (pdfErr: any) {
            fileErrors.push(`${file.name}: ${pdfErr?.message || "Could not render PDF pages"}`);
          }
          continue;
        }

        setExtractProgressLabel(`Extracting ${i + 1}/${selectedFiles.length}: ${file.name}…`);

        let prepared: MenuExtractFileInput;
        if (kind === "text") {
          const textContent = await file.text();
          prepared = { name: file.name, mimeType: file.type, kind, textContent };
        } else if (kind === "image") {
          const compressed = await compressUploadImage(file).catch(() => file);
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result ?? ""));
            reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
            reader.readAsDataURL(compressed);
          });
          prepared = { name: file.name, mimeType: compressed.type || file.type, kind, dataUrl };
        } else if (kind === "docx") {
          const textContent = await tryExtractDocxTextClient(file);
          if (textContent) {
            prepared = { name: file.name, mimeType: file.type, kind: "text", textContent };
          } else {
            const dataUrl = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result ?? ""));
              reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
              reader.readAsDataURL(file);
            });
            prepared = { name: file.name, mimeType: file.type, kind, dataUrl };
          }
        } else {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result ?? ""));
            reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
            reader.readAsDataURL(file);
          });
          prepared = { name: file.name, mimeType: file.type, kind, dataUrl };
        }

        try {
          const res = await extractFiles({ data: { files: [prepared] } });
          if (res.fileErrors?.length) fileErrors.push(...res.fileErrors);
          if (res.items?.length) allExtracted.push(...res.items);
          processedCount += res.processedCount ?? 0;
        } catch (err: any) {
          fileErrors.push(`${file.name}: ${err?.message || "Server request failed"}`);
        }
      }

      if (skipped.length > 0) {
        toast.warning(`Skipped unsupported file(s): ${skipped.join(", ")}`);
      }
      const uniqueItems = dedupeExtractedMenuItems(allExtracted);
      if (fileErrors.length > 0 && uniqueItems.length > 0) {
        toast.warning(`Some files had issues: ${fileErrors.slice(0, 2).join(" | ")}`);
      }
      if (!uniqueItems.length) {
        toast.error(
          fileErrors[0] || "No menu items with prices were found. Try clearer photos, PDFs, or documents.",
        );
        return;
      }

      const reviewItems = buildMenuPhotoReviewItems(uniqueItems, items);
      const dupCount = reviewItems.filter((r) => r.isDuplicate).length;
      const newCount = reviewItems.length - dupCount;
      setPhotoReviewItems(reviewItems);
      toast.success(
        `Extracted ${reviewItems.length} unique item(s) from ${processedCount} file(s): ${newCount} new${dupCount ? `, ${dupCount} already in menu (skipped by default)` : ""}`,
      );
    } catch (err: any) {
      toast.error(err?.message || "Menu extraction failed");
    } finally {
      setPhotoExtracting(false);
    }
  }

  async function handleCsvUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !activeKitchen) return;
    try {
      const text = await file.text();
      const res = await importMenuCsvToKitchen({
        propertyId: effectivePropertyId,
        kitchen: activeKitchen,
        csvText: text,
        isThirdPartyUploader: isKitchen && activeKitchen.kitchen_type === "third_party",
      });
      invalidateAll();
      toast.success(
        `Menu synced for ${activeKitchen.name}: ${res.created} added, ${res.updated} updated`,
      );
    } catch (err: any) {
      toast.error(err?.message || "CSV import failed");
    }
  }

  function handleCsvDownload() {
    const csv = exportMenuCsv(items, !isKitchen);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(activeKitchen?.name || "menu").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="min-h-screen pb-14">
      <Topbar
        title={isKitchen ? "Kitchen Menu & Stock" : "Menu Master"}
        subtitle={
          isKitchen
            ? "Manage dish availability & vendor rates"
            : `Kitchens, CSV menus, margins & room QR cards · ${activeProperty?.name || effectivePropertyId}`
        }
      />

      <div className="max-w-7xl mx-auto px-4 md:px-6 pt-5 space-y-5">
        {/* Kitchen Selector Strip */}
        <div className="luxe-card rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {kitchens.map((k) => {
                if (isKitchen && assignedKitchenId && k.id !== assignedKitchenId) return null;
                const active = k.id === activeKitchenId;
                return (
                  <button
                    key={k.id}
                    type="button"
                    onClick={() => setSelectedKitchenId(k.id)}
                    className={cn(
                      "inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs transition",
                      active
                        ? "border-gold/60 bg-gold-soft text-gold font-medium"
                        : "border-border bg-card text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <ChefHat className="h-3.5 w-3.5" />
                    <span>{k.name}</span>
                    <span
                      className={cn(
                        "rounded-full px-1.5 py-0.5 text-[9px] uppercase tracking-wider border",
                        k.kitchen_type === "third_party"
                          ? "border-amber-500/40 bg-amber-500/10 text-amber-400"
                          : "border-emerald-500/40 bg-emerald-500/10 text-emerald-400",
                      )}
                    >
                      {k.kitchen_type === "third_party" ? "3rd-Party" : "In-House"}
                    </span>
                  </button>
                );
              })}

              {isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingKitchen(null);
                    setKitchenModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-dashed border-gold/50 px-3 py-2 text-xs text-gold hover:bg-gold-soft/40"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Kitchen
                </button>
              )}
            </div>

            {isAdmin && activeKitchen && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingKitchen(activeKitchen);
                    setKitchenModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs hover:border-gold/40"
                >
                  <Pencil className="h-3 w-3" /> Kitchen Settings
                </button>
                <button
                  type="button"
                  onClick={() => setQrModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gold/40 bg-gold-soft px-3 py-1.5 text-xs font-medium text-gold"
                >
                  <QrCode className="h-3.5 w-3.5" /> Room QR Tent Cards
                </button>
              </div>
            )}
          </div>

          {activeKitchen && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] text-muted-foreground pt-1 border-t border-border/50">
              <span>WhatsApp: <strong className="text-foreground">{activeKitchen.whatsapp_phone || "Not set"}</strong></span>
              {activeKitchen.kitchen_type === "third_party" && (
                <>
                  <span>
                    Vendor Tax:{" "}
                    <strong className="text-foreground">
                      {activeKitchen.vendor_tax_percent}% ({activeKitchen.vendor_tax_included ? "Tax-Inclusive" : "Tax-Exclusive"})
                    </strong>
                  </span>
                  {!isKitchen && (
                    <span className="inline-flex items-center gap-2 flex-wrap">
                      <span>Default Commission: <strong className="text-gold">+{activeKitchen.default_margin_percent}%</strong></span>
                      {items.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setMarginSyncOpen(true)}
                          className="inline-flex items-center gap-1 rounded border border-gold/40 bg-gold-soft px-2 py-0.5 text-[10px] font-medium text-gold hover:bg-gold/20"
                        >
                          <Sparkles className="h-3 w-3" /> Apply {activeKitchen.default_margin_percent}% Margin to All Dishes
                        </button>
                      )}
                    </span>
                  )}
                </>
              )}
              {activeKitchen.kitchen_type === "in_house" && !isKitchen && items.length > 0 && (
                <button
                  type="button"
                  onClick={() => setMarginSyncOpen(true)}
                  className="inline-flex items-center gap-1 rounded border border-gold/40 bg-gold-soft px-2 py-0.5 text-[10px] font-medium text-gold hover:bg-gold/20"
                >
                  <Sparkles className="h-3 w-3" /> Apply {activeKitchen.default_margin_percent}% Margin to All Dishes
                </button>
              )}
            </div>
          )}
        </div>

        {/* Admin Pending Price Approval Gate */}
        {!isKitchen && pendingItems.length > 0 && activeKitchen && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <div className="text-sm font-medium text-amber-300">
                  {pendingItems.length} Third-Party {pendingItems.length === 1 ? "dish awaits" : "dishes await"} guest price approval
                </div>
                <p className="text-xs text-muted-foreground">
                  Guests cannot see or order pending items until Admin sets the guest selling price and approves them.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setPendingOnly((v) => !v)}
                className="rounded-md border border-amber-500/40 px-2.5 py-1.5 text-xs text-amber-300 hover:bg-amber-500/20"
              >
                {pendingOnly ? "Show All" : "Filter Pending"}
              </button>
              {[20, 25, 30].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  disabled={bulkApproveMut.isPending}
                  onClick={() => bulkApproveMut.mutate(pct)}
                  className="inline-flex items-center gap-1 rounded-md gold-gradient px-3 py-1.5 text-xs font-medium text-charcoal disabled:opacity-50"
                >
                  <Sparkles className="h-3 w-3" /> Approve All +{pct}%
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Search & CSV Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search dish, category…"
                className="w-full rounded-lg border border-border bg-card pl-8 pr-3 py-2 text-xs"
              />
            </div>
            <select
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              className="rounded-lg border border-border bg-card px-3 py-2 text-xs"
            >
              {categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={photoInputRef}
              type="file"
              multiple
              accept="image/*,.pdf,application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.txt,.csv"
              className="hidden"
              onChange={handleMenuExtractUpload}
            />
            <button
              type="button"
              onClick={() => photoInputRef.current?.click()}
              disabled={!activeKitchen || photoExtracting}
              title="Upload photo(s), PDF(s), or doc(s) to extract menu items and prices"
              className="inline-flex items-center gap-1.5 rounded-lg border border-gold/40 bg-gold-soft px-3 py-2 text-xs font-medium text-gold hover:bg-gold/20 disabled:opacity-50"
            >
              {photoExtracting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />}
              {photoExtracting ? extractProgressLabel : "Upload Menu to Extract"}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={handleCsvUpload}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={!activeKitchen}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs hover:border-gold/50 disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" /> Import CSV
            </button>
            <button
              type="button"
              onClick={handleCsvDownload}
              disabled={items.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs hover:border-gold/50 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" /> Export CSV
            </button>
            {isAdmin && items.length === 0 && activeKitchen && effectivePropertyId !== "hotel-excella" && (
              <button
                type="button"
                disabled={cloneExcellaMut.isPending}
                onClick={() => cloneExcellaMut.mutate()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-gold/50 bg-gold-soft px-3 py-2 text-xs font-medium text-gold disabled:opacity-50"
              >
                {cloneExcellaMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Copy className="h-3.5 w-3.5" />}
                Copy Menu from Hotel Excella
              </button>
            )}
            {isAdmin && items.length === 0 && activeKitchen && (
              <button
                type="button"
                disabled={importDefaultMut.isPending}
                onClick={() => importDefaultMut.mutate()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-gold/50 bg-gold-soft px-3 py-2 text-xs font-medium text-gold disabled:opacity-50"
              >
                {importDefaultMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UtensilsCrossed className="h-3.5 w-3.5" />}
                Load Excella Default Menu
              </button>
            )}
            <button
              type="button"
              disabled={!activeKitchen}
              onClick={() => {
                setEditingDish(null);
                setDishModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg gold-gradient px-3.5 py-2 text-xs font-semibold text-charcoal disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" /> Add Dish
            </button>
          </div>
        </div>

        {/* Bulk Reassignment Toolbar (Hotel Admins only, when >1 kitchen exists) */}
        {canReassignKitchen && activeKitchen && otherKitchens.length > 0 && filteredItems.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/80 px-4 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">
                {selectedIds.size > 0
                  ? `${selectedIds.size} item${selectedIds.size === 1 ? "" : "s"} selected`
                  : "Select dishes to move to another kitchen"}
              </span>
              {catFilter !== "All" && (
                <button
                  type="button"
                  onClick={() => {
                    const next = new Set(selectedIds);
                    filteredItems.forEach((it) => next.add(it.id));
                    setSelectedIds(next);
                  }}
                  className="rounded-md border border-gold/40 bg-gold-soft px-2.5 py-1 text-[11px] font-medium text-gold hover:bg-gold/20"
                >
                  Select all "{catFilter}" ({filteredItems.length})
                </button>
              )}
              {selectedIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="text-[11px] text-muted-foreground hover:text-foreground underline"
                >
                  Clear selection
                </button>
              )}
            </div>
            <button
              type="button"
              disabled={selectedIds.size === 0}
              onClick={() => setMoveModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-gold/50 bg-gold-soft px-3 py-1.5 text-xs font-semibold text-gold hover:bg-gold/20 disabled:opacity-40"
            >
              <ArrowRightLeft className="h-3.5 w-3.5" />
              Move Selected to Kitchen…
            </button>
          </div>
        )}

        {/* Dish Table */}
        <div className="luxe-card rounded-xl overflow-hidden">
          {itemsQ.isError || kitchensQ.isError ? (
            <div className="p-8 text-center space-y-3">
              <div className="text-sm font-semibold text-destructive">Unable to load menu items</div>
              <p className="text-xs text-muted-foreground">
                Please check your internet connection and try again.
              </p>
              <button
                type="button"
                onClick={() => {
                  void kitchensQ.refetch();
                  void itemsQ.refetch();
                }}
                className="rounded-lg border border-gold/50 bg-gold-soft px-4 py-2 text-xs font-semibold text-gold hover:opacity-90"
              >
                Retry
              </button>
            </div>
          ) : itemsQ.isLoading ? (
            <div className="p-10 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-gold" /></div>
          ) : filteredItems.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <UtensilsCrossed className="h-8 w-8 text-muted-foreground/40 mx-auto" />
              <div className="text-sm font-medium">No dishes found in {activeKitchen?.name || "this kitchen"}</div>
              <p className="text-xs text-muted-foreground">Upload a CSV file or click "Add Dish" to build this menu.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="border-b border-border bg-muted/20 text-[10px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    {canReassignKitchen && otherKitchens.length > 0 && (
                      <th className="w-9 px-3 py-3 text-center">
                        <input
                          type="checkbox"
                          aria-label="Select all visible dishes"
                          checked={
                            filteredItems.length > 0 &&
                            filteredItems.every((it) => selectedIds.has(it.id))
                          }
                          onChange={(e) => {
                            const next = new Set(selectedIds);
                            if (e.target.checked) {
                              filteredItems.forEach((it) => next.add(it.id));
                            } else {
                              filteredItems.forEach((it) => next.delete(it.id));
                            }
                            setSelectedIds(next);
                          }}
                          className="h-3.5 w-3.5 accent-gold"
                        />
                      </th>
                    )}
                    <th className="text-left px-4 py-3">Dish</th>
                    <th className="text-left px-3 py-3">Category</th>
                    <th className="text-right px-3 py-3">
                      {activeKitchen?.kitchen_type === "third_party" ? "Vendor Price" : "Base Price"}
                    </th>
                    {!isKitchen && <th className="text-right px-3 py-3">Guest Menu Price</th>}
                    {!isKitchen && activeKitchen?.kitchen_type === "third_party" && (
                      <th className="text-right px-3 py-3">Net Margin</th>
                    )}
                    <th className="text-center px-3 py-3">Status</th>
                    <th className="text-center px-3 py-3">Stock</th>
                    <th className="text-right px-4 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {filteredItems.map((it) => {
                    const landed = activeKitchen
                      ? computeVendorLandedCost(
                          it.vendor_price,
                          activeKitchen.vendor_tax_percent,
                          activeKitchen.vendor_tax_included,
                        )
                      : { fullCost: it.vendor_price };
                    const netProfit =
                      it.guest_price != null ? Math.round((it.guest_price - landed.fullCost) * 100) / 100 : null;
                    const imgSrc = resolveMenuImageUrl(it.image_url);

                    return (
                      <tr key={it.id} className="hover:bg-muted/20">
                        {canReassignKitchen && otherKitchens.length > 0 && (
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="checkbox"
                              aria-label={`Select ${it.name}`}
                              checked={selectedIds.has(it.id)}
                              onChange={(e) => {
                                const next = new Set(selectedIds);
                                if (e.target.checked) next.add(it.id);
                                else next.delete(it.id);
                                setSelectedIds(next);
                              }}
                              className="h-3.5 w-3.5 accent-gold"
                            />
                          </td>
                        )}
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2.5">
                            {imgSrc ? (
                              <img src={imgSrc} alt={it.name} className="h-9 w-9 rounded object-cover border border-border/60 shrink-0" />
                            ) : (
                              <div className="h-9 w-9 rounded border border-border/60 bg-muted/30 flex items-center justify-center shrink-0">
                                <UtensilsCrossed className="h-4 w-4 text-muted-foreground/50" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="font-medium text-foreground truncate max-w-[230px]">{it.name}</div>
                              <div className="text-[10px] text-muted-foreground">{it.dietary_type}</div>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-muted-foreground">{it.category}</td>
                        <td className="px-3 py-2.5 text-right font-mono">{inr(it.vendor_price)}</td>
                        {!isKitchen && (
                          <td className="px-3 py-2.5 text-right font-mono font-medium text-gold">
                            {it.guest_price != null ? inr(it.guest_price) : "—"}
                          </td>
                        )}
                        {!isKitchen && activeKitchen?.kitchen_type === "third_party" && (
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            {netProfit != null ? (
                              <span className={netProfit >= 0 ? "text-emerald-400" : "text-rose-400"}>
                                {netProfit >= 0 ? "+" : ""}
                                {inr(netProfit)}
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                        )}
                        <td className="px-3 py-2.5 text-center">
                          {it.pricing_status === "approved" ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-400">
                              <Check className="h-2.5 w-2.5" /> Live
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-400">
                              Pending Review
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <button
                            type="button"
                            onClick={() => stockMut.mutate({ id: it.id, next: !it.in_stock })}
                            className={cn(
                              "rounded-full border px-2.5 py-0.5 text-[10px] font-medium",
                              it.in_stock
                                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                                : "border-rose-500/40 bg-rose-500/10 text-rose-400",
                            )}
                          >
                            {it.in_stock ? "In Stock" : "Out of Stock"}
                          </button>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingDish(it);
                                setDishModalOpen(true);
                              }}
                              className="rounded border border-border px-2 py-1 text-[11px] hover:border-gold/50"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            {isAdmin && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (confirm(`Delete "${it.name}"?`)) deleteDishMut.mutate(it.id);
                                }}
                                className="rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:text-destructive"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {kitchenModalOpen && (
        <KitchenModal
          propertyId={effectivePropertyId}
          initial={editingKitchen}
          onClose={() => setKitchenModalOpen(false)}
          onSaved={() => {
            invalidateAll();
            setKitchenModalOpen(false);
          }}
        />
      )}

      {dishModalOpen && activeKitchen && (
        <DishModal
          propertyId={effectivePropertyId}
          kitchen={activeKitchen}
          allKitchens={kitchens}
          canReassignKitchen={canReassignKitchen}
          initial={editingDish}
          isKitchenUser={isKitchen}
          onReassign={async (itemId, destKitchenId) => {
            const res = await reassignFn({
              data: {
                propertyId: effectivePropertyId,
                destinationKitchenId: destKitchenId,
                itemIds: [itemId],
              },
            });
            return res;
          }}
          onClose={() => setDishModalOpen(false)}
          onSaved={() => {
            invalidateAll();
            setDishModalOpen(false);
          }}
        />
      )}

      {moveModalOpen && activeKitchen && canReassignKitchen && otherKitchens.length > 0 && (
        <BulkMoveKitchenModal
          propertyId={effectivePropertyId}
          sourceKitchen={activeKitchen}
          destinationKitchens={otherKitchens}
          items={selectedItems}
          onConfirm={async (destKitchenId) => {
            const res = await reassignFn({
              data: {
                propertyId: effectivePropertyId,
                destinationKitchenId: destKitchenId,
                itemIds: selectedItems.map((i) => i.id),
              },
            });
            invalidateAll();
            setSelectedIds(new Set());
            setMoveModalOpen(false);
            if (res.failedIds.length > 0) {
              toast.warning(
                `Moved ${res.movedCount} item(s) to ${res.destinationKitchenName}; ${res.failedIds.length} failed.`,
              );
            } else {
              toast.success(
                `Moved ${res.movedCount} item(s) from ${activeKitchen.name} to ${res.destinationKitchenName}`,
              );
            }
          }}
          onClose={() => setMoveModalOpen(false)}
        />
      )}

      {qrModalOpen && (
        <RoomQrModal propertyId={effectivePropertyId} onClose={() => setQrModalOpen(false)} />
      )}

      {photoReviewItems && activeKitchen && (
        <MenuPhotoReviewModal
          kitchen={activeKitchen}
          propertyId={effectivePropertyId}
          isKitchenRole={isKitchen}
          startSortOrder={items.length + 1}
          existingItems={items}
          initialItems={photoReviewItems}
          onClose={() => setPhotoReviewItems(null)}
          onImported={() => {
            setPhotoReviewItems(null);
            qc.invalidateQueries({ queryKey: ["menu-items"] });
          }}
        />
      )}

      {marginSyncOpen && activeKitchen && (
        <BulkMarginSyncModal
          kitchen={activeKitchen}
          items={items}
          onClose={() => setMarginSyncOpen(false)}
          onApplied={() => {
            invalidateAll();
            setMarginSyncOpen(false);
          }}
        />
      )}
    </div>
  );
}

function KitchenModal({
  propertyId,
  initial,
  onClose,
  onSaved,
}: {
  propertyId: string;
  initial: KitchenRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(initial?.name ?? "");
  const [type, setType] = useState<KitchenType>(initial?.kitchen_type ?? "in_house");
  const [whatsapp, setWhatsapp] = useState(initial?.whatsapp_phone ?? "");
  const [groupUrl, setGroupUrl] = useState("");
  const [groupUrlLoading, setGroupUrlLoading] = useState(Boolean(initial?.id));
  const [vendorTax, setVendorTax] = useState(String(initial?.vendor_tax_percent ?? 5));
  const [taxIncluded, setTaxIncluded] = useState(initial?.vendor_tax_included ?? true);
  const [margin, setMargin] = useState(String(initial?.default_margin_percent ?? 25));
  const [defaultMealSection, setDefaultMealSection] = useState<MealSection | "">(
    initial?.default_meal_section ?? "",
  );
  const [timingMode, setTimingMode] = useState<"all_day" | "slots">(
    initial?.service_hours?.mode === "slots" ? "slots" : "all_day",
  );
  const [slots, setSlots] = useState<KitchenServiceSlot[]>(
    initial?.service_hours?.slots?.length
      ? initial.service_hours.slots
      : [{ start: "07:00", end: "11:30", label: "Morning" }],
  );
  const [manualClosed, setManualClosed] = useState(
    Boolean(initial?.service_hours?.manual_closed),
  );
  const [manualClosedReason, setManualClosedReason] = useState(
    initial?.service_hours?.manual_closed_reason ?? "",
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!initial?.id) {
      setGroupUrl("");
      setGroupUrlLoading(false);
      return;
    }
    let cancelled = false;
    setGroupUrlLoading(true);
    getKitchenWaGroupUrl(initial.id)
      .then((val) => {
        if (!cancelled) setGroupUrl(val);
      })
      .catch(() => {
        if (!cancelled) setGroupUrl("");
      })
      .finally(() => {
        if (!cancelled) setGroupUrlLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initial?.id]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    const urlCheck = validateKitchenWaGroupUrl(groupUrl);
    if (!urlCheck.valid) {
      toast.error(urlCheck.error || "Enter a valid https://chat.whatsapp.com/... link or leave blank");
      return;
    }
    const manualMeta = manualClosed
      ? {
          manual_closed: true,
          ...(manualClosedReason.trim() ? { manual_closed_reason: manualClosedReason.trim() } : {}),
          manual_closed_at:
            initial?.service_hours?.manual_closed && initial?.service_hours?.manual_closed_at
              ? initial.service_hours.manual_closed_at
              : new Date().toISOString(),
        }
      : { manual_closed: false };
    const serviceHours: KitchenServiceHours =
      timingMode === "all_day"
        ? { mode: "all_day", ...manualMeta }
        : { mode: "slots", slots, ...manualMeta };
    const hoursCheck = validateKitchenServiceHours(serviceHours);
    if (!hoursCheck.valid) {
      toast.error(hoursCheck.error || "Please check kitchen timing slots");
      return;
    }
    setSaving(true);
    try {
      const savedKitchen = await upsertKitchen({
        id: initial?.id,
        property_id: propertyId,
        name,
        kitchen_type: type,
        whatsapp_phone: whatsapp,
        vendor_tax_percent: Number(vendorTax) || 0,
        vendor_tax_included: taxIncluded,
        default_margin_percent: Number(margin) || 0,
        active: true,
        service_hours: serviceHours,
        default_meal_section: defaultMealSection || null,
      });
      if (urlCheck.normalized || initial?.id) {
        await setKitchenWaGroupUrl(savedKitchen.id, urlCheck.normalized);
        qc.invalidateQueries({ queryKey: ["kitchen-wa-group-urls"] });
      }
      toast.success(initial ? "Kitchen updated" : "Kitchen created");
      onSaved();
    } catch (err: any) {
      toast.error(err?.message || "Could not save kitchen");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <form onSubmit={save} className="luxe-card rounded-xl w-full max-w-md p-5 space-y-3 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-lg">{initial ? "Edit Kitchen" : "Add Kitchen"}</h3>
          <button type="button" onClick={onClose}><X className="h-4 w-4" /></button>
        </div>

        <label className="block space-y-1">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Kitchen Name *</span>
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Spice Garden Cloud Kitchen" className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm" />
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Kitchen Type</span>
          <select value={type} onChange={(e) => setType(e.target.value as KitchenType)} className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm">
            <option value="in_house">In-House Hotel Kitchen</option>
            <option value="third_party">Third-Party Vendor / Cloud Kitchen</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Kitchen WhatsApp Number</span>
          <input value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} placeholder="e.g. 919876543210" className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm" />
        </label>
        <label className="block space-y-1">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">WhatsApp Group Invite Link (Optional)</span>
          <input
            type="url"
            value={groupUrl}
            onChange={(e) => setGroupUrl(e.target.value)}
            disabled={groupUrlLoading}
            placeholder={groupUrlLoading ? "Loading…" : "https://chat.whatsapp.com/..."}
            className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm disabled:opacity-60"
          />
          <p className="text-[10px] text-muted-foreground">
            Staff-only. When set, staff can copy the KOT and open this kitchen&apos;s WhatsApp group directly; leave blank to use the WhatsApp chat picker.
          </p>
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Default Meal Section</span>
          <select
            value={defaultMealSection}
            onChange={(e) => setDefaultMealSection(e.target.value as MealSection | "")}
            className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm"
          >
            <option value="">Auto (from dish category)</option>
            {MEAL_SECTIONS.map((sec) => (
              <option key={sec} value={sec}>
                {MEAL_SECTION_LABELS[sec]}
              </option>
            ))}
          </select>
          <p className="text-[10px] text-muted-foreground">
            Sets the guest menu section (e.g. Tiffins for Kafi Dosa) unless overridden on a dish.
          </p>
        </label>

        <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Kitchen Timings (IST)</span>
            <span className="text-[10px] text-muted-foreground">Global cutoff 10:25 PM–7:00 AM</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setTimingMode("all_day")}
              className={cn(
                "rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors",
                timingMode === "all_day"
                  ? "border-primary bg-primary/15 text-foreground"
                  : "border-border bg-background/40 text-muted-foreground hover:text-foreground",
              )}
            >
              All Day (7 AM–10:25 PM)
            </button>
            <button
              type="button"
              onClick={() => {
                setTimingMode("slots");
                if (slots.length === 0) {
                  setSlots([{ start: "07:00", end: "11:30", label: "Morning" }]);
                }
              }}
              className={cn(
                "rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors",
                timingMode === "slots"
                  ? "border-primary bg-primary/15 text-foreground"
                  : "border-border bg-background/40 text-muted-foreground hover:text-foreground",
              )}
            >
              Split Time Slots
            </button>
          </div>

          {timingMode === "slots" && (
            <div className="space-y-2 pt-1">
              {slots.map((slot, idx) => (
                <div key={idx} className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-1.5">
                  <input
                    type="text"
                    value={slot.label ?? ""}
                    onChange={(e) => {
                      const next = [...slots];
                      next[idx] = { ...next[idx], label: e.target.value };
                      setSlots(next);
                    }}
                    placeholder="Slot label (e.g. Morning)"
                    className="min-w-0 rounded-md border border-border bg-input/60 px-2 py-1.5 text-xs"
                  />
                  <input
                    type="time"
                    value={slot.start}
                    onChange={(e) => {
                      const next = [...slots];
                      next[idx] = { ...next[idx], start: e.target.value };
                      setSlots(next);
                    }}
                    aria-label={`Slot ${idx + 1} start time`}
                    className="rounded-md border border-border bg-input/60 px-1.5 py-1.5 text-xs"
                  />
                  <input
                    type="time"
                    value={slot.end}
                    onChange={(e) => {
                      const next = [...slots];
                      next[idx] = { ...next[idx], end: e.target.value };
                      setSlots(next);
                    }}
                    aria-label={`Slot ${idx + 1} end time`}
                    className="rounded-md border border-border bg-input/60 px-1.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setSlots(slots.filter((_, i) => i !== idx))}
                    disabled={slots.length <= 1}
                    aria-label="Remove time slot"
                    className="rounded-md border border-border px-2 py-1.5 text-xs text-muted-foreground hover:text-destructive disabled:opacity-40"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => setSlots([...slots, { start: "12:00", end: "15:30", label: "" }])}
                className="text-xs font-medium text-primary hover:underline"
              >
                + Add Time Slot
              </button>
            </div>
          )}

          <label className="flex items-center gap-2 pt-1 text-xs">
            <input
              type="checkbox"
              checked={manualClosed}
              onChange={(e) => setManualClosed(e.target.checked)}
            />
            Temporarily Closed (pause orders from this kitchen)
          </label>
          {manualClosed && (
            <input
              type="text"
              value={manualClosedReason}
              onChange={(e) => setManualClosedReason(e.target.value)}
              placeholder="Optional reason (e.g. Equipment maintenance)"
              className="w-full rounded-md border border-border bg-input/60 px-2.5 py-1.5 text-xs"
            />
          )}
        </div>

        {type === "third_party" && (
          <div className="grid grid-cols-2 gap-3 pt-1">
            <label className="block space-y-1">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Vendor GST (%)</span>
              <input type="number" step="0.5" value={vendorTax} onChange={(e) => setVendorTax(e.target.value)} className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm" />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Default Markup (%)</span>
              <input type="number" step="1" value={margin} onChange={(e) => setMargin(e.target.value)} className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm" />
            </label>
            <label className="col-span-2 flex items-center gap-2 text-xs">
              <input type="checkbox" checked={taxIncluded} onChange={(e) => setTaxIncluded(e.target.checked)} />
              Vendor prices include vendor GST
            </label>
          </div>
        )}

        <div className="flex items-center justify-between pt-2">
          {initial ? (
            <button
              type="button"
              onClick={async () => {
                if (!confirm(`Delete ${initial.name}?`)) return;
                try {
                  await deleteKitchen(initial.id);
                  toast.success("Kitchen deleted");
                  onSaved();
                } catch (e: any) {
                  toast.error(e?.message || "Cannot delete kitchen");
                }
              }}
              className="text-xs text-destructive hover:underline"
            >
              Delete Kitchen
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-1.5 text-xs">Cancel</button>
            <button type="submit" disabled={saving} className="rounded-md gold-gradient px-4 py-1.5 text-xs font-semibold text-charcoal">
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

function DishModal({
  propertyId,
  kitchen,
  allKitchens,
  canReassignKitchen,
  initial,
  isKitchenUser,
  onReassign,
  onClose,
  onSaved,
}: {
  propertyId: string;
  kitchen: KitchenRow;
  allKitchens: KitchenRow[];
  canReassignKitchen: boolean;
  initial: MenuItemRow | null;
  isKitchenUser: boolean;
  onReassign: (itemId: string, destKitchenId: string) => Promise<{ movedCount: number; destinationKitchenName: string }>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [targetKitchenId, setTargetKitchenId] = useState(initial?.kitchen_id ?? kitchen.id);
  const [category, setCategory] = useState(initial?.category ?? "Starters");
  const [dietary, setDietary] = useState(initial?.dietary_type ?? "Veg");
  const [mealSection, setMealSection] = useState<MealSection | "">(initial?.meal_section ?? "");
  const [desc, setDesc] = useState(initial?.description ?? "");
  const [imageUrl, setImageUrl] = useState(initial?.image_url ?? "");
  const [vendorPrice, setVendorPrice] = useState(String(initial?.vendor_price ?? 150));
  const [guestPrice, setGuestPrice] = useState(
    initial?.guest_price != null ? String(initial.guest_price) : String(initial?.vendor_price ?? 180),
  );
  const [inStock, setInStock] = useState(initial?.in_stock ?? true);
  const [saving, setSaving] = useState(false);

  const landed = computeVendorLandedCost(
    Number(vendorPrice) || 0,
    kitchen.vendor_tax_percent,
    kitchen.vendor_tax_included,
  );
  const netProfit = Math.round(((Number(guestPrice) || 0) - landed.fullCost) * 100) / 100;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const vp = Math.max(0, Number(vendorPrice) || 0);
      const isThirdPartyEditor = isKitchenUser && kitchen.kitchen_type === "third_party";
      const kitchenChanged = Boolean(
        initial?.id && canReassignKitchen && targetKitchenId && targetKitchenId !== kitchen.id,
      );
      const computedGuestPrice = isThirdPartyEditor
        ? undefined
        : kitchen.kitchen_type === "in_house" && isKitchenUser
          ? vp
          : Math.max(0, Number(guestPrice) || vp);
      const fieldsChanged =
        !initial ||
        name !== initial.name ||
        category !== initial.category ||
        dietary !== initial.dietary_type ||
        (mealSection || null) !== (initial.meal_section ?? null) ||
        desc !== (initial.description ?? "") ||
        imageUrl !== (initial.image_url ?? "") ||
        inStock !== initial.in_stock ||
        vp !== Number(initial.vendor_price ?? 0) ||
        (computedGuestPrice !== undefined &&
          computedGuestPrice !== Number(initial.guest_price ?? initial.vendor_price ?? 0));

      const result = await saveDishWithOptionalReassignment({
        itemId: initial?.id,
        currentKitchenId: kitchen.id,
        currentKitchenName: kitchen.name,
        targetKitchenId,
        canReassignKitchen,
        fieldsChanged,
        onReassign,
        upsertDish: async (destKitchenId, destKitchenName) => {
          await upsertMenuItem({
            id: initial?.id,
            property_id: propertyId,
            kitchen_id: destKitchenId,
            kitchen_name: destKitchenName,
            name,
            category,
            dietary_type: dietary,
            meal_section: mealSection || null,
            description: desc,
            image_url: imageUrl,
            in_stock: inStock,
            vendor_price: vp,
            guest_price: computedGuestPrice,
            pricing_status: isThirdPartyEditor ? "pending_review" : "approved",
          });
        },
      });

      if (result.outcome === "moved_only") {
        toast.success(`Moved dish to ${result.destinationKitchenName}`);
      } else if (result.outcome === "moved_and_saved") {
        toast.success(`Dish updated and moved to ${result.destinationKitchenName}`);
      } else if (result.outcome === "partial_moved_save_failed") {
        toast.error(
          `Moved dish to ${result.destinationKitchenName}, but saving dish details failed: ${result.saveErrorMessage}. Open the dish under ${result.destinationKitchenName} to retry.`,
        );
      } else {
        toast.success(
          isThirdPartyEditor
            ? "Saved — guest menu will publish after Admin approves markup"
            : initial
              ? "Dish updated"
              : "Dish added",
        );
      }
      onSaved();
    } catch (err: any) {
      toast.error(err?.message || "Could not save dish");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <form onSubmit={save} className="luxe-card rounded-xl w-full max-w-lg p-5 space-y-3 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-lg">{initial ? "Edit Dish" : "Add Dish"}</h3>
          <button type="button" onClick={onClose}><X className="h-4 w-4" /></button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {initial && canReassignKitchen && allKitchens.length > 1 && (
            <label className="block space-y-1 sm:col-span-2">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Kitchen Assignment</span>
              <select
                value={targetKitchenId}
                onChange={(e) => setTargetKitchenId(e.target.value)}
                className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm"
              >
                {allKitchens.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.name} ({k.kitchen_type === "in_house" ? "In-House" : "3rd-Party"})
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="block space-y-1 sm:col-span-2">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Dish Name *</span>
            <input required value={name} onChange={(e) => setName(e.target.value)} className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm" />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Category *</span>
            <input required value={category} onChange={(e) => setCategory(e.target.value)} className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm" />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Type</span>
            <select value={dietary} onChange={(e) => setDietary(e.target.value)} className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm">
              <option value="Veg">Veg</option>
              <option value="Non-Veg">Non-Veg</option>
              <option value="Egg">Egg</option>
              <option value="Beverage">Beverage</option>
            </select>
          </label>
          <label className="block space-y-1 sm:col-span-2">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Meal Section Override</span>
            <select
              value={mealSection}
              onChange={(e) => setMealSection(e.target.value as MealSection | "")}
              className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm"
            >
              <option value="">
                Auto ({kitchen.default_meal_section ? `Kitchen: ${MEAL_SECTION_LABELS[kitchen.default_meal_section]}` : "from category"})
              </option>
              {MEAL_SECTIONS.map((sec) => (
                <option key={sec} value={sec}>
                  {MEAL_SECTION_LABELS[sec]}
                </option>
              ))}
            </select>
            <p className="text-[10px] text-muted-foreground">
              Guests will see this under:{" "}
              <span className="font-medium text-foreground">
                {MEAL_SECTION_LABELS[
                  resolveItemMealSection({ category, meal_section: mealSection || null }, kitchen)
                ]}
              </span>
            </p>
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">
              {kitchen.kitchen_type === "third_party" ? "Vendor Price (₹) *" : "Base Price (₹) *"}
            </span>
            <input required type="number" step="1" min="0" value={vendorPrice} onChange={(e) => setVendorPrice(e.target.value)} className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm" />
          </label>

          {!isKitchenUser && (
            <label className="block space-y-1">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Guest Selling Price (₹) *</span>
              <input required type="number" step="1" min="0" value={guestPrice} onChange={(e) => setGuestPrice(e.target.value)} className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm" />
            </label>
          )}
        </div>

        {!isKitchenUser && kitchen.kitchen_type === "third_party" && (
          <div className="rounded-lg border border-gold/30 bg-gold-soft/20 p-3 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>Full Vendor Cost (incl. tax): <strong>{inr(landed.fullCost)}</strong></span>
              <span className={netProfit >= 0 ? "text-emerald-400 font-medium" : "text-rose-400 font-medium"}>
                Net Profit: {netProfit >= 0 ? "+" : ""}{inr(netProfit)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground mr-1">Suggest Markup:</span>
              {[20, 25, 30].map((pct) => {
                const s = suggestGuestPrice({
                  vendorPrice: Number(vendorPrice) || 0,
                  vendorTaxPercent: kitchen.vendor_tax_percent,
                  vendorTaxIncluded: kitchen.vendor_tax_included,
                  marginPercent: pct,
                  roundTo: 5,
                });
                return (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setGuestPrice(String(s.suggestedGuestPrice))}
                    className="rounded border border-gold/40 bg-card px-2 py-0.5 text-[11px] text-gold hover:bg-gold-soft"
                  >
                    +{pct}% ({inr(s.suggestedGuestPrice)})
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <label className="block space-y-1">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Description</span>
          <textarea rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-xs" />
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Image Filename or URL</span>
          <input value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} placeholder="e.g. Chicken_Biryani.jpg or https://..." className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-xs" />
        </label>

        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={inStock} onChange={(e) => setInStock(e.target.checked)} />
          In Stock & Available
        </label>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-1.5 text-xs">Cancel</button>
          <button type="submit" disabled={saving} className="rounded-md gold-gradient px-4 py-1.5 text-xs font-semibold text-charcoal">
            {saving ? "Saving…" : "Save Dish"}
          </button>
        </div>
      </form>
    </div>
  );
}

function RoomQrModal({ propertyId, onClose }: { propertyId: string; onClose: () => void }) {
  const roomsQ = useQuery({
    queryKey: ["rooms-for-qr", propertyId],
    queryFn: async () => {
      const { data } = await supabase
        .from("rooms" as any)
        .select("room_number,room_type")
        .eq("property_id", propertyId)
        .order("room_number", { ascending: true });
      return (data ?? []) as unknown as Array<{ room_number: string; room_type: string }>;
    },
  });

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="luxe-card rounded-xl w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border print:hidden">
          <div>
            <h3 className="font-display text-lg">Room Food Ordering QR Tent Cards</h3>
            <p className="text-xs text-muted-foreground">Each QR locks the guest directly to their room number.</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-3 py-1.5 text-xs font-semibold text-charcoal"
            >
              <Printer className="h-3.5 w-3.5" /> Print Cards
            </button>
            <button type="button" onClick={onClose} className="p-1.5"><X className="h-4 w-4" /></button>
          </div>
        </div>
        <div className="p-5 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
          {(roomsQ.data ?? []).map((r) => {
            const url = buildRoomFoodQrUrl(propertyId, r.room_number);
            const qrSrc = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(url)}`;
            return (
              <div key={r.room_number} className="rounded-xl border border-gold/40 bg-card p-4 text-center space-y-2">
                <div className="text-[10px] uppercase tracking-[0.2em] text-gold">In-Room Dining</div>
                <div className="font-display text-xl">Room {r.room_number}</div>
                <img src={qrSrc} alt={`QR for Room ${r.room_number}`} className="mx-auto h-36 w-36 rounded-lg bg-white p-2" />
                <div className="text-[10px] text-muted-foreground break-all">{url}</div>
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-gold hover:underline print:hidden"
                >
                  Test Link <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function BulkMarginSyncModal({
  kitchen,
  items,
  onClose,
  onApplied,
}: {
  kitchen: KitchenRow;
  items: MenuItemRow[];
  onClose: () => void;
  onApplied: () => void;
}) {
  const [marginPct, setMarginPct] = useState(String(kitchen.default_margin_percent ?? 25));
  const [saving, setSaving] = useState(false);

  const parsedPct = Math.max(0, Number(marginPct) || 0);
  const previewRows = useMemo(() => {
    return items.slice(0, 8).map((it) => {
      const calc = suggestGuestPrice({
        vendorPrice: it.vendor_price,
        vendorTaxPercent: kitchen.vendor_tax_percent,
        vendorTaxIncluded: kitchen.vendor_tax_included,
        marginPercent: parsedPct,
        roundTo: 5,
      });
      return {
        id: it.id,
        name: it.name,
        vendorPrice: it.vendor_price,
        oldPrice: it.guest_price,
        newPrice: calc.suggestedGuestPrice,
      };
    });
  }, [items, kitchen.vendor_tax_percent, kitchen.vendor_tax_included, parsedPct]);

  async function applyAll() {
    setSaving(true);
    try {
      const res = await recalculateKitchenMenuMargins({
        kitchenId: kitchen.id,
        marginPercent: parsedPct,
        roundTo: 5,
      });
      toast.success(`Updated guest prices on ${res.updated} dishes (+${parsedPct}%, rounded to ₹5)`);
      onApplied();
    } catch (err: any) {
      toast.error(err?.message || "Failed to recalculate kitchen prices");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="luxe-card rounded-xl w-full max-w-lg p-5 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-display text-lg">Apply Margin to All Dishes</h3>
            <p className="text-xs text-muted-foreground">
              {kitchen.name} · {items.length} dishes · Rounds selling prices to nearest ₹5
            </p>
          </div>
          <button type="button" onClick={onClose}><X className="h-4 w-4" /></button>
        </div>

        <label className="block space-y-1">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Markup Margin (%)</span>
          <input
            type="number"
            min={0}
            step={1}
            value={marginPct}
            onChange={(e) => setMarginPct(e.target.value)}
            className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm"
          />
        </label>

        <div className="rounded-lg border border-border bg-background/50 overflow-hidden">
          <div className="px-3 py-2 text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border/60">
            Sample Price Preview ({Math.min(8, items.length)} of {items.length} dishes)
          </div>
          <div className="divide-y divide-border/40 text-xs max-h-60 overflow-y-auto">
            {previewRows.map((r) => (
              <div key={r.id} className="px-3 py-2 flex items-center justify-between gap-2">
                <div className="truncate flex-1">
                  <div className="font-medium truncate">{r.name}</div>
                  <div className="text-[10px] text-muted-foreground">Vendor Cost {inr(r.vendorPrice)}</div>
                </div>
                <div className="flex items-center gap-2 tabular-nums shrink-0">
                  <span className="text-muted-foreground line-through">
                    {r.oldPrice != null ? inr(r.oldPrice) : "—"}
                  </span>
                  <span className="font-semibold text-gold">{inr(r.newPrice)}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-2 text-xs">
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={applyAll}
            className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-4 py-2 text-xs font-semibold text-charcoal disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            Apply +{parsedPct}% to All {items.length} Dishes
          </button>
        </div>
      </div>
    </div>
  );
}

function MenuPhotoReviewModal({
  kitchen,
  propertyId,
  isKitchenRole,
  startSortOrder,
  existingItems,
  initialItems,
  onClose,
  onImported,
}: {
  kitchen: KitchenRow;
  propertyId: string;
  isKitchenRole: boolean;
  startSortOrder: number;
  existingItems: MenuItemRow[];
  initialItems: MenuPhotoReviewItem[];
  onClose: () => void;
  onImported: () => void;
}) {
  const [rows, setRows] = useState<MenuPhotoReviewItem[]>(initialItems);
  const [saving, setSaving] = useState(false);
  const selectedRows = rows.filter((r) => r.selected && r.name.trim());
  const requiresApproval = kitchen.kitchen_type === "third_party" || isKitchenRole;
  const existingByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const ex of existingItems) map.set(normalizeMenuItemKey(ex.name), ex.id);
    return map;
  }, [existingItems]);

  function patchRow(id: string, patch: Partial<MenuPhotoReviewItem>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  async function importSelected() {
    if (selectedRows.length === 0) {
      toast.error("Select at least one dish to import");
      return;
    }
    setSaving(true);
    try {
      const seenInSave = new Set<string>();
      const pendingSaved: Array<{ name: string; vendor_price: number }> = [];
      let savedCount = 0;
      for (let i = 0; i < selectedRows.length; i++) {
        const key = normalizeMenuItemKey(selectedRows[i].name);
        if (!key || seenInSave.has(key)) continue;
        seenInSave.add(key);
        const existingIdOverride = selectedRows[i].existingId ?? existingByName.get(key);
        const payload = toMenuItemUpsertPayload({
          item: selectedRows[i],
          propertyId,
          kitchenId: kitchen.id,
          kitchenName: kitchen.name,
          kitchenType: kitchen.kitchen_type === "third_party" ? "third_party" : "in_house",
          isKitchenRole,
          sortOrder: startSortOrder + i,
          existingIdOverride,
        });
        const saved = await upsertMenuItem({ ...payload, suppressPriceAlert: true });
        if (saved.pricing_status === "pending_review") {
          pendingSaved.push({ name: saved.name, vendor_price: saved.vendor_price });
        }
        savedCount++;
      }
      if (pendingSaved.length > 0) {
        const sample = pendingSaved[0];
        void emitMenuPriceChangedAlert({
          kitchen_id: kitchen.id,
          kitchen_name: kitchen.name,
          item_name:
            pendingSaved.length === 1
              ? sample.name
              : `${sample.name} (+${pendingSaved.length - 1} more)`,
          vendor_price: sample.vendor_price,
          property_id: propertyId,
        });
      }
      toast.success(
        requiresApproval
          ? `Saved ${savedCount} unique dish(es) as Pending Markup Review`
          : `Saved ${savedCount} unique dish(es) into ${kitchen.name}`,
      );
      onImported();
    } catch (err: any) {
      toast.error(err?.message || "Failed to import menu items");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-4xl max-h-[88vh] flex flex-col rounded-2xl border border-border bg-card shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div>
            <h3 className="font-display text-lg">Review Extracted Menu Items</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              {requiresApproval
                ? "Third-party prices save as Vendor Cost and go to Owner/Admin for markup review before appearing to guests."
                : "Edit any dish details before importing directly into this kitchen's menu."}
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-md p-1.5 text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-auto p-4">
          <div className="space-y-2">
            {rows.map((row) => (
              <div
                key={row.id}
                className={cn(
                  "rounded-xl border p-3 grid grid-cols-1 md:grid-cols-12 gap-2 items-center",
                  row.selected ? "border-gold/40 bg-background/60" : "border-border/60 bg-muted/20 opacity-70",
                )}
              >
                <div className="md:col-span-1 flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={row.selected}
                    onChange={(e) => patchRow(row.id, { selected: e.target.checked })}
                    className="h-4 w-4 accent-amber-500"
                  />
                  {row.isDuplicate && (
                    <span className="md:hidden text-[10px] font-medium text-amber-400">Exists</span>
                  )}
                </div>
                <div className="md:col-span-4 space-y-1">
                  <input
                    value={row.name}
                    onChange={(e) => patchRow(row.id, { name: e.target.value })}
                    placeholder="Dish name"
                    className="w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-xs"
                  />
                  {row.isDuplicate && (
                    <div className="hidden md:block text-[10px] text-amber-400">Already in menu (will update)</div>
                  )}
                </div>
                <div className="md:col-span-3">
                  <input
                    value={row.category}
                    onChange={(e) => patchRow(row.id, { category: e.target.value })}
                    placeholder="Category"
                    className="w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div className="md:col-span-2">
                  <select
                    value={row.dietary_type}
                    onChange={(e) => patchRow(row.id, { dietary_type: e.target.value as ExtractedMenuDietary })}
                    className="w-full rounded-md border border-border bg-card px-2 py-1.5 text-xs"
                  >
                    <option value="veg">Veg</option>
                    <option value="non_veg">Non-Veg</option>
                    <option value="egg">Egg</option>
                  </select>
                </div>
                <div className="md:col-span-2">
                  <div className="relative">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">₹</span>
                    <input
                      type="number"
                      min={0}
                      value={row.price}
                      onChange={(e) => patchRow(row.id, { price: Number(e.target.value) || 0 })}
                      className="w-full rounded-md border border-border bg-card pl-6 pr-2 py-1.5 text-xs tabular-nums"
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3">
          <div className="text-xs text-muted-foreground">
            {selectedRows.length} of {rows.length} selected
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-2 text-xs">
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || selectedRows.length === 0}
              onClick={importSelected}
              className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-4 py-2 text-xs font-semibold text-charcoal disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              Import {selectedRows.length} Selected Item{selectedRows.length === 1 ? "" : "s"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function BulkMoveKitchenModal({
  sourceKitchen,
  destinationKitchens,
  items,
  onConfirm,
  onClose,
}: {
  propertyId: string;
  sourceKitchen: KitchenRow;
  destinationKitchens: KitchenRow[];
  items: MenuItemRow[];
  onConfirm: (destinationKitchenId: string) => Promise<void>;
  onClose: () => void;
}) {
  const [destId, setDestId] = useState(destinationKitchens[0]?.id ?? "");
  const [saving, setSaving] = useState(false);
  const destKitchen = destinationKitchens.find((k) => k.id === destId) ?? destinationKitchens[0];

  async function handleConfirm() {
    if (!destId) return;
    setSaving(true);
    try {
      await onConfirm(destId);
    } catch (e: any) {
      toast.error(e?.message || "Failed to move selected items");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="luxe-card rounded-xl w-full max-w-md p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-lg flex items-center gap-2">
            <ArrowRightLeft className="h-4 w-4 text-gold" /> Move Menu Items to Kitchen
          </h3>
          <button type="button" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></button>
        </div>

        <div className="rounded-lg border border-border bg-secondary/20 p-3 space-y-1.5 text-xs">
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">Source Kitchen</span>
            <span className="font-medium">{sourceKitchen.name}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">Affected Items</span>
            <span className="font-semibold text-gold">{items.length} dish{items.length === 1 ? "" : "es"}</span>
          </div>
        </div>

        <label className="block space-y-1">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Destination Kitchen *</span>
          <select
            value={destId}
            onChange={(e) => setDestId(e.target.value)}
            className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm"
          >
            {destinationKitchens.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name} ({k.kitchen_type === "in_house" ? "In-House" : "3rd-Party"})
              </option>
            ))}
          </select>
        </label>

        <div className="max-h-36 overflow-y-auto rounded-md border border-border/70 divide-y divide-border/50 text-xs">
          {items.map((it) => (
            <div key={it.id} className="px-3 py-1.5 flex items-center justify-between gap-2">
              <span className="truncate">{it.name}</span>
              <span className="text-[11px] text-muted-foreground shrink-0">{it.category}</span>
            </div>
          ))}
        </div>

        <p className="text-[11px] text-muted-foreground">
          Updates kitchen routing for future orders only. Guest selling prices, approval status, photos, and historical KOTs/settlements remain untouched.
        </p>

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-2 text-xs">
            Cancel
          </button>
          <button
            type="button"
            disabled={!destKitchen || saving}
            onClick={() => void handleConfirm()}
            className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-4 py-2 text-xs font-semibold text-charcoal disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Confirm Move ({items.length})
          </button>
        </div>
      </div>
    </div>
  );
}
