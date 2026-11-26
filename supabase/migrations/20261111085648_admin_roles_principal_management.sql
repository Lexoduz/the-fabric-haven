-- Admin roles & principal-admin management for Genera Sherif Fabrics Store
-- Migration file only. PREPARATION ONLY: DO NOT apply/execute without review/approval.
-- Additive/idempotent-minded where safe; fails fast on unexpected state to avoid silently
-- overwriting or weakening security.
--
-- Verified current state (read-only inspection / user-provided):
--   * public.admin_users: user_id uuid PK (FK auth.users), created_at timestamptz not null default now()
--   * RLS enabled; existing policy "admin_users self read" (SELECT to authenticated, auth.uid() = user_id)
--   * Grants/revokes as in drizzle/migrations/0001_migration.sql (authenticated: SELECT only; no direct
--     INSERT/UPDATE/DELETE for authenticated/anon). service_role retains full access.
--   * Existing product admin policies authorize membership via EXISTS in public.admin_users (role-agnostic).
--   * Verified principal admin: abdulqadrio@gmail.com, user_id ffc2624a-3811-493a-b7e4-fc53918c68ff
--   * public.orders must not be modified by this migration.
--
-- CRITICAL: service_role BYPASSES RLS in Supabase/PostgREST contexts. Therefore:
--   * Any future server-side admin-management endpoint MUST independently authenticate the caller,
--     load/verify that the caller's public.admin_users.role is 'principal_admin' (server-side),
--     and only then perform privileged actions using supabaseAdmin/service-role credentials.
--   * NEVER trust a role, user id, or authorization claim supplied by the browser/client payload.
--   * NEVER expose the service-role key (or any secret key) to frontend/client code.
--   * Database privileges/policies here are defense in depth; they do not replace server-side checks.
--
-- Scope (new/changed objects in this migration only):
--   - public.admin_users.role (+ constraint + single-principal index)
--   - principal backfill/guards, helper function for caller principal check, admin_users RLS policies
--   - NO changes to public.orders, products, cart/checkout tables, storage, or existing migrations.

begin;

do $$
declare
  v_principal uuid := 'ffc2624a-3811-493a-b7e4-fc53918c68ff';
  v_col_exists boolean;
  v_col_udt text;
  v_col_nullable text;
  v_user_id_udt text;
  v_created_udt text;
  v_pk_ok boolean;
  v_policy_qual text;
  v_policy_with_check text;
  v_policy_roles name[];
  v_policy_cmd text;
  v_policy_qual_norm text;
  v_policy_permissive text;
  v_rls_enabled boolean;
  v_constraint_def text;
  v_index_unique boolean;
  v_index_pred text;
  v_index_natts smallint;
  v_index_nkeyatts smallint;
  v_index_ok boolean;
