begin;
create or replace function public.confirm_order_payment(
  p_order_id uuid,
  p_admin_user_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.orders%rowtype;
  v_existing public.orders%rowtype;
begin
  select * into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'Order not found.';
  end if;

  if not exists (
    select 1 from public.admin_users where user_id = p_admin_user_id
  ) then
    raise exception 'Unauthorized: administrator access required.';
  end if;

  if v_order.payment_status = 'confirmed' then
    return jsonb_build_object(
      'order_id', v_order.id,
      'payment_status', v_order.payment_status,
      'payment_confirmed_at', v_order.payment_confirmed_at,
      'payment_confirmed_by', v_order.payment_confirmed_by,
      'already_confirmed', true
    );
  end if;

  if v_order.payment_status <> 'unpaid' then
    raise exception 'Unexpected payment status.';
  end if;

  update public.orders
  set payment_status = 'confirmed',
      payment_confirmed_at = clock_timestamp(),
      payment_confirmed_by = p_admin_user_id
  where id = p_order_id
    and payment_status = 'unpaid'
  returning * into v_existing;

  if not found then
    raise exception 'Unexpected payment status.';
  end if;

  return jsonb_build_object(
    'order_id', v_existing.id,
    'payment_status', v_existing.payment_status,
    'payment_confirmed_at', v_existing.payment_confirmed_at,
    'payment_confirmed_by', v_existing.payment_confirmed_by,
    'already_confirmed', false
  );
end;
$$;

revoke execute on function public.confirm_order_payment(uuid, uuid) from public;
revoke execute on function public.confirm_order_payment(uuid, uuid) from anon;
revoke execute on function public.confirm_order_payment(uuid, uuid) from authenticated;
grant execute on function public.confirm_order_payment(uuid, uuid) to service_role;

commit;
