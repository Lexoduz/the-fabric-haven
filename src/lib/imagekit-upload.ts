export interface ImageKitUploadAuth {
  token: string;
  expire: number;
  signature: string;
  publicKey: string;
}

const UPLOAD_ENDPOINT = "https://upload.imagekit.io/api/v1/files/upload";

export async function uploadToImageKit(
  file: File,
  auth: ImageKitUploadAuth,
  fileName: string,
): Promise<string> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("fileName", fileName);
  formData.append("publicKey", auth.publicKey);
  formData.append("token", auth.token);
  formData.append("expire", String(auth.expire));
  formData.append("signature", auth.signature);
  let response: Response;
  try {
    response = await fetch(UPLOAD_ENDPOINT, { method: "POST", body: formData });
  } catch {
    throw new Error("Image upload failed. Please try again.");
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error("Image upload failed. Please try again.");
  }
  if (!response.ok) {
    const message =
      data && typeof data === "object" && "message" in data && typeof data.message === "string"
        ? data.message
        : "Image upload failed. Please try again.";
    throw new Error(message);
  }
  if (!data || typeof data !== "object" || !("url" in data)) {
    throw new Error("Image upload failed. Please try again.");
  }
  const url = (data as { url?: unknown }).url;
  if (typeof url !== "string" || !url.trim()) {
    throw new Error("Image upload failed. Please try again.");
  }
  return url;
}