begin
  if to_regclass('public.admin_users') is null then
    raise exception 'public.admin_users does not exist; refusing to proceed';
  end if;

  -- Fail safely if core structure does not match verified expectations.
  select data_type into v_user_id_udt
  from information_schema.columns
  where table_schema = 'public' and table_name = 'admin_users' and column_name = 'user_id';
  if v_user_id_udt is distinct from 'uuid' then
    raise exception 'admin_users.user_id missing or unexpected type (%); refusing to proceed', v_user_id_udt;
  end if;

  select data_type into v_created_udt
  from information_schema.columns
  where table_schema = 'public' and table_name = 'admin_users' and column_name = 'created_at';
  if v_created_udt is null
     or v_created_udt not in ('timestamp with time zone', 'timestamp without time zone') then
    raise exception 'admin_users.created_at missing or unexpected type (%); refusing to proceed', v_created_udt;
  end if;

  select exists (
    select 1
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    join pg_attribute a on a.attrelid = t.oid and a.attnum = c.conkey[1] and not a.attisdropped
    where n.nspname = 'public'
      and t.relname = 'admin_users'
      and c.contype = 'p'
      and array_length(c.conkey, 1) = 1
      and a.attname = 'user_id'
  ) into v_pk_ok;
  if not v_pk_ok then
    raise exception 'admin_users primary key missing or differs (expected single-column PK on public.admin_users.user_id); refusing to proceed';
  end if;

  select c.relrowsecurity into v_rls_enabled
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'admin_users';
  if v_rls_enabled is distinct from true then
    raise exception 'admin_users RLS is not enabled as expected; refusing to proceed';
  end if;

  -- 1) Add role column (TEXT NOT NULL, default ''admin''). Fail if an unexpected column already exists.
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'admin_users' and column_name = 'role'
  ) into v_col_exists;

  if not v_col_exists then
    alter table public.admin_users
      add column role text not null default 'admin';
  else
    select data_type, is_nullable
      into v_col_udt, v_col_nullable
    from information_schema.columns
    where table_schema = 'public' and table_name = 'admin_users' and column_name = 'role';
    if v_col_udt <> 'text' then
      raise exception 'admin_users.role exists with unexpected type (%); refusing to modify', v_col_udt;
    end if;
    -- Ensure NOT NULL/default semantics if column pre-existed (safe tightening only when consistent).
    alter table public.admin_users alter column role set default 'admin';
    if v_col_nullable = 'YES' then
      -- Do not guess values; make deterministic for known principal/others only if no NULLs remain.
      if exists (select 1 from public.admin_users where role is null) then
        raise exception 'admin_users.role contains NULL values; refusing to backfill implicitly';
      end if;
      alter table public.admin_users alter column role set not null;
    end if;
  end if;

  -- 2) Allowed values only: ''principal_admin'' and ''admin''. Conservative verification if present.
  select pg_get_constraintdef(c.oid)
    into v_constraint_def
  from pg_constraint c
  join pg_class t on t.oid = c.conrelid
  join pg_namespace n on n.oid = t.relnamespace
  where n.nspname = 'public' and t.relname = 'admin_users' and c.conname = 'admin_users_role_check';

  if v_constraint_def is null then
    alter table public.admin_users
      add constraint admin_users_role_check check (role in ('principal_admin', 'admin'));
  else
    -- Must be: CHECK constraint, on public.admin_users, validated, constraining exactly the role column,
    -- and expression equivalent to exactly: role IN ('principal_admin', 'admin') (either order).
    -- Conservative normalization: strip outer CHECK(...) wrapper once only (case-insensitively) and remove
    -- whitespace; preserve meaningful parentheses and exact case of string literals (no blanket lowercasing).
    -- No regex extraction of quoted strings is used as proof. If equivalence cannot be established reliably,
    -- abort (do not drop, replace, or silently accept).
    if not exists (
      select 1
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
      where n.nspname = 'public'
        and t.relname = 'admin_users'
        and c.conname = 'admin_users_role_check'
        and c.contype = 'c'
        and c.convalidated = true
        and c.conkey = array[(
          select a.attnum
          from pg_attribute a
          where a.attrelid = t.oid and a.attname = 'role' and not a.attisdropped
        )]::smallint[]
        and regexp_replace(regexp_replace(pg_get_constraintdef(c.oid), '^\s*check\s*\((.*)\)\s*$', '\1', 'i'), '\s+', '', 'g') in (
          '(role=any(array[''principal_admin''::text,''admin''::text]))',
          'role=any(array[''principal_admin''::text,''admin''::text])',
          '(role=any(array[''admin''::text,''principal_admin''::text]))',
          'role=any(array[''admin''::text,''principal_admin''::text])',
          '(rolein(''principal_admin''::text,''admin''::text))',
          'rolein(''principal_admin''::text,''admin''::text)',
          '(rolein(''admin''::text,''principal_admin''::text))',
          'rolein(''admin''::text,''principal_admin''::text)',
          '(role=any(array[''principal_admin'',''admin'']))',
          'role=any(array[''principal_admin'',''admin''])',
          '(role=any(array[''admin'',''principal_admin'']))',
          'role=any(array[''admin'',''principal_admin''])',
          '(rolein(''principal_admin'',''admin''))',
          'rolein(''principal_admin'',''admin'')',
          '(rolein(''admin'',''principal_admin''))',
          'rolein(''admin'',''principal_admin'')'
        )
    ) then
      raise exception 'admin_users_role_check exists but equivalence to CHECK (role IN (''principal_admin'', ''admin'')) cannot be established reliably (validated CHECK on public.admin_users.role required); definition: %', v_constraint_def;
    end if;
    -- Existing correct/equivalent constraint preserved.
  end if;

  -- 3) At most one principal_admin account. Verify definition if already present.
  select i.indisunique, pg_get_expr(i.indpred, i.indrelid), i.indnatts, i.indnkeyatts
    into v_index_unique, v_index_pred, v_index_natts, v_index_nkeyatts
  from pg_class idx
  join pg_namespace n on n.oid = idx.relnamespace
  join pg_index i on i.indexrelid = idx.oid
  join pg_class tbl on tbl.oid = i.indrelid
  join pg_namespace tbl_ns on tbl_ns.oid = tbl.relnamespace
  where n.nspname = 'public'
    and idx.relname = 'admin_users_one_principal_idx'
    and tbl.relname = 'admin_users'
    and tbl_ns.nspname = 'public';

  if not found then
    create unique index admin_users_one_principal_idx
      on public.admin_users (role)
      where role = 'principal_admin';
  else
    -- Accept only if: belongs to public.admin_users, unique, partial predicate exactly
    -- role = 'principal_admin', single key column is actual role (not expression/other),
    -- and no included columns (indnkeyatts/indnatts). Uses pg_index, pg_attribute, pg_get_indexdef.
    v_index_ok := v_index_unique
      and v_index_pred in (
        '(role = ''principal_admin''::text)',
        '((role = ''principal_admin''::text))'
      )
      and v_index_natts = 1
      and v_index_nkeyatts = 1
      and exists (
        select 1
        from pg_class idx
        join pg_namespace n on n.oid = idx.relnamespace
        join pg_index i on i.indexrelid = idx.oid
        join pg_class tbl on tbl.oid = i.indrelid
        join pg_namespace tbl_ns on tbl_ns.oid = tbl.relnamespace
        join pg_attribute a on a.attrelid = tbl.oid and a.attnum = i.indkey[0]
        where n.nspname = 'public'
          and idx.relname = 'admin_users_one_principal_idx'
          and tbl.relname = 'admin_users'
          and tbl_ns.nspname = 'public'
          and i.indkey[0] > 0
          and a.attname = 'role'
      );
    if not v_index_ok then
      raise exception 'admin_users_one_principal_idx exists with unexpected definition (unique=% , predicate=% , indnatts=% , indnkeyatts=% , indexdef=%); refusing to proceed', v_index_unique, v_index_pred, v_index_natts, v_index_nkeyatts, (select pg_get_indexdef(i.indexrelid) from pg_class idx join pg_namespace n on n.oid = idx.relnamespace join pg_index i on i.indexrelid = idx.oid where n.nspname='public' and idx.relname='admin_users_one_principal_idx');
    end if;
    -- Existing correct index preserved (including index created by a successful prior run).
  end if;

  -- 4) Backfill: verified principal only. Fail if row missing or if another principal exists.
  if not exists (select 1 from public.admin_users where user_id = v_principal) then
    raise exception 'Verified principal admin row (%) not found in public.admin_users; refusing to proceed', v_principal;
  end if;

  update public.admin_users
    set role = 'principal_admin'
    where user_id = v_principal;

  if exists (
    select 1 from public.admin_users
    where role = 'principal_admin' and user_id <> v_principal
  ) then
    raise exception 'Another principal_admin exists; refusing to continue (only % may be principal_admin)', v_principal;
  end if;

  -- 5) Preserve existing self-read capability (every admin can read own membership and role).
  select p.qual, p.with_check, p.roles, p.cmd, p.permissive
    into v_policy_qual, v_policy_with_check, v_policy_roles, v_policy_cmd, v_policy_permissive
  from pg_policies p
  where p.schemaname = 'public'
    and p.tablename = 'admin_users'
    and p.policyname = 'admin_users self read';

  if not found then
    create policy "admin_users self read"
      on public.admin_users
      for select to authenticated
      using (auth.uid() = user_id);
  else
    v_policy_qual_norm := regexp_replace(lower(coalesce(v_policy_qual, '')), '\s+', '', 'g');
    v_policy_qual_norm := regexp_replace(v_policy_qual_norm, '^\(+', '');
    v_policy_qual_norm := regexp_replace(v_policy_qual_norm, '\)+$', '');
    if not (
      v_policy_cmd = 'SELECT'
      and cardinality(v_policy_roles) = 1
      and v_policy_roles[1] = 'authenticated'::name
      and v_policy_with_check is null
      and v_policy_permissive = 'PERMISSIVE'
      and v_policy_qual_norm in ('auth.uid()=user_id', 'user_id=auth.uid()')
    ) then
      raise exception 'admin_users self read policy exists but does not match intended definition (cmd=%, roles=%, qual=%, with_check=%); refusing to proceed', v_policy_cmd, v_policy_roles, v_policy_qual, v_policy_with_check;
    end if;
    -- Existing correct policy preserved.
  end if;

  -- Keep table privileges tight: authenticated may SELECT only (existing intent). No direct writes.
  -- Enforced at privilege layer (not UI): authenticated/anon cannot INSERT/UPDATE/DELETE admin_users.
  grant select on public.admin_users to authenticated;
  revoke insert, update, delete on public.admin_users from authenticated, anon;
  revoke all on public.admin_users from anon;
