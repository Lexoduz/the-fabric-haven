-- Product reviews: customer ratings/comments for Genera Sherif Fabrics Store
-- Migration file only. DO NOT apply to live DB without review/approval.
-- Option A (approved): preserve and restore original public.products.rating/reviews
-- when a product has zero published customer reviews (using a private baseline).
--
-- Verified against the live Supabase database using read-only queries:
--   public.products.rating  : numeric(2,1), nullable, default 4.5
--   public.products.reviews : integer, nullable, default 0
--   No CHECK constraints were found on public.products.
--   No existing user-defined triggers were found on public.products.
--   public.products is owned by postgres; RLS is enabled but not forced.
--   The SQL Editor session runs as postgres.
--   Transaction isolation: read committed.
--
-- The aggregate sync rounds average ratings to 1 decimal place to match
-- public.products.rating numeric(2,1), and stores the published review count
-- as an integer in public.products.reviews.
--
-- This migration does NOT alter existing tables or existing RLS policies.
--
-- Scope:
--   - New objects only: public.product_reviews, public.product_rating_baselines,
--     new indexes, new functions/triggers, RLS on new tables, minimum grants.
--   - Approved data updates only: public.products.rating and public.products.reviews
--     (aggregate sync/restore). No schema/policy changes to existing tables.

begin;

-- ---------------------------------------------------------------------------
-- 1) Public review table (new)
-- ---------------------------------------------------------------------------
create table if not exists public.product_reviews (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  rating integer not null,
  comment text not null,
  author_name text not null default 'Customer',
  status text not null default 'published',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint product_reviews_rating_1_5 check (rating between 1 and 5),
  constraint product_reviews_comment_length check (
    char_length(btrim(comment)) between 1 and 2000
  ),
  constraint product_reviews_status_valid check (
    status in ('published', 'pending', 'rejected')
  ),
  constraint product_reviews_product_user_unique unique (product_id, user_id)
);

comment on table public.product_reviews is
  'Customer product reviews (1-5 stars + comment). One review per customer per product; immediate publish by default.';
comment on column public.product_reviews.author_name is
  'Customer-supplied display name; not identity-verified. Use Customer as fallback.';

comment on column public.product_reviews.status is
  'published|pending|rejected. Default published for immediate customer submission. Clients do not receive column INSERT/UPDATE privileges on status; public reads limited to published, owner can read own.';

-- ---------------------------------------------------------------------------
-- 2) Private baseline backup table (new). Stores original products.rating/reviews
--    before the first published-review aggregate change per product.
--    Inaccessible to anon/authenticated; no direct client grants.
-- ---------------------------------------------------------------------------
create table if not exists public.product_rating_baselines (
  product_id uuid primary key references public.products(id) on delete cascade,
  original_rating numeric(2,1),
  original_reviews integer,
  captured_at timestamptz not null default now()
);

comment on table public.product_rating_baselines is
  'Private backup of original products.rating/reviews captured before first published customer-review aggregate is applied. Never overwritten by review aggregates. Used to restore originals when published review count becomes zero.';

-- ---------------------------------------------------------------------------
-- 3) Indexes for review listing
-- ---------------------------------------------------------------------------
create index if not exists product_reviews_product_published_created_idx
  on public.product_reviews (product_id, created_at desc)
  where status = 'published';

create index if not exists product_reviews_user_idx
  on public.product_reviews (user_id);

-- ---------------------------------------------------------------------------
-- 4) updated_at maintenance (SECURITY INVOKER; trigger-only behavior)
--    Column-level client UPDATE grants do not include updated_at. This BEFORE
--    UPDATE trigger still sets NEW.updated_at because PostgreSQL column UPDATE
--    privileges restrict which columns the issuing role may explicitly target in
--    the UPDATE statement; they do not prevent trigger functions from assigning
--    values to NEW during trigger execution.
-- ---------------------------------------------------------------------------
create or replace function public.set_product_reviews_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

revoke all on function public.set_product_reviews_updated_at() from public;
revoke all on function public.set_product_reviews_updated_at() from anon;
revoke all on function public.set_product_reviews_updated_at() from authenticated;

drop trigger if exists trg_product_reviews_set_updated_at on public.product_reviews;
create trigger trg_product_reviews_set_updated_at
before update on public.product_reviews
for each row
execute function public.set_product_reviews_updated_at();

