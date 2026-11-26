import { useEffect, useState } from "react";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Session } from "@supabase/supabase-js";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { type Product, withSignedProductImages, money } from "./products";
import { placeOrder } from "./checkout.functions";

const GUEST_CART_KEY = "gsf:guest-cart:v1";
export const GUEST_CART_MERGE_PREFIX = "gsf:guest-cart-merged:";
const DEMO_GUEST_CART_KEY = "gsf:demo-guest-cart:v1";
const mergeLocks = new Set<string>();

export type GuestCartItem = {
  id: string;
  productId: string;
  quantity: number;
  color: string | null;
  saved_for_later: boolean;
  product: Product;
};

function loadGuestCart(): GuestCartItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(GUEST_CART_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as GuestCartItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveGuestCart(items: GuestCartItem[]) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(GUEST_CART_KEY, JSON.stringify(items));
  } catch {
    // ignore
  }
}

function clearGuestCart() {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(GUEST_CART_KEY);
  } catch {
    // ignore
  }
  window.dispatchEvent(new Event("gsf:guest-cart-updated"));
}

export function loadDemoGuestCart(): GuestCartItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(DEMO_GUEST_CART_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as GuestCartItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveDemoGuestCart(items: GuestCartItem[]) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(DEMO_GUEST_CART_KEY, JSON.stringify(items));
  } catch {
    // ignore
  }
  window.dispatchEvent(new Event("gsf:demo-guest-cart-updated"));
}

export function clearDemoGuestCart() {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(DEMO_GUEST_CART_KEY);
  } catch {
    // ignore
  }
  window.dispatchEvent(new Event("gsf:demo-guest-cart-updated"));
}

