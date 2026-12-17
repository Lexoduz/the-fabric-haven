import { createFileRoute, Link, notFound, useRouter } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ChevronLeft, Heart, MessageCircle, ShoppingBag, Star } from "lucide-react";
import {
  productsQuery,
  useFavorites,
  useSession,
  useStoreActions,
  useProductReviews,
  useSubmitProductReview,
} from "@/lib/store";
import { handleImageError, money, productImage } from "@/lib/products";

export const Route = createFileRoute("/product/$slug")({
  loader: async ({ context, params }) => {
    const all = await context.queryClient.ensureQueryData(productsQuery);
    const p = all.find((x) => x.slug === params.slug);
    if (!p) throw notFound();
    return { name: p.name, description: p.description };
  },
  head: ({ loaderData }) => ({
    meta: [
      { title: loaderData ? `${loaderData.name} — Fabrico` : "Fabric — Fabrico" },
      { name: "description", content: loaderData?.description ?? "Premium fabric by the yard." },
      {
        property: "og:title",
        content: loaderData ? `${loaderData.name} — Fabrico` : "Fabric — Fabrico",
      },
      {
        property: "og:description",
        content: loaderData?.description ?? "Premium fabric by the yard.",
      },
    ],
  }),
  component: ProductPage,
});

function ProductPage() {
  const { slug } = Route.useParams();
  const router = useRouter();
  const { data: products } = useSuspenseQuery(productsQuery);
  const p = products.find((x) => x.slug === slug);
  if (!p) throw notFound();
  const { user } = useSession();
  const { data: favs } = useFavorites(user?.id);
  const { addToBag, toggleFavorite } = useStoreActions(user?.id);
  const { reviews, ownReview, isLoading: reviewsLoading } = useProductReviews(p.id, user?.id);
  const submitReview = useSubmitProductReview(user?.id);
  const [color, setColor] = useState(p.colors[0] ?? null);
  const [qty, setQty] = useState(1);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewComment, setReviewComment] = useState("");
  const fav = !!favs?.some((f) => f.product_id === p.id);
  const swatches = products.filter((x) => x.id !== p.id).slice(0, 6);

  const productUrl = typeof window !== "undefined" ? window.location.href : "";
  const whatsappMessage = `Hello Genera Sherif Fabrics Store! I'm interested in ${p.name}. Product page: ${productUrl}. Could you please provide more information about this product?`;
  const whatsappHref = `https://wa.me/2348035161972?text=${encodeURIComponent(whatsappMessage)}`;

  const unit = p.unit || "unit";
  const price = Number(p.price) || 0;
  const lineTotal = price * qty;
  const guestWhatsappMessage = `Hello Genera Sherif Fabrics Store! I would like to order:\n\nProduct: ${p.name}\nQuantity: ${qty}\nMeasurement: ${unit}\nPrice: ${money(price)}\nEstimated total: ${money(lineTotal)}\nProduct link: ${productUrl}\n\nPlease confirm availability and provide payment and delivery details. Thank you.`;
  const guestWhatsappHref = `https://wa.me/2348035161972?text=${encodeURIComponent(guestWhatsappMessage)}`;

  return (
    <div className="mx-auto max-w-6xl md:grid md:grid-cols-2 md:gap-10 md:px-6 md:pt-8">
      <div className="relative bg-card md:rounded-3xl md:shadow-soft">
        <div className="absolute inset-x-4 top-4 z-10 flex justify-between">
          <button
            onClick={() => router.history.back()}
            aria-label="Back"
            className="grid size-10 place-items-center rounded-full bg-card shadow-soft"
          >
            <ChevronLeft className="size-5" />
          </button>
          <Link
            to="/bag"
            aria-label="Bag"
            className="grid size-10 place-items-center rounded-full bg-card shadow-soft"
          >
            <ShoppingBag className="size-4" />
          </Link>
        </div>
        <img
          key={p.id}
          src={productImage(p)}
          alt={p.name}
onError={handleImageError}
          width={816}
          height={816}
          className="aspect-square w-full animate-rise object-cover md:rounded-3xl"
        />
        <div className="no-scrollbar flex gap-2 overflow-x-auto p-4">
          {swatches.map((s) => (
            <Link
              key={s.id}
              to="/product/$slug"
              params={{ slug: s.slug }}
              className="shrink-0 overflow-hidden rounded-xl ring-primary transition hover:ring-2"
            >
              <img
                src={productImage(s)}
                alt={s.name}
onError={handleImageError}
                width={56}
                height={56}
                loading="lazy"
                className="size-14 object-cover"
              />
            </Link>
          ))}
        </div>
      </div>

      <div className="px-5 pt-5 pb-28 md:pb-8 md:pt-0">
        <div className="flex items-start justify-between gap-3">
          <h1 className="text-2xl font-extrabold leading-tight md:text-4xl">
            {p.name} {p.brand && <span className="text-muted-foreground">by {p.brand}</span>}
          </h1>
          <button
            onClick={() => toggleFavorite.mutate({ productId: p.id, on: !fav, product: p })}
            aria-label="Save for later"
            className="grid size-11 shrink-0 place-items-center rounded-full bg-card shadow-soft transition active:scale-90"
          >
            <Heart className={`size-5 ${fav ? "fill-sale text-sale" : ""}`} />
          </button>
        </div>
        <div className="mt-3 flex items-center justify-between">
          <p className="text-2xl font-extrabold">{money(p.price)}</p>
          <p className="flex items-center gap-1 text-sm font-semibold">
            <Star className="size-4 fill-star text-star" />
            {p.rating} <span className="text-muted-foreground">({p.reviews} reviews)</span>
          </p>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-6">
          <div className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground">Color</span>
            <div className="flex gap-2">
              {p.colors.map((c) => (
                <button
                  key={c}
                  onClick={() => setColor(c)}
                  aria-label={`Color ${c}`}
                  className={`size-7 rounded-full border-2 transition-transform ${color === c ? "scale-110 border-primary" : "border-card"}`}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground">Quantity</span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setQty((q) => Math.max(1, q - 1))}
                aria-label="Decrease quantity"
                className="grid size-8 place-items-center rounded-full bg-muted"
              >
                -
              </button>
              <span className="w-8 text-center text-sm font-bold">{qty}</span>
              <button
                onClick={() => setQty((q) => q + 1)}
                aria-label="Increase quantity"
                className="grid size-8 place-items-center rounded-full bg-ink text-ink-foreground"
              >
                +
              </button>
              <span className="text-xs text-muted-foreground">({unit})</span>
            </div>
          </div>
        </div>

        <h2 className="mt-6 font-extrabold">Description</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{p.description}</p>
        <section className="mt-8 border-t border-border pt-6">
          <h2 className="text-xl font-extrabold">Customer Reviews</h2>

          <div className="mt-2 flex items-center gap-2 text-sm">
            <Star className="size-4 fill-star text-star" />
            <span className="font-bold">{p.rating}</span>
            <span className="text-muted-foreground">({p.reviews} reviews)</span>
          </div>

          {reviewsLoading ? (
            <p className="mt-4 text-sm text-muted-foreground">Loading reviews...</p>
          ) : reviews.length === 0 ? (
            <p className="mt-4 text-sm text-muted-foreground">
              No customer reviews yet. Be the first to review this product.
            </p>
          ) : (
            <div className="mt-4 space-y-4">
              {reviews.map((review) => (
                <article key={review.id} className="rounded-xl bg-card p-4">
                  <div className="flex items-center justify-between gap-3">
                    <p className="font-bold">{review.author_name}</p>
                    <span className="text-xs text-muted-foreground">
                      {new Date(review.created_at).toLocaleDateString()}
                    </span>
                  </div>
                  <div className="mt-2 flex gap-1" aria-label={`${review.rating} out of 5 stars`}>
                    {Array.from({ length: 5 }, (_, index) => (
                      <Star
                        key={index}
                        className={`size-4 ${
                          index < review.rating ? "fill-star text-star" : "text-muted-foreground"
                        }`}
                      />
                    ))}
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">
                    {review.comment}
                  </p>
                </article>
              ))}
            </div>
          )}

          <div className="mt-6 rounded-xl bg-card p-4">
            <h3 className="font-extrabold">Write a Review</h3>

            {!user ? (
              <p className="mt-2 text-sm text-muted-foreground">
                Please{" "}
                <Link to="/auth" className="font-bold text-primary underline">
                  sign in
                </Link>{" "}
                to write a review.
              </p>
            ) : ownReview ? (
              <p className="mt-2 text-sm text-muted-foreground">
                You have already submitted a review for this product. Thank you for sharing your
                experience.
              </p>
            ) : (
              <form
                className="mt-4 space-y-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitReview.mutate(
                    {
                      productId: p.id,
                      rating: reviewRating,
                      comment: reviewComment,
                      authorName: user.user_metadata?.["full_name"] || user.email || "Customer",
                    },
                    {
                      onSuccess: () => {
                        setReviewComment("");
                        setReviewRating(5);
                      },
                    },
                  );
                }}
              >
                <div>
                  <label className="block text-sm font-semibold">Your Rating</label>
                  <div className="mt-2 flex gap-2">
                    {Array.from({ length: 5 }, (_, index) => {
                      const rating = index + 1;
                      return (
                        <button
                          key={rating}
                          type="button"
                          onClick={() => setReviewRating(rating)}
                          aria-label={`Rate ${rating} out of 5`}
                          aria-pressed={reviewRating === rating}
                          className="rounded p-1"
                        >
                          <Star
                            className={`size-7 ${
                              rating <= reviewRating
                                ? "fill-star text-star"
                                : "text-muted-foreground"
                            }`}
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label htmlFor="product-review-comment" className="block text-sm font-semibold">
                    Your Review
                  </label>
                  <textarea
                    id="product-review-comment"
                    value={reviewComment}
                    onChange={(event) => setReviewComment(event.target.value.slice(0, 2000))}
                    maxLength={2000}
                    required
                    rows={4}
                    placeholder="Share your experience with this product..."
                    className="mt-2 w-full rounded-xl border border-border bg-background p-3 text-sm outline-none focus:ring-2 focus:ring-primary"
                  />
                  <p className="mt-1 text-right text-xs text-muted-foreground">
                    {reviewComment.length}/2000 characters
                  </p>
                </div>

                <button
                  type="submit"
                  disabled={submitReview.isPending || !reviewComment.trim()}
                  className="w-full rounded-full bg-primary py-3 font-bold text-primary-foreground disabled:opacity-50"
                >
                  {submitReview.isPending ? "Submitting..." : "Submit Review"}
                </button>
              </form>
            )}
          </div>
        </section>

        <div className="fixed inset-x-0 bottom-20 z-30 flex flex-col gap-2 bg-background/90 px-5 py-3 backdrop-blur md:static md:mt-8 md:flex-row md:items-center md:bg-transparent md:p-0">
          <button
            onClick={() => addToBag.mutate({ productId: p.id, quantity: qty, color, product: p })}
            disabled={addToBag.isPending || !p.is_in_stock}
            className="flex w-full items-center justify-center gap-2 rounded-full bg-primary py-3.5 font-bold text-primary-foreground shadow-lift transition-transform hover:scale-[1.02] active:scale-95 disabled:opacity-60 md:flex-1"
          >
            {p.is_in_stock ? (<><ShoppingBag className="size-4" /> {user ? "Add to Cart" : "Add to Bag"}</>) : (<>Out of Stock</>)}
          </button>
          <a
            href={user ? whatsappHref : guestWhatsappHref}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={user ? "Enquire on WhatsApp" : "Order via WhatsApp"}
            className="flex w-full items-center justify-center gap-2 rounded-full bg-[#25D366] py-3.5 font-bold text-white shadow-lift transition-transform hover:scale-[1.02] active:scale-95 md:w-auto md:px-6"
          >
            <MessageCircle className="size-4" />{" "}
            {user ? "Enquire on WhatsApp" : "Order via WhatsApp"}
          </a>
        </div>
      </div>
    </div>
  );
}