end $$;

-- 6) Helper to check whether the CALLER (auth.uid()) is principal_admin without recursive RLS.
-- SECURITY: takes no user-id argument to avoid exposing whether arbitrary user IDs are principal.
-- It answers only "is the current authenticated caller the principal admin?".
-- SECURITY DEFINER is required so the check can read public.admin_users even when evaluated in
-- policy contexts; fixed search_path prevents object shadowing. Function owner must be trusted
-- and able to read admin_users (we set owner to postgres when available).
create or replace function public.is_principal_admin()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (
    select 1
    from public.admin_users au
    where au.user_id = auth.uid()
      and au.role = 'principal_admin'
  );
$$;

-- Ensure trusted owner (defense in depth for SECURITY DEFINER). Abort if it cannot be established.
do $$
declare
  v_fn_oid oid;
  v_owner text;
  v_owner_can_read boolean;
begin
  select p.oid, pg_get_userbyid(p.proowner)
    into v_fn_oid, v_owner
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname = 'is_principal_admin'
    and pg_get_function_identity_arguments(p.oid) = '';

  if v_fn_oid is null then
    raise exception 'public.is_principal_admin() not found; refusing to proceed';
  end if;

  -- Prefer trusted postgres owner when available (can read admin_users; BYPASSRLS avoids recursive RLS issues).
  if exists (select 1 from pg_roles where rolname = 'postgres') then
    if v_owner is distinct from 'postgres' then
      execute 'alter function public.is_principal_admin() owner to postgres';
      v_owner := 'postgres';
    end if;
  end if;

  if v_owner is null then
    raise exception 'Could not determine owner for public.is_principal_admin(); refusing to proceed';
  end if;

  -- Require the function owner to be able to read admin_users; abort rather than silently skipping.
  select has_table_privilege(v_owner, 'public.admin_users', 'SELECT') into v_owner_can_read;
  if v_owner_can_read is distinct from true then
    raise exception 'Trusted owner for public.is_principal_admin() could not be established (owner % cannot read public.admin_users); refusing to proceed', v_owner;
  end if;

  -- Final owner must be a superuser or have BYPASSRLS; do not continue with an owner subject to RLS.
  if not exists (
    select 1 from pg_roles r
    where r.rolname = v_owner and (r.rolsuper or r.rolbypassrls)
  ) then
    raise exception 'Trusted owner for public.is_principal_admin() could not be verified (owner % lacks rolsuper/BYPASSRLS); refusing to proceed', v_owner;
  end if;
