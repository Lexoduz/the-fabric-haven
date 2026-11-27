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
  unit: z.string().trim().max(50).optional(),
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

    const { id, ...input } = data;
    const payload = {
      slug: input.slug,
      name: input.name,
      category: input.category,
      price: input.price,
      ...(input.brand !== undefined ? { brand: input.brand } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.unit !== undefined ? { unit: input.unit } : {}),
      ...(input.colors !== undefined ? { colors: input.colors } : {}),
      ...(input.image_url !== undefined ? { image_url: input.image_url } : {}),
      ...(input.rating !== undefined ? { rating: input.rating } : {}),
      ...(input.reviews !== undefined ? { reviews: input.reviews } : {}),
    };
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
    return { id: row.id };
  });
