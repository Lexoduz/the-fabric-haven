import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";

type OrderRow = Database["public"]["Tables"]["orders"]["Row"];

const ORDER_STATUSES = ["placed", "processing", "dispatched", "delivered"] as const;

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

async function getAdminClient() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

async function requireAdminCaller(callerUserId: string) {
  const supabaseAdmin = await getAdminClient();
  const { data, error } = await supabaseAdmin
    .from("admin_users")
    .select("user_id, role")
    .eq("user_id", callerUserId)
    .maybeSingle();

  if (error || !data) {
    throw new Error("Unauthorized: administrator access required.");
  }
  return { supabaseAdmin, role: data.role as string };
}

async function resolveCustomerEmail(
  supabaseAdmin: Awaited<ReturnType<typeof getAdminClient>>,
  userId: string,
): Promise<string | null> {
  try {
    const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId);
    if (error || !data?.user) return null;
    return data.user.email ?? null;
  } catch {
    return null;
  }
}

export interface AdminOrderSummary {
  id: string;
  user_id: string;
  customer_email: string | null;
  status: string;
  subtotal: number;
  discount: number;
  total: number;
  shipping_address: string | null;
  created_at: string;
  item_count: number;
  payment_status: string | null;
  payment_method: string | null;
  payment_reference: string | null;
  payment_confirmed_at: string | null;
  payment_confirmed_by: string | null;
}

export interface AdminOrderDetail extends AdminOrderSummary {
  items: unknown[];
  payment_confirmed_by_email?: string | null;
}

export const listAdminOrders = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => {
    const raw = (input ?? {}) as Record<string, unknown>;
    return z
      .object({
        page: z.number().int().min(1).default(1),
        pageSize: z.number().int().min(1).max(100).default(20),
        status: z.enum(ORDER_STATUSES).optional(),
        search: z.string().trim().max(200).optional(),
      })
      .parse(raw);
  })
  .handler(async ({ data, context }) => {
    const callerUserId = context.userId;
    const { supabaseAdmin } = await requireAdminCaller(callerUserId);

    const page = data.page;
    const pageSize = data.pageSize;
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    let query = supabaseAdmin
      .from("orders")
      .select(
        "id, user_id, status, subtotal, discount, total, shipping_address, items, created_at, payment_method, payment_reference, payment_status, payment_confirmed_at, payment_confirmed_by",
        { count: "exact" },
      )
      .order("created_at", { ascending: false })
      .range(from, to);

    if (data.status) {
      query = query.eq("status", data.status);
    }

    if (data.search) {
      const term = data.search.replace(/[%_]/g, "\\$&");
      if (isUuid(data.search)) {
        query = query.eq("id", data.search);
      } else {
        query = query.ilike("shipping_address", `%${term}%`);
      }
    }

    const { data: rows, error, count } = await query;
    if (error) throw new Error("Unable to load orders.");

    const uniqueUserIds = Array.from(new Set((rows ?? []).map((r) => r.user_id)));
    const emailMap = new Map<string, string | null>();
    await Promise.all(
      uniqueUserIds.map(async (uid) => {
        emailMap.set(uid, await resolveCustomerEmail(supabaseAdmin, uid));
      }),
    );

    const orders: AdminOrderSummary[] = (rows ?? []).map((r: OrderRow) => ({
      id: r.id,
      user_id: r.user_id,
      customer_email: emailMap.get(r.user_id) ?? null,
      status: r.status,
      subtotal: Number(r.subtotal),
      discount: Number(r.discount),
      total: Number(r.total),
      shipping_address: r.shipping_address,
      created_at: r.created_at,
      item_count: Array.isArray(r.items) ? r.items.length : 0,
      payment_status: r.payment_status ?? null,
      payment_method: r.payment_method ?? null,
      payment_reference: r.payment_reference ?? null,
      payment_confirmed_at: r.payment_confirmed_at ?? null,
      payment_confirmed_by: r.payment_confirmed_by ?? null,
    }));

    return {
      orders,
      page,
      pageSize,
      total: count ?? orders.length,
      totalPages: Math.max(1, Math.ceil((count ?? orders.length) / pageSize)),
    };
  });

export const getAdminOrder = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => {
    const raw = (input ?? {}) as Record<string, unknown>;
    return z.object({ orderId: z.string().uuid() }).parse(raw);
  })
  .handler(async ({ data, context }) => {
    const callerUserId = context.userId;
    const { supabaseAdmin } = await requireAdminCaller(callerUserId);

    const { data: row, error } = await supabaseAdmin
      .from("orders")
      .select("*")
      .eq("id", data.orderId)
      .maybeSingle();

    if (error) throw new Error("Unable to load order.");
    if (!row) throw new Error("Order not found.");

    const customer_email = await resolveCustomerEmail(supabaseAdmin, row.user_id);

    const payment_confirmed_by_email =
      row.payment_confirmed_by && typeof row.payment_confirmed_by === "string"
        ? await resolveCustomerEmail(supabaseAdmin, row.payment_confirmed_by).catch(() => null)
        : null;

    const detail: AdminOrderDetail = {
      id: row.id,
      user_id: row.user_id,
      customer_email,
      status: row.status,
      subtotal: Number(row.subtotal),
      discount: Number(row.discount),
      total: Number(row.total),
      shipping_address: row.shipping_address,
      created_at: row.created_at,
      item_count: Array.isArray(row.items) ? row.items.length : 0,
      items: Array.isArray(row.items) ? row.items : [],
      payment_status: row.payment_status ?? null,
      payment_method: row.payment_method ?? null,
      payment_reference: row.payment_reference ?? null,
      payment_confirmed_at: row.payment_confirmed_at ?? null,
      payment_confirmed_by: row.payment_confirmed_by ?? null,
      payment_confirmed_by_email,
    };

    return detail;
  });

export interface ConfirmOrderPaymentResult {
  orderId: string;
  payment_status: string;
  payment_confirmed_at: string | null;
  payment_confirmed_by: string | null;
  already_confirmed: boolean;
}

export const confirmOrderPayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => {
    const raw = (input ?? {}) as Record<string, unknown>;
    return z.object({ orderId: z.string().uuid() }).parse(raw);
  })
  .handler(async ({ data, context }) => {
    const callerUserId = context.userId;
    const { supabaseAdmin } = await requireAdminCaller(callerUserId);

    const { data: rpcData, error } = await supabaseAdmin.rpc("confirm_order_payment", {
      p_order_id: data.orderId,
      p_admin_user_id: callerUserId,
    });

    if (error) throw new Error("Unable to confirm payment.");

    const result = (rpcData ?? {}) as Record<string, unknown>;
    return {
      orderId: String(result.order_id ?? data.orderId),
      payment_status: String(result.payment_status ?? ""),
      payment_confirmed_at:
        typeof result.payment_confirmed_at === "string" ? result.payment_confirmed_at : null,
      payment_confirmed_by:
        typeof result.payment_confirmed_by === "string" ? result.payment_confirmed_by : null,
      already_confirmed: Boolean(result.already_confirmed),
    } satisfies ConfirmOrderPaymentResult;
  });
