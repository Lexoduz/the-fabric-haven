import { createFileRoute } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { ProductCard } from "@/components/ProductCard";
import { productsQuery, useFavorites, useSession, useStoreActions } from "@/lib/store";

export const Route = createFileRoute("/search")({
  head: () => ({
    meta: [
      { title: "Search — Genera Sherif Fabrics Store" },
      {
        name: "description",
        content: "Search fabrics by name, colour, material, category and more.",
      },
    ],
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(productsQuery),
  component: SearchPage,
});

const DEPARTMENTS = [
  "Fabrics",
  "Ready to Wear",
  "Men Shoes",
  "Men Caps",
  "Perfumes",
  "Men Accessories",
] as const;
function productDepartment(p: { category: string }) {
  return (DEPARTMENTS as readonly string[]).includes(p.category) ? p.category : "Fabrics";
}

function SearchPage() {
  const { data: products } = useSuspenseQuery(productsQuery);
  const { user } = useSession();
  const { data: favs } = useFavorites(user?.id);
  const { addToBag, toggleFavorite } = useStoreActions(user?.id);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string | null>(null);

  const favSet = new Set(favs?.map((f) => f.product_id));

  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    return products.filter((p) => {
      if (cat && productDepartment(p) !== cat) return false;
      if (!term) return true;
      const haystack = [
        p.name,
        p.brand ?? "",
        p.category,
        p.description ?? "",
        p.slug,
        p.unit,
        ...(p.colors ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(term);
    });
  }, [products, q, cat]);

  return (
    <div className="mx-auto max-w-6xl px-4 pt-6 md:px-6 pb-8">
      <h1 className="text-2xl font-extrabold">Search</h1>
      <div className="mt-4 flex gap-2">
        <label className="flex flex-1 items-center gap-2 rounded-full bg-card px-4 py-3 shadow-soft">
          <Search className="size-4 text-muted-foreground" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search fabrics, colours, materials…"
            className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          {q && (
            <button aria-label="Clear search" onClick={() => setQ("")}>
              <X className="size-4 text-muted-foreground" />
            </button>
          )}
        </label>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {DEPARTMENTS.map((d) => {
          const selected = cat === d;
          return (
            <button
              key={d}
              onClick={() => setCat(selected ? null : d)}
              className={`rounded-full px-3 py-1.5 text-xs font-bold border transition-all ${selected ? "bg-primary text-primary-foreground border-primary" : "bg-card text-muted-foreground border-transparent shadow-soft"}`}
            >
              {d}
            </button>
          );
        })}
        {(cat || q) && (
          <button
            onClick={() => {
              setCat(null);
              setQ("");
            }}
            className="rounded-full px-3 py-1.5 text-xs font-bold text-muted-foreground"
          >
            Reset
          </button>
        )}
      </div>

      <p className="mt-4 text-sm text-muted-foreground">
        {list.length} result{list.length === 1 ? "" : "s"}
      </p>

      <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-5">
        {list.map((p, i) => (
          <ProductCard
            key={p.id}
            p={p}
            index={i}
            fav={favSet.has(p.id)}
            onFav={() =>
              toggleFavorite.mutate({ productId: p.id, on: !favSet.has(p.id), product: p })
            }
            onAdd={() =>
              addToBag.mutate({ productId: p.id, quantity: 1, color: p.colors[0], product: p })
            }
          />
        ))}
        {list.length === 0 && (
          <p className="col-span-full py-10 text-center text-muted-foreground">
            No products match your search.
          </p>
        )}
      </div>
    </div>
  );
}
