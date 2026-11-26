import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const productPayload = z.object({
  id: z.string().uuid().optional(),
  slug: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(200),
  brand: z.string().trim().max(200).optional().nullable(),
  category: z.string().trim().min(1).max(100),
  description: z.string().trim().max(2000).optional().nullable(),
  price: z.number().finite().nonnegative().int(),
  unit: z.string().trim().max(50).optional().nullable(),
  colors: z.array(z.string()).optional(),
  image_url: z.string().trim().max(1000).optional().nullable(),
  rating: z.number().finite().optional().nullable(),
  reviews: z.number().int().nonnegative().optional().nullable(),
});

export const saveProduct = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => productPayload.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: adminRow, error: adminErr } = await supabase
      .from("admin_users")
      .select("user_id")
      .eq("user_id", userId)
      .maybeSingle();
    if (adminErr || !adminRow) throw new Error("Unauthorized: administrator access required.");

    const { id, ...payload } = data;
    if (id) {
      const { error } = await supabase.from("products").update(payload).eq("id", id);
      if (error) throw new Error(error.message);
      return { id };
    }
    const { data: row, error } = await supabase
      .from("products")
      .insert(payload)
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return { id: row.id as string };
  });
