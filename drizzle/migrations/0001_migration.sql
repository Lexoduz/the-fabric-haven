-- Admin product management: allowlist table + product write grants/policies (IDEMPOTENT)
-- Assumes public.products, public.cart_items, public.favorites, public.orders, public.profiles exist (see 0000_migration.sql).
-- No service-role key required by the application; RLS enforces admin rights via auth.uid().

-- 1. Admin allowlist (only service_role can seed/write; authenticated users can read only their own row).
create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.admin_users enable row level security;

do $$ begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'admin_users' and policyname = 'admin_users self read'
  ) then
    create policy "admin_users self read"
      on public.admin_users
      for select to authenticated
      using (auth.uid() = user_id);
  end if;
end $$;

grant select on public.admin_users to authenticated;
grant all on public.admin_users to service_role;

revoke insert, update, delete on public.admin_users from authenticated, anon;
revoke all on public.admin_users from anon;

-- Seed the first administrator (UUID provided; idempotent).
insert into public.admin_users (user_id)
values ('0ceeb781-722f-4a9b-a644-93e324234669')
on conflict (user_id) do nothing;

-- 2. Allow authenticated admins to write products.
--    Existing public SELECT policy ("products public read") is preserved unchanged.
grant insert, update, delete on public.products to authenticated;

do $$ begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'products' and policyname = 'products admin insert'
  ) then
    create policy "products admin insert"
      on public.products
      for insert to authenticated
      with check (exists (select 1 from public.admin_users where user_id = auth.uid()));
  end if;
end $$;

do $$ begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'products' and policyname = 'products admin update'
  ) then
    create policy "products admin update"
      on public.products
      for update to authenticated
      using (exists (select 1 from public.admin_users where user_id = auth.uid()))
      with check (exists (select 1 from public.admin_users where user_id = auth.uid()));
  end if;
end $$;

do $$ begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'products' and policyname = 'products admin delete'
  ) then
    create policy "products admin delete"
      on public.products
      for delete to authenticated
      using (exists (select 1 from public.admin_users where user_id = auth.uid()));
  end if;
end $$;

-- NOTE: deleting a product cascades to cart_items.product_id and favorites.product_id
-- (FKs defined in 0000_migration.sql with on delete cascade). Admin dashboard must warn
-- that deleting a product removes it from customers' carts/favorites. No stock column added.