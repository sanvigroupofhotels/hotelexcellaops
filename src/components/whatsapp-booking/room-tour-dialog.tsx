import { useState } from "react";
import { BedDouble, ExternalLink, Maximize2, PlayCircle, Users, X } from "lucide-react";
import type { CategoryPresentation } from "@/lib/booking-engine-catalog";

export function RoomTourDialog({
  open,
  roomName,
  meta,
  onClose,
}: {
  open: boolean;
  roomName: string;
  meta: CategoryPresentation;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"photos" | "video">(meta.photos.length > 0 ? "photos" : "video");
  const [activePhotoIdx, setActivePhotoIdx] = useState(0);

  if (!open) return null;

  const activePhoto = meta.photos[activePhotoIdx] ?? meta.photos[0];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`${roomName} photos and tour`}
    >
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl border border-[#CFA459]/40 bg-[#FBF9F6] text-[#1C1B18] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-[#eae6df] bg-white px-5 py-3.5 shrink-0">
          <div>
            <h3 className="font-serif text-xl font-medium text-[#1C1B18]">{roomName}</h3>
            <div className="mt-0.5 flex flex-wrap items-center gap-3 text-xs text-[#1C1B18]/70">
              {meta.areaSqFt && (
                <span className="inline-flex items-center gap-1">
                  <Maximize2 className="h-3.5 w-3.5 text-[#7A5814]" /> {meta.areaSqFt}
                </span>
              )}
              <span className="inline-flex items-center gap-1">
                <BedDouble className="h-3.5 w-3.5 text-[#7A5814]" /> {meta.bedType}
              </span>
              <span className="inline-flex items-center gap-1">
                <Users className="h-3.5 w-3.5 text-[#7A5814]" /> {meta.maxGuestsLabel}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close room tour"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-[#d8d1c5] bg-white text-[#1C1B18] hover:bg-[#1C1B18] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {(meta.photos.length > 0 || meta.tourEmbedUrl) && (
          <div className="flex items-center gap-2 border-b border-[#eae6df] bg-white px-5 py-2 shrink-0">
            {meta.photos.length > 0 && (
              <button
                type="button"
                onClick={() => setTab("photos")}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  tab === "photos" ? "bg-[#1C1B18] text-[#FBF9F6]" : "text-[#1C1B18]/70 hover:text-[#1C1B18]"
                }`}
              >
                Photos ({meta.photos.length})
              </button>
            )}
            {meta.tourEmbedUrl && (
              <button
                type="button"
                onClick={() => setTab("video")}
                className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold transition ${
                  tab === "video" ? "bg-[#1C1B18] text-[#FBF9F6]" : "text-[#1C1B18]/70 hover:text-[#1C1B18]"
                }`}
              >
                <PlayCircle className="h-3.5 w-3.5" /> Video Tour
              </button>
            )}
          </div>
        )}

        <div className="p-4 sm:p-5 space-y-3 overflow-y-auto">
          {tab === "video" && meta.tourEmbedUrl ? (
            <div className="space-y-2">
              <div className="relative w-full aspect-[9/16] max-h-[60vh] max-w-[340px] mx-auto overflow-hidden rounded-xl border border-[#eae6df] bg-black">
                <iframe
                  src={meta.tourEmbedUrl}
                  title={`${roomName} Video Tour`}
                  className="h-full w-full border-0"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
                  allowFullScreen
                  loading="lazy"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                <span className="text-[#1C1B18]/65 text-[11px]">Having trouble viewing inline?</span>
                {meta.tourExternalUrl && (
                  <a
                    href={meta.tourExternalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-semibold text-[#7A5814] hover:underline text-[11px]"
                  >
                    <span>Open in Full Screen</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          ) : activePhoto ? (
            <div className="space-y-2.5">
              <div className="aspect-[16/10] w-full overflow-hidden rounded-xl border border-[#eae6df] bg-black/5">
                <img src={activePhoto} alt={`${roomName} view`} className="h-full w-full object-cover" />
              </div>
              {meta.photos.length > 1 && (
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {meta.photos.map((src, idx) => (
                    <button
                      key={src}
                      type="button"
                      onClick={() => setActivePhotoIdx(idx)}
                      className={`h-14 w-20 shrink-0 overflow-hidden rounded-lg border-2 transition ${
                        idx === activePhotoIdx ? "border-[#7A5814]" : "border-transparent opacity-70 hover:opacity-100"
                      }`}
                    >
                      <img src={src} alt="" className="h-full w-full object-cover" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          <div className="flex flex-wrap gap-1.5 pt-1">
            {meta.amenities.map((amenity) => (
              <span
                key={amenity}
                className="rounded-full border border-[#eae6df] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1C1B18]/80"
              >
                {amenity}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
