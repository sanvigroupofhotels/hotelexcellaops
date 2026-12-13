/**
 * Client-side PDF page renderer using pdfjs-dist.
 *
 * Converts large scanned restaurant menu PDFs (even 30 MB–50 MB) right inside the
 * browser into compact ~150–250 KB JPEG data URLs so each page can be extracted
 * individually without hitting serverless payload limits or timeouts.
 *
 * Dynamically imports pdfjs-dist so SSR / Cloudflare Workers bundles stay unaffected.
 */

export const MAX_PDF_FILE_BYTES = 50 * 1024 * 1024; // 50 MB client-side limit
export const MAX_PDF_RENDER_PAGES = 25;
const MAX_PAGE_SIDE_PX = 1600;
const JPEG_QUALITY = 0.82;

export type RenderedPdfPage = {
  pageNumber: number;
  name: string;
  dataUrl: string;
};

export async function renderPdfPagesToJpegs(
  file: File,
  opts?: {
    maxPages?: number;
    maxSidePx?: number;
    quality?: number;
    onProgress?: (page: number, total: number) => void;
  },
): Promise<{ pages: RenderedPdfPage[]; totalPages: number; truncated: boolean }> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    throw new Error("PDF rendering is only supported in the browser.");
  }

  const maxPages = opts?.maxPages ?? MAX_PDF_RENDER_PAGES;
  const maxSidePx = opts?.maxSidePx ?? MAX_PAGE_SIDE_PX;
  const quality = opts?.quality ?? JPEG_QUALITY;

  const pdfjs = await import("pdfjs-dist");
  const workerMod = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;

  const bytes = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;

  try {
    const totalPages = pdf.numPages;
    const count = Math.min(totalPages, maxPages);
    const pages: RenderedPdfPage[] = [];

    for (let pageNum = 1; pageNum <= count; pageNum++) {
      opts?.onProgress?.(pageNum, count);
      const page = await pdf.getPage(pageNum);
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = Math.min(2.2, maxSidePx / Math.max(baseViewport.width, baseViewport.height, 1));
      const viewport = page.getViewport({ scale: Math.max(0.5, scale) });

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        page.cleanup();
        continue;
      }

      // White background prevents transparent PDF layers from rendering black in JPEG
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      const dataUrl = canvas.toDataURL("image/jpeg", quality);
      pages.push({
        pageNumber: pageNum,
        name: `${file.name} (page ${pageNum}/${totalPages})`,
        dataUrl,
      });

      page.cleanup();
      canvas.width = 0;
      canvas.height = 0;
    }

    return {
      pages,
      totalPages,
      truncated: totalPages > maxPages,
    };
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}
