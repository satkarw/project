export const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB raw input (always compressed down)
const DEFAULT_MAX_DIMENSION = 1200;

export function validateImageFile(file: { type: string; size: number }): string | null {
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    return "Only JPG, PNG, WebP, or GIF images are allowed.";
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return "Image must be 10 MB or smaller.";
  }
  return null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface CompressedImage {
  blob: Blob;
  contentType: string;
  ext: string;
  originalBytes: number;
  compressedBytes: number;
}

// Compresses every non-GIF upload client-side to WebP so Supabase's 1 GB free bucket stretches far.
export async function compressImageToWebp(
  file: File,
  maxDimension = DEFAULT_MAX_DIMENSION,
  quality = 0.8,
): Promise<CompressedImage> {
  if (file.type === "image/gif") {
    return {
      blob: file,
      contentType: "image/gif",
      ext: "gif",
      originalBytes: file.size,
      compressedBytes: file.size,
    };
  }

  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable");
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/webp", quality),
  );
  if (!blob) throw new Error("Failed to compress image");

  // Keep original if it was already smaller than the re-encoded WebP.
  const useOriginal = blob.size >= file.size && file.type === "image/webp";
  const finalBlob = useOriginal ? file : blob;

  return {
    blob: finalBlob,
    contentType: "image/webp",
    ext: "webp",
    originalBytes: file.size,
    compressedBytes: finalBlob.size,
  };
}
