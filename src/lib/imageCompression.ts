export interface CompressedImage {
  blob: Blob;
  file: File;
  mimeType: string;
  extension: string;
  originalSize: number;
  optimizedSize: number;
}

const MAX_ORIGINAL_SIZE = 5 * 1024 * 1024;
const MAX_DIMENSION = 1600;
const QUALITY = 0.82;
const TARGET_SIZE = 500 * 1024;

function extensionForMime(mime: string): string {
  if (mime === "image/webp") return "webp";
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/png") return "png";
  return "bin";
}

export async function compressImage(file: File): Promise<CompressedImage> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Please select an image file");
  }
  if (file.size > MAX_ORIGINAL_SIZE) {
    throw new Error("Image must be 5 MB or smaller");
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
  } catch {
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new Error("Unable to read image file");
    }
  }

  try {
    const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas is not available in this browser");

    ctx.drawImage(bitmap, 0, 0, width, height);

  const webpBlob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((b) => resolve(b), "image/webp", QUALITY);
  });

  let outputBlob: Blob;
  let mimeType: string;

  if (webpBlob && webpBlob.type === "image/webp") {
    outputBlob = webpBlob;
    mimeType = "image/webp";
  } else {
    const jpegBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), "image/jpeg", QUALITY);
    });
    if (!jpegBlob || jpegBlob.type !== "image/jpeg") {
      throw new Error("Image compression failed");
    }
    outputBlob = jpegBlob;
    mimeType = "image/jpeg";
  }

    bitmap.close();
    canvas.width = 0;
    canvas.height = 0;

    const optimizedFile = new File([outputBlob], file.name, { type: mimeType });

    return {
      blob: outputBlob,
      file: optimizedFile,
      mimeType,
      extension: extensionForMime(mimeType),
      originalSize: file.size,
      optimizedSize: outputBlob.size,
    };
  } catch (e) {
    try {
      bitmap.close();
    } catch {
      // ignore
    }
    throw e instanceof Error ? e : new Error("Image compression failed");
  }
}

export function isOptimizedOverTarget(size: number): boolean {
  return size > TARGET_SIZE;
}