end $$;

-- Least-privilege execution for intended use (caller check in RLS/policies): authenticated only.
-- service_role bypasses RLS and does not require this function for authorization.
revoke all on function public.is_principal_admin() from public;
revoke all on function public.is_principal_admin() from anon;
revoke all on function public.is_principal_admin() from authenticated;
grant execute on function public.is_principal_admin() to authenticated;

-- 7) Principal-only management policies for admin_users (defense in depth).
-- Security decisions:
--   * Authenticated users have NO table-level INSERT/UPDATE/DELETE grants (revoked above) and we do NOT
--     grant them here. Therefore direct client writes by authenticated users remain impossible even if a
--     policy existed; privilege layer is primary for blocking authenticated writes.
--   * service_role bypasses RLS. Any server-side admin-management endpoint using supabaseAdmin/service_role
--     MUST independently authenticate the caller and verify caller's admin_users.role is 'principal_admin'
--     before taking privileged actions. NEVER trust role/user data from the browser. NEVER expose service key.
--   * Policies below enforce principal-only intent and protect the verified principal row (no demote/delete/
--     replace, no other principal) for non-bypass execution paths. Ordinary admins cannot manage admin records
--     or self-promote. Principal row cannot be demoted or deleted through ordinary application operations.
--   * Existing product admin policies (EXISTS in public.admin_users) remain valid and unchanged: both principal
--     and ordinary admins keep product-management authorization. public.orders unchanged.