function isUuid(v: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

function demoProductWhatsappHref(item: GuestCartItem) {
  const p = item.product;
  const unit = p.unit || "unit";
  const price = Number(p.price) || 0;
  const lineTotal = price * item.quantity;
  const productUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/product/${encodeURIComponent(p.slug)}`
      : `/product/${encodeURIComponent(p.slug)}`;
  const message = `Hello Genera Sherif Fabrics Store! I would like to order this sample product:\n\nProduct: ${p.name}\nQuantity: ${item.quantity}\nMeasurement: ${unit}\nPrice: ${money(price)}\nEstimated total: ${money(lineTotal)}\nProduct link: ${productUrl}\n\nPlease confirm availability and provide payment and delivery details. Thank you.`;
  return `https://wa.me/2348035161972?text=${encodeURIComponent(message)}`;
}

function notifyDemoItemsRemaining(items: GuestCartItem[]) {
  if (items.length === 0) return;
  // Guest cart allows only 1 distinct product, but handle generally
  items.forEach((item) => {
    const href = demoProductWhatsappHref(item);
    toast("Sample product can't be transferred", {
      description: `${item.product.name} is a sample/demo product and cannot be added to your account cart. You can contact us on WhatsApp to order it.`,
      action: {
        label: "WhatsApp",
        onClick: () => {
          if (typeof window !== "undefined") window.open(href, "_blank", "noopener,noreferrer");
        },
      },
      duration: 5500,
      closeButton: true,
    });
  });
}

export async function mergeGuestCartToUser(userId: string): Promise<boolean> {
  if (typeof window === "undefined" || !userId) return true;
  if (mergeLocks.has(userId)) return true;

  const pendingCart = loadGuestCart();
  const existingDemo = loadDemoGuestCart();
  if (pendingCart.length === 0 && existingDemo.length === 0) {
    if (typeof window !== "undefined")
      window.localStorage.setItem(`${GUEST_CART_MERGE_PREFIX}${userId}`, "1");
    return true;
  }

  // If there are demo items preserved locally, remind the user (do not auto-clear)
  if (existingDemo.length > 0) {
    notifyDemoItemsRemaining(existingDemo);
  }
  if (pendingCart.length === 0) {
    if (typeof window !== "undefined")
      window.localStorage.setItem(`${GUEST_CART_MERGE_PREFIX}${userId}`, "1");
    return true;
  }

  mergeLocks.add(userId);
  // Work on a mutable pending list - remove each real item only after its Supabase op succeeds.
  let remaining: GuestCartItem[] = [...pendingCart];
  let transferredRealCount = 0;
  try {
    // Partition: demo/frontend-only items must never be sent to Supabase (product_id is UUID in cart_items)
    const demoItems = remaining.filter((item) => !isUuid(item.productId));
    const realItems = remaining.filter((item) => !!isUuid(item.productId));

    // Preserve demo items locally (merge with existing demo cart by productId)
    if (demoItems.length > 0) {
      const mergedDemo = [...loadDemoGuestCart()];
      for (const d of demoItems) {
        const idx = mergedDemo.findIndex((x) => x.productId === d.productId);
        if (idx >= 0) {
          mergedDemo[idx] = {
            ...mergedDemo[idx],
            quantity: mergedDemo[idx].quantity + d.quantity,
            color: d.color ?? mergedDemo[idx].color ?? null,
            product: d.product ?? mergedDemo[idx].product,
          };
        } else {
          mergedDemo.push(d);
        }
      }
      saveDemoGuestCart(mergedDemo);
      // Remove demo items from pending guest cart immediately (they are preserved separately)
      remaining = remaining.filter((i) => !demoItems.some((d) => d.id === i.id));
      saveGuestCart(remaining);
      window.dispatchEvent(new Event("gsf:guest-cart-updated"));
      notifyDemoItemsRemaining(demoItems);
    }

    // Transfer real products one by one; remove from pending only after each succeeds
    for (const item of realItems) {
      // Re-check in case it was already removed
      if (!remaining.some((r) => r.id === item.id)) continue;
      if (!item.productId || !Number.isFinite(item.quantity) || item.quantity < 1) {
        remaining = remaining.filter((r) => r.id !== item.id);
        saveGuestCart(remaining);
        continue;
      }

      // Validate the product still exists in the store; keep guest item if not.
      const { data: product, error: prodErr } = await supabase
        .from("products")
        .select("id")
        .eq("id", item.productId)
        .maybeSingle();
      if (prodErr) {
        if (import.meta.env.DEV)
          console.error("[guest-cart-merge] product lookup failed", {
            code: prodErr.code,
            message: prodErr.message,
            details: prodErr.details,
            hint: prodErr.hint,
          });
        throw prodErr;
      }
      if (!product) {
        // Leave this item in guest cart; do not discard.
        continue;
      }

      // Check for existing cart item (RLS ensures we only see this user's items)
      const { data: existing, error: selErr } = await supabase
        .from("cart_items")
        .select("id, quantity, color")
        .eq("user_id", userId)
        .eq("product_id", item.productId)
        .maybeSingle();

      if (selErr) {
        if (import.meta.env.DEV)
          console.error("[guest-cart-merge] select existing failed", {
            code: selErr.code,
            message: selErr.message,
            details: selErr.details,
            hint: selErr.hint,
          });
        throw selErr;
      }

      if (existing) {
        const nextQty = Math.max(1, (existing.quantity ?? 0) + item.quantity);
        const { error: updErr } = await supabase
          .from("cart_items")
          .update({
            quantity: nextQty,
            color: item.color ?? existing.color ?? null,
            saved_for_later: false,
          })
          .eq("id", existing.id)
          .eq("user_id", userId);
        if (updErr) {
          if (import.meta.env.DEV)
            console.error("[guest-cart-merge] update failed", {
              code: updErr.code,
              message: updErr.message,
              details: updErr.details,
              hint: updErr.hint,
            });
          throw updErr;
        }
      } else {
        const { error: insErr } = await supabase.from("cart_items").insert({
          user_id: userId,
          product_id: item.productId,
          quantity: item.quantity,
          color: item.color ?? null,
          saved_for_later: false,
        });
        if (insErr) {
          if (import.meta.env.DEV)
            console.error("[guest-cart-merge] insert failed", {
              code: insErr.code,
              message: insErr.message,
              details: insErr.details,
              hint: insErr.hint,
            });
          throw insErr;
        }
      }

      // Success for this real item -> remove from pending immediately to prevent duplicate on retry
      transferredRealCount += 1;
      remaining = remaining.filter((r) => r.id !== item.id);
      saveGuestCart(remaining);
      window.dispatchEvent(new Event("gsf:guest-cart-updated"));
    }

    if (remaining.length === 0) {
      clearGuestCart();
    } else {
      // Demo items or untransferred items remain - keep guest cart; do NOT mark fully transferred
      saveGuestCart(remaining);
      window.dispatchEvent(new Event("gsf:guest-cart-updated"));
    }
    if (transferredRealCount > 0) {
      toast.success("Cart updated", {
        description: "Your real product items were added to your account cart.",
      });
    }
    if (typeof window !== "undefined")
      window.localStorage.setItem(`${GUEST_CART_MERGE_PREFIX}${userId}`, "1");
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to merge guest cart";
    console.error("[guest-cart-merge] failed", err);
    // Persist current pending state (successfully transferred real items already removed)
    saveGuestCart(remaining);
    window.dispatchEvent(new Event("gsf:guest-cart-updated"));
    toast.error("Could not transfer guest cart", {
      description: `${message}. Your remaining guest cart items were kept.`,
    });
    return false;
  } finally {
    mergeLocks.delete(userId);
  }
}

export function useSession() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setReady(true);
    });
    return () => data.subscription.unsubscribe();
  }, []);
  return { session, user: session?.user ?? null, ready };
}

