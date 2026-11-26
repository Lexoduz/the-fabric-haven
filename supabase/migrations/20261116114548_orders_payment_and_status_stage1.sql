-- Orders payment fields + status CHECK (Stage 1) for Genera Sherif Fabrics Store
-- Migration file only. DO NOT apply to live DB without review/approval.
-- Additive changes to public.orders only.
--
-- Inspected baseline (read-only; not modified by this file):
-- * public.orders created in drizzle/migrations/0000_migration.sql:
--   id uuid PK, user_id uuid not null, status text not null default 'placed',
--   subtotal/discount/total, shipping_address, items jsonb, created_at timestamptz
-- * No CHECK constraint on orders.status in existing migrations.
-- * No payment_* columns exist in schema or application code.
-- * App checkout inserts omit status (DB default 'placed') and omit payment fields.
-- * Existing Supabase migrations use begin/commit, fail-fast DO blocks,
--   drop-if-exists before create, and create index if not exists.
--
-- Scope (this migration only):
-- - Add nullable payment_method / payment_reference
-- - Add payment_status NOT NULL DEFAULT 'unpaid' (+ allowlist CHECK)
-- - Add nullable payment_confirmed_at / payment_confirmed_by
-- - Add orders.status allowlist CHECK (abort if any existing row is out of range)
-- - Add created_at DESC index for admin order listing
--
-- Explicit non-goals:
-- - No RLS policy changes; no grant/permission changes
-- - No other tables; no foreign keys; no triggers/functions
-- - No existing migration files modified; no secrets printed

begin;

-- ---------------------------------------------------------------------------
-- 1) Payment columns (additive, repeatable)
-- ---------------------------------------------------------------------------
alter table public.orders
  add column if not exists payment_method text;

alter table public.orders
  add column if not exists payment_reference text;

-- NOT NULL + DEFAULT: on first apply existing rows receive 'unpaid'.
alter table public.orders
  add column if not exists payment_status text not null default 'unpaid';

alter table public.orders
  add column if not exists payment_confirmed_at timestamptz;

alter table public.orders
  add column if not exists payment_confirmed_by uuid;

-- ---------------------------------------------------------------------------
-- 2) Allowlist CHECK constraints (drop-if-exists then add; idempotent)
-- ---------------------------------------------------------------------------
alter table public.orders
  drop constraint if exists orders_payment_method_check;
alter table public.orders
  add constraint orders_payment_method_check
  check (payment_method is null or payment_method in (
    'bank_transfer',
    'cash_on_delivery',
    'card',
    'other'
  ));

alter table public.orders
  drop constraint if exists orders_payment_status_check;
alter table public.orders
  add constraint orders_payment_status_check
  check (payment_status in ('unpaid', 'confirmed'));

-- ---------------------------------------------------------------------------
-- 3) Status CHECK: fail fast if any existing row is outside the allowlist.
--    Never silently UPDATE or DELETE order statuses.
--    Name presence alone is NOT accepted as proof of the required rule.
-- ---------------------------------------------------------------------------
do $$
declare
  v_constraint_def text;
  v_bad_count bigint;
  v_bad_sample text;
begin
  select pg_get_constraintdef(c.oid)
    into v_constraint_def
  from pg_constraint c
  join pg_class t on t.oid = c.conrelid
  join pg_namespace n on n.oid = t.relnamespace
  where n.nspname = 'public'
    and t.relname = 'orders'
    and c.conname = 'orders_status_check';

  if v_constraint_def is null then
    -- Fail-fast: inspect existing statuses before adding the constraint.
    -- Never UPDATE or DELETE order rows.
    select count(*)
      into v_bad_count
      from public.orders
      where status is null
         or status not in ('placed', 'processing', 'dispatched', 'delivered');

    if v_bad_count > 0 then
      select string_agg(distinct status, ', ' order by status)
        into v_bad_sample
        from public.orders
        where status is null
           or status not in ('placed', 'processing', 'dispatched', 'delivered');
      raise exception
        'Refusing to add orders.status CHECK: % row(s) have status outside allowed set (placed, processing, dispatched, delivered). Distinct invalid values: %. Aborting; no rows were modified.',
        v_bad_count,
        coalesce(v_bad_sample, '<null>');
    end if;

    alter table public.orders
      add constraint orders_status_check
      check (status in ('placed', 'processing', 'dispatched', 'delivered'));
  else
    -- A constraint with this name already exists. Do NOT treat name presence as
    -- proof of correctness. Require a validated CHECK on exactly public.orders.status
    -- whose definition is equivalent to:
    --   status IN ('placed', 'processing', 'dispatched', 'delivered')
    -- Conservative normalization: strip outer CHECK(...) once (case-insensitive),
    -- remove whitespace only; preserve string literal case. Accept the usual
    -- PostgreSQL renderings of IN (...) (in / = any(array[...]), with or without
    -- explicit ::text casts), in the order written above. If equivalence cannot
    -- be established reliably, abort — do not drop, replace, or silently accept.
    if not exists (
      select 1
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
      where n.nspname = 'public'
        and t.relname = 'orders'
        and c.conname = 'orders_status_check'
        and c.contype = 'c'
        and c.convalidated = true
        and c.conkey = array[(
          select a.attnum
          from pg_attribute a
          where a.attrelid = t.oid
            and a.attname = 'status'
            and not a.attisdropped
        )]::smallint[]
 and regexp_replace(
     regexp_replace(pg_get_constraintdef(c.oid), '^\s*check\s*\((.*)\)\s*$', '\1', 'i'),
     '\s+', '', 'g'
   ) in (
              '(status=any(array[''placed''::text,''processing''::text,''dispatched''::text,''delivered''::text]))',
              '(status=any(array[''placed'',''processing'',''dispatched'',''delivered'']))',
              '(statusin(''placed''::text,''processing''::text,''dispatched''::text,''delivered''::text))',
              '(statusin(''placed'',''processing'',''dispatched'',''delivered''))',
              '(status=any(array[''placed''::text,''processing''::text,''dispatched''::text,''delivered''::text]))',
              '(status=any(array[''placed'',''processing'',''dispatched'',''delivered'']))'
            )
    ) then
      raise exception
        'orders_status_check exists but equivalence to CHECK (status IN (''placed'', ''processing'', ''dispatched'', ''delivered'')) cannot be established reliably (validated CHECK on public.orders.status required); definition: %',
        v_constraint_def;
    end if;
    -- Existing correct/equivalent constraint preserved. No order rows modified.
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 4) Admin order listing index (repeatable)
-- ---------------------------------------------------------------------------
create index if not exists orders_created_at_desc_idx
  on public.orders (created_at desc);

commit;

-- ---------------------------------------------------------------------------
-- POST-APPLY VERIFICATION (read-only; run manually after approval/apply).
-- ---------------------------------------------------------------------------
-- SELECT column_name, is_nullable, column_default, data_type
-- FROM information_schema.columns
-- WHERE table_schema = 'public' AND table_name = 'orders'
--   AND column_name LIKE 'payment_%'
-- ORDER BY column_name;
--
-- SELECT conname, pg_get_constraintdef(oid)
-- FROM pg_constraint
-- WHERE conrelid = 'public.orders'::regclass
--   AND contype = 'c'
-- ORDER BY conname;
--
-- SELECT indexname, indexdef
-- FROM pg_indexes
-- WHERE schemaname = 'public' AND tablename = 'orders'
--   AND indexname = 'orders_created_at_desc_idx';