drop policy if exists "admin_users principal insert" on public.admin_users;
create policy "admin_users principal insert"
  on public.admin_users
  for insert
  to authenticated
  with check (
    public.is_principal_admin()
    and role = 'admin'
    and user_id <> 'ffc2624a-3811-493a-b7e4-fc53918c68ff'::uuid
  );

drop policy if exists "admin_users principal update" on public.admin_users;
create policy "admin_users principal update"
  on public.admin_users
  for update
  to authenticated
  using (
    public.is_principal_admin()
    and user_id <> 'ffc2624a-3811-493a-b7e4-fc53918c68ff'::uuid
    and role = 'admin'
  )
  with check (
    public.is_principal_admin()
    and user_id <> 'ffc2624a-3811-493a-b7e4-fc53918c68ff'::uuid
    and role = 'admin'
  );

drop policy if exists "admin_users principal delete" on public.admin_users;
create policy "admin_users principal delete"
  on public.admin_users
  for delete
  to authenticated
  using (
    public.is_principal_admin()
    and user_id <> 'ffc2624a-3811-493a-b7e4-fc53918c68ff'::uuid
    and role = 'admin'
  );

commit;

-- ---------------------------------------------------------------------------
-- POST-APPLY VERIFICATION (read-only). Run after applying in target environment.
-- ---------------------------------------------------------------------------
-- 1) Column/constraints:
-- SELECT column_name, data_type, is_nullable, column_default
-- FROM information_schema.columns
-- WHERE table_schema='public' AND table_name='admin_users' ORDER BY ordinal_position;
-- SELECT conname, pg_get_constraintdef(c.oid)
-- FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
-- WHERE n.nspname='public' AND t.relname='admin_users';
-- SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='admin_users';
--
-- 2) Principal row:
-- SELECT user_id, role FROM public.admin_users WHERE user_id='ffc2624a-3811-493a-b7e4-fc53918c68ff';
-- SELECT count(*) FILTER (WHERE role='principal_admin') AS principal_count FROM public.admin_users;
--
-- 3) RLS/policies/privileges:
-- SELECT policyname, roles, cmd, qual, with_check FROM pg_policies
-- WHERE schemaname='public' AND tablename='admin_users' ORDER BY policyname;
-- SELECT grantee, privilege_type FROM information_schema.role_table_grants
-- WHERE table_schema='public' AND table_name='admin_users' ORDER BY 1,2;
--
-- 4) Function:
-- SELECT proname, prosecdef, proconfig, pg_get_function_identity_arguments(p.oid) AS args, pg_get_userbyid(proowner) AS owner
-- FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
-- WHERE n.nspname='public' AND p.proname='is_principal_admin';
-- SELECT grantee, privilege_type FROM information_schema.routine_privileges
-- WHERE routine_schema='public' AND routine_name='is_principal_admin';
--
-- Expected: principal is principal_admin; only one principal; authenticated has SELECT (and no direct
-- INSERT/UPDATE/DELETE grants on admin_users); is_principal_admin() has no args, SECURITY DEFINER,
-- safe search_path, trusted owner, and execute granted only as intended; orders/products policies unchanged.
