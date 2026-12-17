import { compressImage, isOptimizedOverTarget } from "@/lib/imageCompression";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import {
  type Product,
  money,
} from "@/lib/products";
import { generateProductSlug } from "@/lib/slug";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  addOrdinaryAdminByEmail,
  listAdminUsers,
  revokeOrdinaryAdmin,
} from "@/lib/admin.functions";
import { getAdminOrder, listAdminOrders } from "@/lib/admin-orders.functions";
import { saveProduct } from "@/lib/admin-products.functions";
import { getImageKitUploadAuth } from "@/lib/imagekit.functions";
import { uploadToImageKit } from "@/lib/imagekit-upload";

const PRINCIPAL_ADMIN_USER_ID = "ffc2624a-3811-493a-b7e4-fc53918c68ff";

export const Route = createFileRoute("/_authenticated/admin")({
  ssr: false,
  beforeLoad: async () => {
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user) throw redirect({ to: "/auth" });
    const { data: adminRow, error } = await supabase
      .from("admin_users")
      .select("user_id")
      .eq("user_id", userData.user.id)
      .maybeSingle();
    if (error || !adminRow) throw redirect({ to: "/" });
    return {
      userId: userData.user.id,
      adminRole: userData.user.id === PRINCIPAL_ADMIN_USER_ID ? "principal_admin" : "admin",
    };
  },
  component: AdminPage,
});

function AdminPage() {
  const qc = useQueryClient();
  const { adminRole } = Route.useRouteContext();
  const isPrincipalAdmin = adminRole === "principal_admin";
  const [editing, setEditing] = useState<Product | null>(null);
const [slugAuto, setSlugAuto] = useState(true);
  const [form, setForm] = useState<Partial<Product>>({});
  const [colors, setColors] = useState<string[]>([]);
  const [colorInput, setColorInput] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [adminEmail, setAdminEmail] = useState("");
  const [orderPage, setOrderPage] = useState(1);
 const [productFilter, setProductFilter] = useState("active");
  const [orderPageSize] = useState(10);
  const [orderStatusFilter, setOrderStatusFilter] = useState("");
  const [orderSearchInput, setOrderSearchInput] = useState("");
  const [orderSearch, setOrderSearch] = useState("");
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);

  const productsQuery = useQuery({
    queryKey: ["admin-products"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("products")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
    return (data ?? []) as Product[];
    },
  });

  const saveMutation = useMutation({
    mutationFn: async (payload: Partial<Product>) => {
      const id = payload.id ?? editing?.id;
      const input = {
        ...(id ? { id } : {}),
        slug: payload.slug ?? "",
        name: payload.name ?? "",
        category: payload.category ?? "",
        price: payload.price ?? 0,
        ...(payload.brand !== undefined ? { brand: payload.brand } : {}),
        ...(payload.description !== undefined ? { description: payload.description } : {}),
        ...(payload.unit !== undefined ? { unit: payload.unit } : {}),
        colors: payload.colors ?? colors,
        ...(payload.image_url !== undefined ? { image_url: payload.image_url } : {}),
 ...(payload.is_in_stock !== undefined ? { is_in_stock: payload.is_in_stock } : {}),
 ...(payload.is_deleted !== undefined ? { is_deleted: payload.is_deleted } : {}),
        ...(payload.rating !== undefined ? { rating: payload.rating } : {}),
        ...(payload.reviews !== undefined ? { reviews: payload.reviews } : {}),
      };
      await saveProduct({ data: input });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-products"] });
      setEditing(null);
      qc.invalidateQueries({ queryKey: ["products"] });
      setForm({});
      setColors([]);
	setSlugAuto(true);
      toast.success("Product saved");
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Save failed"),
 
 });

 const restoreMutation = useMutation({
   mutationFn: async (id: string) => {
     const { error } = await supabase.from("products").update({ is_deleted: false }).eq("id", id);
     if (error) throw error;
   },
   onSuccess: () => {
     qc.invalidateQueries({ queryKey: ["admin-products"] });
     toast.success("Product restored");
      qc.invalidateQueries({ queryKey: ["products"] });
   },
   onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Restore failed"),
 });
 
 const stockMutation = useMutation({
   mutationFn: async (args: { id: string; inStock: boolean }) => {
     const { error } = await supabase.from("products").update({ is_in_stock: args.inStock }).eq("id", args.id);
     if (error) throw error;
   },
   onSuccess: () => {
     qc.invalidateQueries({ queryKey: ["admin-products"] });
     toast.success("Stock updated");
      qc.invalidateQueries({ queryKey: ["products"] });
   },
   onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Stock update failed"),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("products").update({ is_deleted: true }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-products"] });
      toast.success("Product deleted");
      qc.invalidateQueries({ queryKey: ["products"] });
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Delete failed"),

 });


  const products = productsQuery.data ?? [];