-- ---------------------------------------------------------------------------
-- 5) Immutable-field enforcement (SECURITY INVOKER; defense in depth)
--    Primary status protection for client writes is column-level privileges:
--    authenticated clients do not receive INSERT/UPDATE on status (or id,
--    created_at, updated_at). RLS enforces ownership/published constraints.
--    RLS cannot compare OLD/NEW, so this BEFORE UPDATE trigger prevents changes
--    to id, product_id, user_id, and created_at for the row already targeted
--    under RLS/grants. It does not rely on auth.role()/JWT claim parsing.
--
--    Privileged moderation (future, separately approved): changing status would
--    require a controlled privileged path that has appropriate table/column
--    privileges (e.g., a separately reviewed SECURITY DEFINER admin/moderation
--    function with explicit, minimal UPDATE(status) access, or an approved
--    service-role/DBA workflow). No such client grants or moderation policies
--    are added by this migration.
-- ---------------------------------------------------------------------------
create or replace function public.enforce_product_review_update_rules()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if new.id is distinct from old.id then
    raise exception 'id cannot be changed';
  end if;
  if new.product_id is distinct from old.product_id then
    raise exception 'product_id cannot be changed';
  end if;
  if new.user_id is distinct from old.user_id then
    raise exception 'user_id cannot be changed';
  end if;
  if new.created_at is distinct from old.created_at then
    raise exception 'created_at cannot be changed';
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_product_review_update_rules() from public;
revoke all on function public.enforce_product_review_update_rules() from anon;
revoke all on function public.enforce_product_review_update_rules() from authenticated;

drop trigger if exists trg_product_reviews_enforce_update on public.product_reviews;
create trigger trg_product_reviews_enforce_update
before update on public.product_reviews
for each row
execute function public.enforce_product_review_update_rules();

-- ---------------------------------------------------------------------------
-- 6) Aggregate sync + baseline save/restore (SECURITY DEFINER; internal only)
--
-- Security:
--   - SECURITY DEFINER is required so trigger execution can read the private
--     baseline table and update public.products.rating/reviews regardless of the
--     invoking role's direct table privileges.
--   - search_path is fixed to pg_catalog, public and all refs are schema-qualified.
--   - EXECUTE is revoked from public/anon/authenticated; clients cannot call
--     these helpers directly. Triggers invoke the trigger function internally.
--   - The helper updates ONLY the verified, locked product row(s) derived from
--     the triggering review (and old product on a privileged product_id move).
--     It never accepts/updates arbitrary product IDs from caller input.
--   - Only status='published' reviews are counted/averaged.
--
-- Concurrency / READ COMMITTED correctness:
--   - The helper takes a transaction-level advisory lock (pg_advisory_xact_lock)
--     keyed to the affected product_id before reading the published aggregate.
--     All relevant published-aggregate changes for a product that go through
--     this trigger path take the same advisory lock, serializing same-product
--     review syncs.
--   - The advisory lock and aggregate SELECT are separate SQL statements executed
--     sequentially inside the helper: (1) perform pg_advisory_xact_lock(...),
--     then (2) select round(avg(...)), count(*) ... from public.product_reviews.
--     In READ COMMITTED, each statement gets a snapshot at that statement's
--     start. Because competing sync transactions for the same product cannot
--     commit while blocked on the same transaction advisory lock, statement (2)
--     starts after prior competing sync transactions have released the lock
--     (committed/rolled back), so it sees all committed product_reviews relevant
--     to that product at that point.
--   - Two-concurrent-insert case (same product): T1 inserts, trigger acquires
--     lock, aggregate SELECT sees T1's row (and only committed/visible others),
--     updates product, commits and releases lock. T2 inserts, trigger waits on
--     the lock, then acquires it after T1 commits; T2's aggregate SELECT takes a
--     fresh READ COMMITTED snapshot and sees T1's committed review plus T2's own
--     review (same transaction), so the final aggregate includes both.
--   - The helper also locks the affected public.products row with SELECT ... FOR
--     UPDATE before reading/writing current product values and baselines, ensuring
--     baseline capture/restore and product updates are serialized against stale
--     writes.
--   - When two products are affected (privileged product_id move), advisory locks
--     and per-product processing use deterministic ascending product_id order to
--     avoid deadlocks.
--   - Limitation: direct privileged writes that bypass this trigger protocol
--     (or any path that mutates published review membership/values without taking
--     the same advisory lock and sync path) are not serialized by this mechanism
--     and can race with trigger-based syncs or produce stale aggregates. Verify
--     pooler/connection behavior for transaction advisory locks in target runtime.
--
-- Option A behavior:
--   - If a baseline does not exist for the product, capture the product's current
--     rating/reviews as the original baseline exactly once (INSERT ... ON CONFLICT
--     DO NOTHING). Never overwrite an existing baseline.
--   - If published review count > 0: update products.rating/reviews from published
--     reviews only.
--   - If published review count = 0: restore original rating/reviews from baseline.
--     If no baseline exists, leave existing product values unchanged.
--
-- Correctness (AFTER INSERT OR UPDATE OR DELETE, FOR EACH ROW):
--   - INSERT published: recalculates NEW.product_id.
--   - INSERT non-published (privileged only): safe recalc; preserves/restores per rules.
--   - UPDATE rating/comment while staying published: recalculates same product.
--   - UPDATE published -> rejected/pending: recalculates old/same product (excludes review).
--   - UPDATE rejected/pending -> published: recalculates (includes review).
--   - UPDATE with privileged product_id move: recalculates BOTH old and new products.
--   - DELETE: recalculates OLD.product_id.
-- ---------------------------------------------------------------------------
create or replace function public.sync_product_rating_from_reviews_for_product(p_product_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_locked_product_id uuid;
  v_current_rating numeric;
  v_current_reviews integer;
  v_avg numeric;
  v_count integer;
begin
  if p_product_id is null then
    return;
  end if;

  -- (1) Serialize aggregate computation for this product (see concurrency notes).
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('public.product_reviews.product:' || p_product_id::text, 0)
  );

  -- Lock the affected product row and read current values for baseline/restore.
  select p.id, p.rating, p.reviews
  into v_locked_product_id, v_current_rating, v_current_reviews
  from public.products p
  where p.id = p_product_id
