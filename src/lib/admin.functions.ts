import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const PRINCIPAL_ADMIN_USER_ID = "ffc2624a-3811-493a-b7e4-fc53918c68ff";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Intentional, known business-facing messages that are safe to return to the browser.
const SAFE_BUSINESS_MESSAGES = new Set<string>([
  "Unauthorized: principal administrator access required.",
  "No registered user was found with that email. The user must register first.",
  "The selected user is not an ordinary admin.",
  "Please enter a valid email address.",
  "This user is already an ordinary admin.",
  "The principal administrator account cannot be added as an ordinary admin.",
  "The principal administrator account cannot be modified.",
  "The principal administrator account cannot be revoked.",
  "Unable to initialize the admin client.",
  "Unable to verify principal administrator access.",
  "Unable to load the ordinary admin list.",
  "Unable to resolve admin user emails.",
  "An unexpected error occurred while loading admin users.",
]);

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  // PostgreSQL unique_violation, as surfaced by PostgREST/Supabase.
  return code === "23505";
}

function safeMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) {
    const msg = error.message?.trim();
    if (msg && SAFE_BUSINESS_MESSAGES.has(msg)) return msg;
  }
  return fallback;
}

// Server-side only: log non-sensitive failure metadata for diagnostics (no secrets/PII/tokens).
// Server-side only: log stage and safe metadata (no secrets/PII/tokens/headers/full objects).
function logAdminFailure(stage: string, error: unknown): void {
  const err = error && typeof error === "object" ? (error as Record<string, unknown>) : undefined;
  const code =
    typeof err?.code === "string" || typeof err?.code === "number" ? err.code : undefined;
  const status = typeof err?.status === "number" ? err.status : undefined;
  console.error("[admin]", { stage, code, status });
}

async function getAdminClient() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

async function requirePrincipalCaller(callerUserId: string) {
  let supabaseAdmin: Awaited<ReturnType<typeof getAdminClient>>;
  try {
    supabaseAdmin = await getAdminClient();
  } catch (error) {
    logAdminFailure("admin_client_init", error);
    throw new Error("Unable to initialize the admin client.");
  }

  const { data, error } = await supabaseAdmin
    .from("admin_users")
    .select("role")
    .eq("user_id", callerUserId)
    .maybeSingle();
  if (error) {
    logAdminFailure("principal_verification", error);
    throw new Error("Unable to verify principal administrator access.");
  }
  if (!data || data.role !== "principal_admin") {
    throw new Error("Unauthorized: principal administrator access required.");
  }
  return supabaseAdmin;
}

async function resolveUserEmailById(
  supabaseAdmin: Awaited<ReturnType<typeof getAdminClient>>,
  userId: string,
): Promise<string | null> {
  let result: Awaited<ReturnType<typeof supabaseAdmin.auth.admin.getUserById>>;
  try {
    result = await supabaseAdmin.auth.admin.getUserById(userId);
  } catch (error) {
    logAdminFailure("email_resolution", error);
    throw new Error("Unable to resolve admin user emails.");
  }
  const { data, error } = result;
  if (error || !data?.user) {
    if (error) logAdminFailure("email_resolution", error);
    throw new Error("Unable to resolve admin user emails.");
  }
  return data.user.email ?? null;
}

async function findAuthUserByEmail(
  supabaseAdmin: Awaited<ReturnType<typeof getAdminClient>>,
  normalizedEmail: string,
) {
  const perPage = 200;
  let page = 1;
  for (let i = 0; i < 50; i += 1) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage });
    if (error) {
      throw new Error("Unable to look up the registered user.");
    }
    const users = data?.users ?? [];
    const match = users.find((u) => (u.email ?? "").trim().toLowerCase() === normalizedEmail);
    if (match) return match;
    const total = (data as { total?: number } | undefined)?.total;
    if (typeof total === "number") {
      if (page * perPage >= total) break;
    } else if (users.length < perPage) {
      break;
    }
    page += 1;
  }
  return null;
}

export const listAdminUsers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const callerUserId = context.userId;
    try {
      const supabaseAdmin = await requirePrincipalCaller(callerUserId);
      const { data, error } = await supabaseAdmin
        .from("admin_users")
        .select("user_id, role, created_at")
        .eq("role", "admin")
        .order("created_at", { ascending: true });
      if (error) {
        logAdminFailure("ordinary_admin_query", error);
        throw new Error("Unable to load the ordinary admin list.");
      }
      const rows = data ?? [];
      const admins = await Promise.all(
        rows.map(async (row) => ({
          user_id: row.user_id as string,
          role: row.role as string,
          created_at: row.created_at as string,
          email: await resolveUserEmailById(supabaseAdmin, row.user_id as string),
        })),
      );
      return { admins };
    } catch (error) {
      if (error instanceof Error && SAFE_BUSINESS_MESSAGES.has(error.message)) {
        throw error;
      }
      logAdminFailure("unexpected", error);
      throw new Error("An unexpected error occurred while loading admin users.");
    }
  });

export const addOrdinaryAdminByEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        email: z.string().trim().min(1).max(320),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const callerUserId = context.userId;
    try {
      const normalizedEmail = data.email.trim().toLowerCase();
      if (!EMAIL_RE.test(normalizedEmail)) {
        throw new Error("Please enter a valid email address.");
      }
      const supabaseAdmin = await requirePrincipalCaller(callerUserId);
      const authUser = await findAuthUserByEmail(supabaseAdmin, normalizedEmail);
      if (!authUser) {
        throw new Error(
          "No registered user was found with that email. The user must register first.",
        );
      }
      const targetUserId = authUser.id;
      if (targetUserId === PRINCIPAL_ADMIN_USER_ID) {
        throw new Error(
          "The principal administrator account cannot be added as an ordinary admin.",
        );
      }

      const { data: existing, error: existingError } = await supabaseAdmin
        .from("admin_users")
        .select("user_id, role")
        .eq("user_id", targetUserId)
        .maybeSingle();
      if (existingError) {
        throw new Error("Unable to verify the user's admin status.");
      }
      if (existing?.role === "admin") {
        throw new Error("This user is already an ordinary admin.");
      }
      if (existing?.role === "principal_admin") {
        throw new Error("The principal administrator account cannot be modified.");
      }

      const { error: insertError } = await supabaseAdmin
        .from("admin_users")
        .insert({ user_id: targetUserId, role: "admin" });
      if (insertError) {
        if (isUniqueViolation(insertError)) {
          throw new Error("This user is already an ordinary admin.");
        }
        throw new Error("Unable to add the admin user.");
      }
      return { success: true, user_id: targetUserId, email: authUser.email ?? normalizedEmail };
    } catch (error) {
      throw new Error(safeMessage(error, "Unable to add the admin user."));
    }
  });

export const revokeOrdinaryAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        userId: z.string().uuid(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const callerUserId = context.userId;
    try {
      const targetUserId = data.userId;
      if (targetUserId === PRINCIPAL_ADMIN_USER_ID) {
        throw new Error("The principal administrator account cannot be revoked.");
      }
      const supabaseAdmin = await requirePrincipalCaller(callerUserId);
      const { data: deleted, error } = await supabaseAdmin
        .from("admin_users")
        .delete()
        .eq("user_id", targetUserId)
        .eq("role", "admin")
        .select("user_id");
      if (error) {
        throw new Error("Unable to revoke admin access.");
      }
      if (!deleted || deleted.length === 0) {
        throw new Error("The selected user is not an ordinary admin.");
      }
      return { success: true, user_id: targetUserId };
    } catch (error) {
      throw new Error(safeMessage(error, "Unable to revoke admin access."));
    }
  });
