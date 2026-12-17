-- Add is_deleted soft-delete flag to public.products (additive only)
-- Does not modify existing columns, RLS, FKs, reviews, baselines, orders, or Storage.

begin;

do $$
begin
  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'products'
      and column_name = 'is_deleted'
  ) then
    alter table public.products
      add column is_deleted boolean not null default false;
  end if;
end
$$;

commit;