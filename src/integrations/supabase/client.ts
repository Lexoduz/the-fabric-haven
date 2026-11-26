// Browser-safe Supabase client. This module is imported by routes/components and
// must NEVER receive or forward secret/service-role keys. Do not add process.env
// fallbacks for client-resolved keys; Vite inlines VITE_* for the browser build.
import { createClient } from "@supabase/supabase-js";
import type { Database } from "./types";
import { brokeredPreviewStorage } from "./previewAuthStorage";

const SECRET_KEY_PREFIX = "sb_secret_";
const PUBLISHABLE_KEY_PREFIX = "sb_publishable_";

function isSecretApiKey(value: string): boolean {
  return value.startsWith(SECRET_KEY_PREFIX);
}

function isPublishableApiKey(value: string): boolean {
  // Accept new publishable keys and legacy anon/JWT-style keys for compatibility.
  return (
    value.startsWith(PUBLISHABLE_KEY_PREFIX) || (!value.startsWith("sb_") && value.length > 20)
  );
}

function assertBrowserSafeKey(key: string, source: string): void {
  if (isSecretApiKey(key)) {
    throw new Error(
      `[Supabase] Refusing to use a secret/service API key in a browser/client context (${source}). ` +
        "Use only VITE_SUPABASE_PUBLISHABLE_KEY (sb_publishable_...). Never expose sb_secret_ or service-role keys to the browser.",
    );
  }
  if (!isPublishableApiKey(key)) {
    throw new Error(
      `[Supabase] Invalid or non-publishable Supabase API key for browser/client use (${source}). ` +
        "Set VITE_SUPABASE_PUBLISHABLE_KEY to your project publishable key.",
    );
  }
}

function resolveSupabaseConfig(): { url: string; key: string } {
  // IMPORTANT: browser path must use Vite-injected VITE_* only. Never read secret
  // env vars here; never fall back to process.env for key selection in the client.
  const viteUrl = import.meta.env["VITE_SUPABASE_URL"] as string | undefined;
  const viteKey = import.meta.env["VITE_SUPABASE_PUBLISHABLE_KEY"] as string | undefined;

  if (typeof window !== "undefined") {
    if (!viteUrl || !viteKey) {
      const missing = [
        ...(!viteUrl ? ["VITE_SUPABASE_URL"] : []),
        ...(!viteKey ? ["VITE_SUPABASE_PUBLISHABLE_KEY"] : []),
      ];
      throw new Error(
        `Missing Supabase environment variable(s): ${missing.join(", ")}. Set them in your environment (VITE_*).`,
      );
    }
    assertBrowserSafeKey(viteKey, "VITE_SUPABASE_PUBLISHABLE_KEY");
    return { url: viteUrl, key: viteKey };
  }

  // SSR: prefer VITE_* (keeps a single project), fall back to server publishable
  // vars only. Never use service-role/secret keys for this shared client.
  const url = viteUrl || (typeof process !== "undefined" ? process.env["SUPABASE_URL"] : undefined);
  const key =
    viteKey ||
    (typeof process !== "undefined" ? process.env["SUPABASE_PUBLISHABLE_KEY"] : undefined);

  if (!url || !key) {
    const missing = [
      ...(!url ? ["SUPABASE_URL or VITE_SUPABASE_URL"] : []),
      ...(!key ? ["SUPABASE_PUBLISHABLE_KEY or VITE_SUPABASE_PUBLISHABLE_KEY"] : []),
    ];
    throw new Error(
      `Missing Supabase environment variable(s): ${missing.join(", ")}. Configure server publishable env vars.`,
    );
  }
  assertBrowserSafeKey(key, "SSR publishable key");
  return { url, key };
}

function createSupabaseFetch(supabaseKey: string): typeof fetch {
  return (input, init) => {
    const headers = new Headers(
      typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined,
    );

    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }

    // New Supabase API keys are opaque strings, not bearer JWTs.
    if (
      supabaseKey.startsWith(PUBLISHABLE_KEY_PREFIX) &&
      headers.get("Authorization") === `Bearer ${supabaseKey}`
    ) {
      headers.delete("Authorization");
    }

    // Defense-in-depth: never send a secret key in headers.
    if (isSecretApiKey(supabaseKey)) {
      throw new Error("[Supabase] Blocked request: secret API key cannot be used in client fetch.");
    }

    headers.set("apikey", supabaseKey);
    return fetch(input, { ...init, headers });
  };
}

function createSupabaseClient() {
  const { url, key } = resolveSupabaseConfig();

  return createClient<Database>(url, key, {
    global: {
      fetch: createSupabaseFetch(key),
    },
    auth: {
      storage: brokeredPreviewStorage(),
      persistSession: true,
      autoRefreshToken: true,
    },
  });
}

let _supabase: ReturnType<typeof createSupabaseClient> | undefined;

// Import the supabase client like this:
// import { supabase } from "@/integrations/supabase/client";
export const supabase = new Proxy({} as ReturnType<typeof createSupabaseClient>, {
  get(_, prop, receiver) {
    if (!_supabase) _supabase = createSupabaseClient();
    return Reflect.get(_supabase, prop, receiver);
  },
});
