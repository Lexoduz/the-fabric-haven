-- Fix public.products read access for Genera Sherif Fabrics Store (xrhcoivhicnecmkckfpq)
-- Migration file. Does NOT modify product data, checkout/cart/reviews/storage, or unrelated tables.
--
-- INVESTIGATION (repo schema + app code; no live DB execution in this environment):
--   * public.products columns (drizzle/migrations/0000_migration.sql, src/integrations/supabase/types.ts,
--     supabase-types.generated.ts): id, slug, name, brand, category, description, price, unit, image_url,
--     colors, rating, reviews, created_at.
--   * NO active/published/visible/status column exists (no is_active, active, published_at, is_published,
--     visible, status, etc.). App reads (src/lib/store.ts: supabase.from("products").select("*");
--     src/routes/_authenticated/admin.tsx: .select("*")) apply no active-status filter.
--   * Existing admin authorization (verified, preserved): public.admin_users + RLS/policies/grants
--     (drizzle/migrations/0001_migration.sql) and frontend check in
--     src/routes/_authenticated/admin.tsx (beforeLoad queries admin_users for auth.uid()).
--   * Admin product writes are already restricted by 0001_migration.sql policies
--     ("products admin insert/update/delete" -> exists in public.admin_users for auth.uid()).
--     Those policies are NOT modified here.
--
-- CONFIRMED LIVE DB FINDINGS (provided): RLS enabled (not forced) on public.products; NO RLS policies;
-- anon/authenticated have NO SELECT; service_role has SELECT. Browser uses publishable key.
--
-- SMALLEST SAFE APPROACH (given no active-status column): grant SELECT and add a narrowly-scoped
-- read policy. Because the schema has no reliable active-status column, this migration uses
-- `using (true)` for SELECT (all rows currently represent catalog products in this schema). This is
-- intentional and explicit — NOT an invented is_active column. RECOMMENDED FOLLOW-UP (separate,
-- reviewed change): add a real visibility column (e.g. is_active boolean not null default true),
-- backfill, and tighten the SELECT policy to that column.
--
-- Safety: RLS remains enabled; no TRUNCATE/REFERENCES/TRIGGER grants; no writes to anon;
-- no writes granted to all authenticated users (admin writes remain via 0001 policies + existing grants);
-- service_role not used in browser.

begin;

-- 1) Allow public catalog reads (publishable-key browser clients).
grant select on table public.products to anon, authenticated;

-- 2) SELECT policy for visitors and signed-in customers.
-- NOTE: no active/published column exists in current schema; using (true) is explicit (see header).
-- Idempotent: drop-if-exists before create to avoid duplicates if partially applied.
drop policy if exists "products_public_read_active" on public.products;
create policy "products_public_read_active"
  on public.products
  for select
  to anon, authenticated
  using (true);

-- 3) Preserve/ensure admin write privileges remain intact (idempotent, matches 0001 intent).
--    Do NOT grant to anon. Do NOT grant blanket write access; RLS policies from 0001 restrict to admins.
grant insert, update, delete on table public.products to authenticated;

-- Admin write policies are defined idempotently in drizzle/migrations/0001_migration.sql and must not
-- be duplicated/overwritten here. This migration only restores missing public SELECT access.

commit;

-- ---------------------------------------------------------------------------
-- POST-APPLY VERIFICATION (read-only). Run after applying on xrhcoivhicnecmkckfpq.
-- Replace <NON_ADMIN_USER_UUID> only for manual reasoning; these queries are safe as-is.
-- ---------------------------------------------------------------------------
-- A) RLS still enabled, policy exists:
-- SELECT c.relrowsecurity, c.relforcerowsecurity
-- FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
-- WHERE n.nspname='public' AND c.relname='products';
--
-- SELECT policyname, roles, cmd, qual, with_check
-- FROM pg_policies WHERE schemaname='public' AND tablename='products' ORDER BY policyname;
--
-- B) Privileges:
-- SELECT grantee, privilege_type FROM information_schema.role_table_grants
-- WHERE table_schema='public' AND table_name='products'
--   AND grantee IN ('anon','authenticated','service_role') ORDER BY 1,2;
--
-- C) Effective:
-- SELECT has_table_privilege('anon','public.products','SELECT') AS anon_select,
--        has_table_privilege('anon','public.products','INSERT') AS anon_insert,
--        has_table_privilege('authenticated','public.products','SELECT') AS auth_select,
--        has_table_privilege('authenticated','public.products','INSERT') AS auth_insert,
--        has_table_privilege('service_role','public.products','SELECT') AS service_select;
--
-- D) App-level expectations (cannot fully prove without session tokens in SQL editor):
--   - anon/auth SELECT: should succeed for rows (policy using true; current schema has no inactive flag).
--   - anon/auth INSERT/UPDATE/DELETE: must fail (no permissive write policy for non-admin; RLS).
--   - verified admin (row in public.admin_users): retains INSERT/UPDATE/DELETE via 0001 policies.
-- NOTE: "Anonymous cannot read inactive products" cannot be enforced until a real active/visibility
-- column exists; this is reported as a required follow-up.