export const productsQuery = queryOptions({
  queryKey: ["products"],
  staleTime: 45 * 60 * 1000,
  refetchInterval: 50 * 60 * 1000,
  queryFn: async () => {
    const { data, error } = await supabase.from("products").select("*").order("created_at");
    if (error) throw error;
    const base = (data as Product[]) ?? [];
    return await withSignedProductImages(base);
  },
});

export type CartRow = {
  id: string;
  quantity: number;
  color: string | null;
  saved_for_later: boolean;
  product: Product;
};

export function useCart(userId?: string) {
  const [guestCart, setGuestCart] = useState<GuestCartItem[]>(() => loadGuestCart());

  useEffect(() => {
    const handler = () => setGuestCart(loadGuestCart());
    if (typeof window !== "undefined") {
      window.addEventListener("storage", handler);
      window.addEventListener("gsf:guest-cart-updated", handler as EventListener);
    }
    return () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("storage", handler);
        window.removeEventListener("gsf:guest-cart-updated", handler as EventListener);
      }
    };
  }, []);

  return useQuery({
    queryKey: ["cart", userId ?? "guest"],
    queryFn: async () => {
      if (userId) {
        const { data, error } = await supabase
          .from("cart_items")
          .select("id, quantity, color, saved_for_later, product:products(*)")
          .order("created_at");
        if (error) throw error;
        const rows = data as unknown as CartRow[];
        return Promise.all(
          rows.map(async (r) => ({
            ...r,
            product: (await withSignedProductImages([r.product]))[0],
          })),
        );
      }
      const items = loadGuestCart();
      return items;
    },
  });
}

export function useFavorites(userId?: string) {
  return useQuery({
    queryKey: ["favorites", userId],
    enabled: !!userId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("favorites")
        .select("product_id, product:products(*)");
      if (error) throw error;
      const rows = data as unknown as { product_id: string; product: Product }[];
      return Promise.all(
        rows.map(async (r) => ({ ...r, product: (await withSignedProductImages([r.product]))[0] })),
      );
    },
  });
}