const existingSlugs = products.map((p) => p.slug);
 const filteredProducts = products.filter((p) => {
   if (productFilter === "active") return !p.is_deleted;
   if (productFilter === "deleted") return p.is_deleted;
   if (productFilter === "in_stock") return !p.is_deleted && p.is_in_stock;
   if (productFilter === "out_of_stock") return !p.is_deleted && !p.is_in_stock;
   return true;
 });

  const adminsQuery = useQuery({
    queryKey: ["admin-users"],
    queryFn: async () => listAdminUsers(),
    enabled: isPrincipalAdmin,
  });

  const addAdminMutation = useMutation({
    mutationFn: async (email: string) => addOrdinaryAdminByEmail({ data: { email } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-users"] });
      setAdminEmail("");
      toast.success("Admin added");
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Failed to add admin"),
  });

  const revokeAdminMutation = useMutation({
    mutationFn: async (userId: string) => revokeOrdinaryAdmin({ data: { userId } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-users"] });
      toast.success("Admin access revoked");
    },
    onError: (e: unknown) =>
      toast.error(e instanceof Error ? e.message : "Failed to revoke admin access"),
  });

  const ordinaryAdmins = adminsQuery.data?.admins ?? [];

  useEffect(() => {
    setOrderPage(1);
  }, [orderSearch, orderStatusFilter]);

  useEffect(() => {
    const timer = window.setTimeout(() => setOrderSearch(orderSearchInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [orderSearchInput]);

  const ordersQuery = useQuery({
    queryKey: ["admin-orders", orderPage, orderPageSize, orderStatusFilter, orderSearch],
    queryFn: async () =>
      listAdminOrders({
        data: {
          page: orderPage,
          pageSize: orderPageSize,
          status: orderStatusFilter || undefined,
          search: orderSearch || undefined,
        },
      }),
  });

  const orders = ordersQuery.data?.orders ?? [];

  const orderDetailQuery = useQuery({
    queryKey: ["admin-order", selectedOrderId],
    queryFn: async () => {
      if (!selectedOrderId) throw new Error("Select an order first.");
      return getAdminOrder({ data: { orderId: selectedOrderId } });
    },
    enabled: !!selectedOrderId,
  });

  useEffect(() => {
    let revoked = false;
    const path = form.image_url;
    if (!path) {
      setPreviewUrl(null);
      return;
    }
    if (path.startsWith("http")) {
      setPreviewUrl(path);
      return;
    }
    supabase.storage
      .from("product-images")
      .createSignedUrl(path, 3600)
      .then(({ data, error }) => {
        if (!revoked && data && !error) setPreviewUrl(data.signedUrl);
      });
    return () => {
      revoked = true;
    };
  }, [form.image_url]);

  const handleImageUpload = async (file: File) => {
    if (!file.type.startsWith("image/")) {
      toast.error("Please select an image file");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error("Image must be 5 MB or smaller");
      return;
    }
    setUploading(true);
    setUploadedFileName(file.name);
    try {
  let compressed;
  try {
    compressed = await compressImage(file);
  } catch (e: unknown) {
    toast.error(e instanceof Error ? e.message : "Image compression failed");
    return;
  }
  if (isOptimizedOverTarget(compressed.optimizedSize)) {
    toast.warning("Optimized image is larger than 500 KB target");
  }
 const path = `${crypto.randomUUID()}.${compressed.extension}`;
 const auth = await getImageKitUploadAuth();
 const url = await uploadToImageKit(compressed.file, auth, path);
 setForm((prev) => ({ ...prev, image_url: url }));
 setPreviewUrl(url);
 toast.success("Image uploaded");
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const addColor = () => {
    const value = colorInput.trim();
    if (!value) return;
    if (colors.includes(value)) {
      toast.error("Colour already added");
      return;
    }
    const next = [...colors, value];
    setColors(next);
    setForm((prev) => ({ ...prev, colors: next }));
    setColorInput("");
  };

  const removeColor = (value: string) => {
    const next = colors.filter((c) => c !== value);
    setColors(next);
    setForm((prev) => ({ ...prev, colors: next }));
  };

  return (
    <div className="container mx-auto px-4 py-8">
      <h1 className="text-2xl font-bold mb-6">Admin Dashboard</h1>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-3">Products</h2>
 <div className="flex gap-2 mb-3">
   {["active","deleted","in_stock","out_of_stock"].map((f) => (
     <Button key={f} size="sm" variant={productFilter === f ? "default" : "outline"} onClick={() => setProductFilter(f)}>{f.replace("_"," ").replace(/\b\w/g,c=>c.toUpperCase())}</Button>
   ))}
 </div>
        <div className="grid gap-3 mb-4">
          {filteredProducts.map((p) => (
            <div key={p.id} className="flex items-center justify-between border rounded p-3">
              <div>
                <div className="font-medium">{p.name}</div>
                <div className="text-sm text-muted-foreground">
                  {p.category} · {money(Number(p.price))}
                </div>
                <div className="text-sm text-muted-foreground">
                  Colours: {(p.colors ?? []).join(", ") || "—"}
                </div>
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setEditing(p);
                    setForm(p);
                    setColors(p.colors ?? []);
                          setSlugAuto(false);
                  }}
                >
                  Edit
                </Button>
                <Button size="sm" variant="destructive" onClick={() => deleteMutation.mutate(p.id)}>
                  Delete
                </Button>
              </div>
            </div>
          ))}
          {products.length === 0 && <p className="text-muted-foreground">No products.</p>}
        </div>
      </section>

      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-3">Orders</h2>
        <div className="mb-4 flex flex-col gap-3 md:flex-row">
          <Input
            placeholder="Search order ID or shipping address"
            value={orderSearchInput}
            onChange={(e) => setOrderSearchInput(e.target.value)}
          />
          <select
            className="border rounded px-3 py-2"
            value={orderStatusFilter}
            onChange={(e) => setOrderStatusFilter(e.target.value)}
          >
            <option value="">All statuses</option>
            <option value="placed">placed</option>
            <option value="processing">processing</option>
            <option value="dispatched">dispatched</option>
            <option value="delivered">delivered</option>
          </select>
        </div>
        {ordersQuery.isLoading && <p className="text-sm text-muted-foreground">Loading orders�</p>}
        {ordersQuery.isError && (
          <p className="text-sm text-destructive">
            Failed to load orders. <button onClick={() => ordersQuery.refetch()}>Retry</button>
          </p>
        )}
        {!ordersQuery.isLoading && !ordersQuery.isError && orders.length === 0 && (
          <p className="text-sm text-muted-foreground">No orders yet.</p>
        )}
        {orders.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b">
                  <th className="p-2 text-left">Order</th>
                  <th className="p-2 text-left">Customer</th>
                  <th className="p-2 text-left">Status</th>
                  <th className="p-2 text-left">Total</th>
                  <th className="p-2 text-left">Date</th>
                  <th className="p-2 text-left">Items</th>
                  <th className="p-2"></th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => (
                  <tr key={order.id} className="border-b">
                    <td className="p-2 font-mono text-xs">{order.id.slice(0, 8)}</td>
                    <td className="p-2">{order.customer_email ?? "Email unavailable"}</td>
                    <td className="p-2">
                      <span className="rounded bg-muted px-2 py-1">{order.status}</span>
                    </td>
                    <td className="p-2">{money(Number(order.total))}</td>
                    <td className="p-2">{new Date(order.created_at).toLocaleString()}</td>
                    <td className="p-2">{order.item_count}</td>
                    <td className="p-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          className="inline-flex items-center justify-center rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium shadow-sm transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                          onClick={() => setSelectedOrderId(order.id)}
                        >
                          View Details
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-4 flex items-center gap-2">
          <button disabled={orderPage <= 1} onClick={() => setOrderPage((p) => Math.max(1, p - 1))}>
            Previous
          </button>
          <span className="text-sm">
            Page {orderPage} of {Math.max(1, ordersQuery.data?.totalPages ?? 1)} (
            {ordersQuery.data?.total ?? 0} results)
          </span>
          <button
            disabled={orderPage >= (ordersQuery.data?.totalPages ?? 1)}
            onClick={() => setOrderPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      </section>

      <section>
        <h2 className="text-xl font-semibold mb-3">{editing ? "Edit product" : "Add product"}</h2>
        <div className="grid gap-3 max-w-xl">
          <Input
            placeholder="slug"
            value={form.slug ?? ""}
  onChange={(e) => {
    setForm({ ...form, slug: e.target.value });
    setSlugAuto(false);
  }}
          />
<Button
  variant="outline"
  size="sm"
  onClick={() => {
    setSlugAuto(true);
    if (form.name) setForm({ ...form, slug: generateProductSlug(form.name, existingSlugs) });
  }}
>
  Auto
</Button>
          <Input
            placeholder="name"
            value={form.name ?? ""}
  onChange={(e) => {
    const name = e.target.value;
    setForm({ ...form, name });
    if (slugAuto) {
      setForm((prev) => ({ ...prev, slug: generateProductSlug(name, existingSlugs) }));
    }
  }}
          />
          <Input
            placeholder="brand"
            value={form.brand ?? ""}
            onChange={(e) => setForm({ ...form, brand: e.target.value })}
          />
          <div>
            <label className="text-sm font-medium">Category</label>
            <select
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-foreground shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 [&_option]:bg-popover [&_option]:text-popover-foreground"
              value={form.category ?? ""}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
            >
              <option value="">Select a department</option>
              {[
                "Fabrics",
                "Ready to Wear",
                "Men Shoes",
                "Men Caps",
                "Perfumes",
                "Men Accessories",
              ].map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            {!form.category && (
              <p className="text-sm text-destructive">Please select a department.</p>
            )}
          </div>
          <Input
            placeholder="description"
            value={form.description ?? ""}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
          <Input
            placeholder="price"
            type="number"
            value={form.price ?? ""}
            onChange={(e) => setForm({ ...form, price: Number(e.target.value) })}
            className="[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
          {/* unit field removed from admin form; database column preserved */}
          <div>
            <label className="text-sm font-medium">Image</label>
            <div
              className="mt-2 flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-muted-foreground/40 p-6 text-center"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files?.[0];
                if (file) handleImageUpload(file);
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleImageUpload(file);
                }}
                disabled={uploading}
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
              >
                {uploading ? "Uploading..." : "Choose image"}
              </Button>
              <p className="mt-2 text-xs text-muted-foreground">Drag & drop or click. Max 5 MB.</p>
              {uploading && <p className="mt-2 text-sm">Uploading...</p>}
            </div>
            {previewUrl && (
              <img src={previewUrl} alt="Preview" className="mt-3 h-40 w-40 rounded object-cover" />
            )}
            {uploadedFileName && (
              <p className="mt-2 text-xs text-muted-foreground">File: {uploadedFileName}</p>
            )}
            {form.image_url && !previewUrl && (
              <p className="mt-2 text-xs text-muted-foreground">Stored path: {form.image_url}</p>
            )}
          </div>
          <div>
            <label className="text-sm font-medium">Colours</label>
            <div className="flex gap-2">
              <Input
                value={colorInput}
                onChange={(e) => setColorInput(e.target.value)}
                placeholder="Colour name"
              />
              <Button type="button" onClick={addColor}>
                Add
              </Button>
            </div>
            <div className="flex flex-wrap gap-2 mt-2">
              {colors.map((c) => (
                <span
                  key={c}
                  className="inline-flex items-center gap-1 border rounded px-2 py-1 text-sm"
                >
                  {c}
                  <button
                    type="button"
                    onClick={() => removeColor(c)}
                    className="text-muted-foreground"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </div>
          <div className="flex gap-2">
            <Button
              onClick={() => {
 if (uploading) {
 toast.error("Please wait for the image upload to finish.");
 return;
 }
                if (!form.category) {
                  toast.error("Please select a department.");
                  return;
                }
                saveMutation.mutate({ ...form, colors });
              }}
disabled={uploading || saveMutation.isPending}
            >
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
            {editing && (
              <Button
                variant="outline"
                onClick={() => {
                  setEditing(null);
                  setForm({});
                  setColors([]);
				setSlugAuto(true);
                }}
              >
                Cancel
              </Button>
            )}
          </div>
        </div>
      </section>
      <div className="mt-6">
        <Link to="/" className="text-sm text-muted-foreground">
          Back to store
        </Link>
      </div>

      {isPrincipalAdmin && (
        <section className="mt-10 border-t pt-8">
          <h2 className="text-xl font-semibold mb-3">Admin Management</h2>
          <p className="text-sm text-muted-foreground mb-4">
            Add or revoke ordinary admin access. Only registered users can be added.
          </p>

          <div className="flex flex-col gap-2 max-w-xl mb-6 sm:flex-row">
            <Input
              type="email"
              placeholder="Registered user email"
              value={adminEmail}
              onChange={(e) => setAdminEmail(e.target.value)}
              disabled={addAdminMutation.isPending}
            />
            <Button
              onClick={() => {
                const email = adminEmail.trim();
                if (!email) {
                  toast.error("Please enter an email address.");
                  return;
                }
                addAdminMutation.mutate(email);
              }}
              disabled={addAdminMutation.isPending || !adminEmail.trim()}
            >
              {addAdminMutation.isPending ? "Adding..." : "Add Admin"}
            </Button>
          </div>

          <div className="grid gap-3 max-w-2xl">
            {adminsQuery.isLoading && (
              <p className="text-sm text-muted-foreground">Loading admins...</p>
            )}
            {adminsQuery.isError && (
              <p className="text-sm text-destructive">
                {adminsQuery.error instanceof Error
                  ? adminsQuery.error.message
                  : "Failed to load admins."}
              </p>
            )}
            {!adminsQuery.isLoading && ordinaryAdmins.length === 0 && !adminsQuery.isError && (
              <p className="text-sm text-muted-foreground">No ordinary admins.</p>
            )}
            {ordinaryAdmins.map((admin) => {
              const isRevoking =
                revokeAdminMutation.isPending && revokeAdminMutation.variables === admin.user_id;
              return (
                <div
                  key={admin.user_id}
  className="flex w-full min-w-0 items-center justify-between gap-3 border rounded p-3"
                >
  <div className="min-w-0 flex-1">
                    <div className="font-medium truncate">{admin.email ?? "Email unavailable"}</div>
                    <div className="text-xs text-muted-foreground truncate">{admin.user_id}</div>
                    <div className="text-xs text-muted-foreground">Role: {admin.role}</div>
                  </div>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        variant="destructive"
                        size="sm"
  className="shrink-0"
  disabled={revokeAdminMutation.isPending}
  >
  {isRevoking ? "Revoking..." : "Revoke"}
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Revoke admin access?</AlertDialogTitle>
                        <AlertDialogDescription>
                          This will remove ordinary admin access for{" "}
                          <span className="font-medium">{admin.email ?? admin.user_id}</span>. They
                          will no longer be able to access admin features. This does not delete
                          their account.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel disabled={isRevoking}>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                          onClick={(e) => {
                            e.preventDefault();
                            revokeAdminMutation.mutate(admin.user_id);
                          }}
                          disabled={isRevoking}
                        >
                          {isRevoking ? "Revoking..." : "Confirm revoke"}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              );
            })}
          </div>
        </section>
      )}
      <Dialog
        open={!!selectedOrderId}
        onOpenChange={(open) => {
          if (!open) setSelectedOrderId(null);
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Order Details</DialogTitle>
          </DialogHeader>
          {orderDetailQuery.isLoading && (
            <p className="text-sm text-muted-foreground">Loading details...</p>
          )}
          {orderDetailQuery.isError && (
            <p className="text-sm text-destructive">
              Failed to load details.{" "}
              <button onClick={() => orderDetailQuery.refetch()}>Retry</button>
            </p>
          )}
          {orderDetailQuery.data && (
            <div className="grid gap-2 text-sm">
              <div>
                <strong>ID:</strong> {orderDetailQuery.data.id}
              </div>
              <div>
                <strong>Customer:</strong>{" "}
                {orderDetailQuery.data.customer_email ?? "Email unavailable"}
              </div>
              <div>
                <strong>Status:</strong> {orderDetailQuery.data.status}
              </div>
              <div>
                <strong>Date:</strong> {new Date(orderDetailQuery.data.created_at).toLocaleString()}
              </div>
              <div>
                <strong>Shipping:</strong> {orderDetailQuery.data.shipping_address ?? "—"}
              </div>
              <div>
                <strong>Items:</strong>
                <ul className="mt-1 grid gap-1">
                  {(Array.isArray(orderDetailQuery.data.items)
                    ? orderDetailQuery.data.items
                    : []
                  ).map((raw, idx) => {
                    const item =
                      raw && typeof raw === "object" && !Array.isArray(raw)
                        ? (raw as Record<string, unknown>)
                        : {};
                    const name =
                      typeof item["name"] === "string" ? item["name"] : "Unknown product";
                    const qty = Number(item["quantity"] ?? 0);
                    const unit = Number(item["price"] ?? 0);
                    const color = typeof item["color"] === "string" ? item["color"] : null;
                    return (
                      <li key={idx} className="border rounded p-2">
                        {name} x {qty} @ {money(unit)} = {money(qty * unit)}
                        {color ? ` (${color})` : ""}
                      </li>
                    );
                  })}
                </ul>
              </div>
              <div>
                <strong>Subtotal:</strong> {money(Number(orderDetailQuery.data.subtotal))}
              </div>
              <div>
                <strong>Discount:</strong> {money(Number(orderDetailQuery.data.discount))}
              </div>
              <div>
                <strong>Total:</strong> {money(Number(orderDetailQuery.data.total))}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