for no key update;

  if v_locked_product_id is null then
    return;
  end if;

  -- (2) Separate statement: READ COMMITTED snapshot starts here, after lock wait.
  -- Published-only aggregate.
  select
    pg_catalog.round(avg(pr.rating)::numeric, 1),
    count(*)::integer
  into v_avg, v_count
  from public.product_reviews pr
  where pr.product_id = p_product_id
    and pr.status = 'published';

  if coalesce(v_count, 0) > 0 then
    -- Capture original values once, before applying a customer-review aggregate.
    -- Never overwrite an existing baseline.
    insert into public.product_rating_baselines (
      product_id,
      original_rating,
      original_reviews,
      captured_at
    )
    values (
      p_product_id,
      v_current_rating,
      v_current_reviews,
      pg_catalog.now()
    )
    on conflict (product_id) do nothing;

    update public.products
    set
      rating = v_avg,
      reviews = v_count
    where id = p_product_id;

    return;
  end if;

  -- Published count is zero: restore baseline if present; otherwise leave
  -- existing product values unchanged.
  update public.products p
  set
    rating = b.original_rating,
    reviews = b.original_reviews
  from public.product_rating_baselines b
  where p.id = p_product_id
    and b.product_id = p_product_id;
end;
$$;

create or replace function public.sync_product_rating_from_reviews()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_new_product_id uuid;
  v_old_product_id uuid;
  v_recalc_new boolean := false;
  v_recalc_old boolean := false;
  v_first uuid;
  v_second uuid;
begin
  if tg_op = 'INSERT' then
    v_new_product_id := new.product_id;
    v_recalc_new := true;

  elsif tg_op = 'DELETE' then
    v_old_product_id := old.product_id;
    v_recalc_old := true;

  elsif tg_op = 'UPDATE' then
    v_new_product_id := new.product_id;
    v_old_product_id := old.product_id;

    if new.product_id is distinct from old.product_id then
      -- Privileged product_id move: resync both affected products.
      v_recalc_old := true;
      v_recalc_new := true;
    else
      -- Recalculate when published aggregate membership/value can change.
      v_recalc_new :=
        (new.status = 'published')
        or (old.status = 'published')
        or (new.status is distinct from old.status)
        or (new.rating is distinct from old.rating);
      v_recalc_old := false;
    end if;
  end if;

  -- Deterministic ordering when two products are affected.
  if v_recalc_old and v_recalc_new and v_old_product_id is not null and v_new_product_id is not null
     and v_old_product_id is distinct from v_new_product_id then
    if v_old_product_id < v_new_product_id then
      v_first := v_old_product_id;
      v_second := v_new_product_id;
    else
      v_first := v_new_product_id;
      v_second := v_old_product_id;
    end if;
    perform public.sync_product_rating_from_reviews_for_product(v_first);
    perform public.sync_product_rating_from_reviews_for_product(v_second);
  else
    if v_recalc_old then
      perform public.sync_product_rating_from_reviews_for_product(v_old_product_id);
    end if;
    if v_recalc_new then
      perform public.sync_product_rating_from_reviews_for_product(v_new_product_id);
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7) Privileges / access control (minimum required)
-- ---------------------------------------------------------------------------