export function useStoreActions(userId?: string) {
  const qc = useQueryClient();
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["cart"] });
    qc.invalidateQueries({ queryKey: ["favorites"] });
    qc.invalidateQueries({ queryKey: ["orders"] });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("gsf:guest-cart-updated"));
    }
  };
  const need = () => {
    if (!userId) {
      toast("Please sign in first", {
        description: "Your bag and favorites are saved to your account.",
      });
      throw new Error("not signed in");
    }
    return userId;
  };

  const addToBag = useMutation({
    mutationFn: async (v: {
      productId: string;
      quantity: number;
      color?: string | null | undefined;
      product?: Product;
    }) => {
      if (!userId) {
        const cart = loadGuestCart();
        // Check if adding different product
        if (cart.length > 0) {
          const existingProductId = cart[0].productId;
          if (existingProductId !== v.productId) {
            toast.error("Guest can only order one product", {
              description: "Please sign up or log in to add different products.",
            });
            throw new Error("guest single product only");
          }
          // Update quantity for same product
          const updated = cart.map((item) =>
            item.productId === v.productId
              ? { ...item, quantity: item.quantity + v.quantity, color: v.color ?? item.color }
              : item,
          );
          saveGuestCart(updated);
          return;
        }
        // Add new product (first product for guest)
        if (!v.product) {
          throw new Error("product required for guest cart");
        }
        const newItem: GuestCartItem = {
          id: `guest-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
          productId: v.productId,
          quantity: v.quantity,
          color: v.color ?? null,
          saved_for_later: false,
          product: v.product,
        };
        saveGuestCart([newItem]);
        return;
      }
      // Authenticated path: never send demo/non-UUID product IDs to Supabase (cart_items.product_id is UUID)
      if (!isUuid(v.productId)) {
        const p = v.product;
        if (p) {
          const item: GuestCartItem = {
            id: `demo-${p.id}`,
            productId: v.productId,
            quantity: v.quantity,
            color: v.color ?? null,
            saved_for_later: false,
            product: p,
          };
          const href = demoProductWhatsappHref(item);
          toast("Sample product can't be added to your account cart", {
            description: `${p.name} is a sample/demo product and cannot be added to your Supabase cart. You can order it via WhatsApp.`,
            action: {
              label: "WhatsApp",
              onClick: () => {
                if (typeof window !== "undefined")
                  window.open(href, "_blank", "noopener,noreferrer");
              },
            },
            duration: 7000,
            closeButton: true,
          });
        } else {
          toast("Sample product can't be added to your account cart", {
            description:
              "Sample/demo products cannot be added to your account cart. Please contact us on WhatsApp to order.",
            duration: 6000,
            closeButton: true,
          });
        }
        return;
      }
      const uid = need();
      const { data: existing } = await supabase
        .from("cart_items")
        .select("id, quantity")
        .eq("product_id", v.productId)
        .maybeSingle();
      if (existing) {
        const { error } = await supabase
          .from("cart_items")
          .update({
            quantity: existing.quantity + v.quantity,
            color: v.color ?? null,
            saved_for_later: false,
          })
          .eq("id", existing.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from("cart_items").insert({
          user_id: uid,
          product_id: v.productId,
          quantity: v.quantity,
          color: v.color ?? null,
        });
        if (error) throw error;
      }
    },
    onSuccess: () => {
      toast.success("Added to your bag");
      refresh();
    },
    onError: (e: Error) => {
      if (e.message === "guest single product only") {
        // toast already shown
        return;
      }
      toast.error(e.message);
    },
  });

  const updateItem = useMutation({
    mutationFn: async (v: { id: string; quantity?: number; saved_for_later?: boolean }) => {
      if (!userId) {
        const cart = loadGuestCart();
        if (v.quantity !== undefined && v.quantity < 1) {
          const updated = cart.filter((item) => item.id !== v.id);
          saveGuestCart(updated);
          return;
        }
        const updated = cart.map((item) => (item.id === v.id ? { ...item, ...v } : item));
        saveGuestCart(updated);
        return;
      }
      if (v.quantity !== undefined && v.quantity < 1) {
        const { error } = await supabase.from("cart_items").delete().eq("id", v.id);
        if (error) throw error;
        return;
      }
      const { id, ...patch } = v;
      const { error } = await supabase.from("cart_items").update(patch).eq("id", id);
      if (error) throw error;
    },
    onSuccess: refresh,
  });

  const removeItem = useMutation({
    mutationFn: async (id: string) => {
      if (!userId) {
        const cart = loadGuestCart();
        const updated = cart.filter((item) => item.id !== id);
        saveGuestCart(updated);
        return;
      }
      const { error } = await supabase.from("cart_items").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: refresh,
  });

  const toggleFavorite = useMutation({
    mutationFn: async (v: { productId: string; on: boolean; product?: Product }) => {
      // Authenticated path: never send demo/non-UUID product IDs to Supabase (favorites.product_id is UUID)
      if (!isUuid(v.productId)) {
        toast("Sample product can't be saved to favorites", {
          description: "Sample/demo products cannot be saved to your account favorites.",
          duration: 5500,
          closeButton: true,
        });
        return;
      }
      const uid = need();
      const { error } = v.on
        ? await supabase.from("favorites").insert({ user_id: uid, product_id: v.productId })
        : await supabase.from("favorites").delete().eq("product_id", v.productId);
      if (error) throw error;
    },
    onSuccess: refresh,
  });

  const checkout = useMutation({
    mutationFn: async (v: { items: CartRow[]; address: string }) => {
      if (!userId) {
        throw new Error("Guest checkout via WhatsApp only");
      }
      need();
      await placeOrder({
        data: {
          cartItemIds: v.items.map((i) => i.id),
          address: v.address,
        },
      });
    },
    onSuccess: (data) => {
      if ((data as { cartCleared?: boolean; warning?: string })?.cartCleared === false) {
        toast.success("Order placed!", {
          description:
            (data as { warning?: string }).warning ??
            "Order saved but cart could not be cleared. Please refresh.",
        });
      } else {
        toast.success("Order placed!");
      }
      refresh();
    },
    onError: (e: Error) => {
      if (e.message === "Guest checkout via WhatsApp only") {
        toast.error("Guest checkout", {
          description: "Please use the WhatsApp checkout button on the product page.",
        });
        return;
      }
      toast.error(e.message);
    },
  });

  return { addToBag, updateItem, removeItem, toggleFavorite, checkout };
}

export function useProductReviews(productId: string, userId?: string) {
  const publishedReviews = useQuery({
    queryKey: ["product-reviews", productId, "published"],
    enabled: !!productId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("product_reviews")
        .select("id, product_id, user_id, rating, comment, author_name, created_at")
        .eq("product_id", productId)
        .eq("status", "published")
        .order("created_at", { ascending: false });

      if (error) throw error;
      return data;
    },
  });

  const ownReview = useQuery({
    queryKey: ["product-reviews", productId, "own", userId],
    enabled: !!productId && !!userId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("product_reviews")
        .select("id, product_id, user_id, rating, comment, author_name, created_at")
        .eq("product_id", productId)
        .eq("user_id", userId!)
        .maybeSingle();

      if (error) throw error;
      return data;
    },
  });

  return {
    reviews: publishedReviews.data ?? [],
    ownReview: ownReview.data ?? null,
    isLoading: publishedReviews.isLoading || ownReview.isLoading,
    error: publishedReviews.error ?? ownReview.error,
  };
}

export function useSubmitProductReview(userId?: string) {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: async (review: {
      productId: string;
      rating: number;
      comment: string;
      authorName?: string;
    }) => {
      if (!userId) {
        throw new Error("Please sign in to submit a review.");
      }

      if (!isUuid(review.productId)) {
        throw new Error("Reviews are only available for real store products.");
      }

      if (!Number.isInteger(review.rating) || review.rating < 1 || review.rating > 5) {
        throw new Error("Please select a rating from 1 to 5 stars.");
      }

      const comment = review.comment.trim();

      if (comment.length < 1 || comment.length > 2000) {
        throw new Error("Your review must contain between 1 and 2,000 characters.");
      }

      const { error } = await supabase.from("product_reviews").insert({
        product_id: review.productId,
        user_id: userId,
        rating: review.rating,
        comment,
        author_name: review.authorName?.trim().slice(0, 80) || "Customer",
      });

      if (error?.code === "23505") {
        throw new Error("You have already reviewed this product.");
      }

      if (error) throw error;
    },

    onSuccess: (_data, variables) => {
      toast.success("Your review has been submitted.");
      qc.invalidateQueries({
        queryKey: ["product-reviews", variables.productId],
      });
      qc.invalidateQueries({ queryKey: ["products"] });
    },

    onError: (error: Error) => {
      toast.error(error.message || "Could not submit your review.");
    },
  });
}
