import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const getImageKitUploadAuth = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const { data: adminRow, error: adminErr } = await supabase
      .from("admin_users")
      .select("user_id")
      .eq("user_id", userId)
      .maybeSingle();
    if (adminErr || !adminRow) throw new Error("Unauthorized: administrator access required.");
const privateKey = env.IMAGEKIT_PRIVATE_API_KEY;
const publicKey = env.IMAGEKIT_PUBLIC_KEY;
    if (!privateKey || !publicKey) {
      throw new Error("ImageKit upload is not configured on the server.");
    }
    const token = crypto.randomUUID();
    const expire = Math.floor(Date.now() / 1000) + 600;
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(privateKey),
      { name: "HMAC", hash: "SHA-1" },
      false,
      ["sign"],
    );
    const signatureBuffer = await crypto.subtle.sign(
      "HMAC",
      key,
      encoder.encode(token + String(expire)),
    );
    const signature = Array.from(new Uint8Array(signatureBuffer))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    return { token, expire, signature, publicKey };
  });