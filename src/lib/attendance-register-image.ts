const REGISTER_MAX_IMAGE_EDGE = 2048;
const REGISTER_JPEG_QUALITY = 0.86;

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read image"));
    reader.readAsDataURL(blob);
  });
}

/**
 * Resize an uploaded image to a higher-resolution JPEG data URL (up to 2048px
 * on the longest edge) so narrow 31-column attendance registers remain legible.
 */
export async function fileToRegisterScanDataUrl(
  file: File,
  maxEdge: number = REGISTER_MAX_IMAGE_EDGE,
  quality: number = REGISTER_JPEG_QUALITY,
): Promise<string> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return readBlobAsDataUrl(file);
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image"));
      el.src = objectUrl;
    });
    const maxDim = Math.max(img.naturalWidth || 1, img.naturalHeight || 1);
    if (maxDim <= maxEdge && file.size <= 1.5 * 1024 * 1024 && file.type === "image/jpeg") {
      return await readBlobAsDataUrl(file);
    }
    const scale = maxDim > maxEdge ? maxEdge / maxDim : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return await readBlobAsDataUrl(file);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const jpegUrl = canvas.toDataURL("image/jpeg", quality);
    return jpegUrl || (await readBlobAsDataUrl(file));
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
