import velvet from "@/assets/p-crushed-panne-velvet.jpg";
import silk from "@/assets/p-silk-charmeuse.jpg";
import linen from "@/assets/p-washed-linen.jpg";
import cotton from "@/assets/p-organic-cotton-poplin.jpg";
import boucle from "@/assets/p-merino-wool-boucle.jpg";
import denim from "@/assets/p-indigo-denim.jpg";
import chiffon from "@/assets/p-chiffon-georgette.jpg";
import yarn from "@/assets/p-worsted-yarn-380.jpg";
import type { Tables } from "@/integrations/supabase/types";
import { supabase } from "@/integrations/supabase/client";
import type { SyntheticEvent } from "react";

export type Product = Tables<"products">;

const images: Record<string, string> = {
  "crushed-panne-velvet": velvet,
  "silk-charmeuse": silk,
  "washed-linen": linen,
  "organic-cotton-poplin": cotton,
  "merino-wool-boucle": boucle,
  "indigo-denim": denim,
  "chiffon-georgette": chiffon,
  "worsted-yarn-380": yarn,
};

export const productImage = (p: Pick<Product, "slug" | "image_url">) =>
  images[p.slug] ??
  (typeof p.image_url === "string" &&
  (p.image_url.startsWith("http://") || p.image_url.startsWith("https://"))
    ? p.image_url
    : velvet);

export const handleImageError = (event: SyntheticEvent<HTMLImageElement>) => {
  const img = event.currentTarget;
  if (img.dataset.fallbackApplied !== "true") {
    img.dataset.fallbackApplied = "true";
    img.src = velvet;
  }
};

export const money = (n: number) =>
  new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    maximumFractionDigits: 0,
    minimumFractionDigits: 0,
  }).format(n);

export async function withSignedProductImages(products: Product[]): Promise<Product[]> {
  return Promise.all(
    products.map(async (p) => {
      const path = p.image_url;
      if (!path || path.startsWith("http")) return p;
      try {
        const { data, error } = await supabase.storage
          .from("product-images")
          .createSignedUrl(path, 3600);
 if (error || !data) return { ...p, image_url: velvet };
 return { ...p, image_url: data.signedUrl };
      } catch {
  return { ...p, image_url: velvet };
      }
    }),
  );
}

export function bagTotals(subtotal: number) {
  const discount = 0;
  return { subtotal, discount, total: Math.round(subtotal * 100) / 100 };
}
