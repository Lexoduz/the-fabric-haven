-- Enforce soft-delete-only product management for authorized admins.
-- Scope:
--   - Remove any authenticated DELETE policy on public.products.
--   - Revoke DELETE table privilege from authenticated.
--   - Preserve SELECT, INSERT, and UPDATE policies/privileges.
--   - Do not alter service_role permissions.
--   - Do not modify product records or is_deleted values.

begin;

drop policy if exists "products admin delete" on public.products;

revoke delete on table public.products from authenticated;

commit;
