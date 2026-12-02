// Server-side Supabase client with service role key - bypasses RLS.
// SECURITY: ONLY for trusted server-side operations. This module must never be
// imported by browser routes/components or bundled for the client.
// Preferred usage inside server handlers:
//   const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
import { createClient } from "@supabase/supabase-js";
import type { Database } from "./types";
import { env } from "cloudflare:workers";

function assertServerOnly(): void {
  if (typeof window !== "undefined") {
    throw new Error(
      "[Supabase] client.server.ts was loaded in a browser context. This is a security violation; service-role keys must never reach the client.",
    );
  }
}

function isNewSupabaseApiKey(value: string): boolean {
  return value.startsWith("sb_publishable_") || value.startsWith("sb_secret_");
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
      isNewSupabaseApiKey(supabaseKey) &&
      headers.get("Authorization") === `Bearer ${supabaseKey}`
    ) {
      headers.delete("Authorization");
    }

    headers.set("apikey", supabaseKey);
    return fetch(input, { ...init, headers });
  };
}

function createSupabaseAdminClient() {
  assertServerOnly();
  if (typeof process === "undefined") {
    throw new Error("[Supabase] Server environment unavailable for admin client.");
  }

 const SUPABASE_URL = env.SUPABASE_URL;
 const SUPABASE_SERVICE_ROLE_KEY = env.SUPABASE_SERVICE_ROLE_KEY;

  // Defense-in-depth: never read a Vite/browser-exposed variable for service role.
 const leakedViteKey = env.VITE_SUPABASE_SERVICE_ROLE_KEY;
  if (leakedViteKey) {
    throw new Error(
      "[Supabase] VITE_SUPABASE_SERVICE_ROLE_KEY is set. Service-role keys must not use the VITE_ prefix (Vite can expose VITE_* to clients). Remove it.",
    );
  }

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    const missing = [
      ...(!SUPABASE_URL ? ["SUPABASE_URL"] : []),
      ...(!SUPABASE_SERVICE_ROLE_KEY ? ["SUPABASE_SERVICE_ROLE_KEY"] : []),
    ];
    const message = `Missing Supabase environment variable(s): ${missing.join(", ")}. Configure server-only env vars (never VITE_*).`;
    throw new Error(`[Supabase] ${message}`);
  }

  return createClient<Database>(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    global: {
      fetch: createSupabaseFetch(SUPABASE_SERVICE_ROLE_KEY),
    },
    auth: {
      storage: undefined,
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

let _supabaseAdmin: ReturnType<typeof createSupabaseAdminClient> | undefined;

export const supabaseAdmin = new Proxy({} as ReturnType<typeof createSupabaseAdminClient>, {
  get(_, prop, receiver) {
    assertServerOnly();
    if (!_supabaseAdmin) _supabaseAdmin = createSupabaseAdminClient();
    return Reflect.get(_supabaseAdmin, prop, receiver);
  },
});





