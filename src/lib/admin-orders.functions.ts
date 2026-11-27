import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Json } from "@/integrations/supabase/types";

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
    .select("user_id")
    .eq("user_id", callerUserId)
    .maybeSingle();

  if (error || !data) {
    throw new Error("Unauthorized: administrator access required.");
  }
  return supabaseAdmin;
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
}

export interface AdminOrderDetail extends AdminOrderSummary {
  items: Json;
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
    const supabaseAdmin = await requireAdminCaller(callerUserId);

    const page = data.page;
    const pageSize = data.pageSize;
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    let query = supabaseAdmin
      .from("orders")
      .select(
        "id, user_id, status, subtotal, discount, total, shipping_address, items, created_at",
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

    const orders: AdminOrderSummary[] = (rows ?? []).map((r) => ({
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
    const supabaseAdmin = await requireAdminCaller(callerUserId);

    const { data: row, error } = await supabaseAdmin
      .from("orders")
      .select("*")
      .eq("id", data.orderId)
      .maybeSingle();

    if (error) throw new Error("Unable to load order.");
    if (!row) throw new Error("Order not found.");

    const customer_email = await resolveCustomerEmail(supabaseAdmin, row.user_id);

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
      items: row.items,
    };

    return detail;
  });