-- product_reviews: RLS restricts rows; grants allow operations.
-- Column-level client grants are primary enforcement for non-writable fields:
-- clients cannot INSERT/UPDATE status, id, created_at, or updated_at.
-- updated_at is maintained by BEFORE UPDATE trigger (server-side NEW assignment).
-- status defaults to 'published' for immediate customer submission.
revoke all on table public.product_reviews from public;
revoke all on table public.product_reviews from anon;
revoke all on table public.product_reviews from authenticated;
grant select on table public.product_reviews to anon, authenticated;
grant insert (product_id, user_id, rating, comment, author_name) on table public.product_reviews to authenticated;
grant update (rating, comment, author_name) on table public.product_reviews to authenticated;
-- No DELETE grant to clients; no customer DELETE RLS policy.

-- product_rating_baselines: private. No client access.
revoke all on table public.product_rating_baselines from public;
revoke all on table public.product_rating_baselines from anon;
revoke all on table public.product_rating_baselines from authenticated;
-- SECURITY DEFINER functions (owned by migration executor/privileged role in the
-- target environment) access this table. Verify owner/privileges before apply.

-- Functions: prevent direct client execution; keep triggers usable.
revoke all on function public.set_product_reviews_updated_at() from public;
revoke all on function public.set_product_reviews_updated_at() from anon;
revoke all on function public.set_product_reviews_updated_at() from authenticated;

revoke all on function public.enforce_product_review_update_rules() from public;
revoke all on function public.enforce_product_review_update_rules() from anon;
revoke all on function public.enforce_product_review_update_rules() from authenticated;

revoke all on function public.sync_product_rating_from_reviews() from public;
revoke all on function public.sync_product_rating_from_reviews() from anon;
revoke all on function public.sync_product_rating_from_reviews() from authenticated;

revoke all on function public.sync_product_rating_from_reviews_for_product(uuid) from public;
revoke all on function public.sync_product_rating_from_reviews_for_product(uuid) from anon;
revoke all on function public.sync_product_rating_from_reviews_for_product(uuid) from authenticated;

drop trigger if exists trg_product_reviews_sync_rating on public.product_reviews;
create trigger trg_product_reviews_sync_rating
after insert or update or delete on public.product_reviews
for each row
execute function public.sync_product_rating_from_reviews();

-- ---------------------------------------------------------------------------
-- 8) RLS (new tables only; no existing policies/tables modified)
-- ---------------------------------------------------------------------------
alter table public.product_reviews enable row level security;

drop policy if exists "product_reviews_select_published_or_own" on public.product_reviews;
create policy "product_reviews_select_published_or_own"
on public.product_reviews
for select
using (
  status = 'published'
  or auth.uid() = user_id
);

drop policy if exists "product_reviews_insert_own_published" on public.product_reviews;
create policy "product_reviews_insert_own_published"
on public.product_reviews
for insert
to authenticated
with check (
  auth.uid() = user_id
  and status = 'published'
);

drop policy if exists "product_reviews_update_own" on public.product_reviews;
create policy "product_reviews_update_own"
on public.product_reviews
for update
to authenticated
using (auth.uid() = user_id)
with check (
  auth.uid() = user_id
  and status = 'published'
);

-- NOTE: RLS cannot reference OLD values. Column-level UPDATE grants prevent
-- clients from targeting status/id/created_at/updated_at. The WITH CHECK above
-- preserves ownership and published state at the row level. The BEFORE UPDATE
-- trigger public.enforce_product_review_update_rules() enforces OLD/NEW
-- immutability for id, product_id, user_id, and created_at as defense in depth.

-- No customer DELETE policy (intentional).

alter table public.product_rating_baselines enable row level security;
-- No policies: with RLS enabled and no permissive policies, anon/authenticated
-- have no row access. Table privileges are also revoked from client roles.
-- SECURITY DEFINER functions run with the function owner's privileges (verify
-- owner is an appropriate privileged role in the target environment).

commit;
