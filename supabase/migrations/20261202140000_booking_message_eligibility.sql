-- Allow owners to message signed-in customers who have a booking at their business.
-- Keep all existing owner, role, block, guest and unrelated-customer restrictions.
create or replace function public.start_storefront_conversation(
  p_recipient_user_id uuid,
  p_sender_role text,
  p_recipient_role text,
  p_sender_business_id uuid default null,
  p_recipient_business_id uuid default null,
  p_initial_message text default null
)
returns table (conversation_id uuid, request_status text, created boolean)
language plpgsql
security definer
set search_path = pg_catalog
as $function$
declare
  v_sender uuid := auth.uid();
  v_recipient uuid := p_recipient_user_id;
  v_context_business_id uuid;
  v_customer_id uuid;
  v_customer_label text := 'Customer';
  v_a_id uuid;
  v_b_id uuid;
  v_a_role text;
  v_b_role text;
  v_a_business_id uuid;
  v_b_business_id uuid;
  v_conversation_id uuid;
  v_status text;
  v_is_new boolean := false;
  v_match record;
begin
  if v_sender is null then
    raise exception using errcode = '28000', message = 'Authentication required.';
  end if;
  if p_initial_message is null or pg_catalog.char_length(pg_catalog.btrim(p_initial_message)) not between 1 and 2000 then
    raise exception using errcode = '22023', message = 'A message must contain between 1 and 2,000 characters.';
  end if;

  if p_recipient_role = 'hq' and v_recipient is null then
    select a.user_id into v_recipient
    from private.platform_admin_users as a
    order by a.granted_at asc, a.user_id asc
    limit 1;
  end if;

  if v_recipient is null or v_recipient = v_sender then
    raise exception using errcode = '22023', message = 'Choose another StoreNest account.';
  end if;
  if p_sender_role not in ('customer', 'business_owner', 'publisher', 'hq')
    or p_recipient_role not in ('customer', 'business_owner', 'publisher', 'hq') then
    raise exception using errcode = '22023', message = 'Choose a registered StoreNest role.';
  end if;
  if p_sender_role = p_recipient_role then
    raise exception using errcode = '22023', message = 'This release supports conversations between two different roles.';
  end if;
  if not private.storenest_message_role_is_valid(v_sender, p_sender_role, p_sender_business_id) then
    raise exception using errcode = '42501', message = 'Your selected StoreNest identity is unavailable.';
  end if;
  if not private.storenest_message_role_is_valid(v_recipient, p_recipient_role, p_recipient_business_id) then
    raise exception using errcode = '42501', message = 'The selected recipient identity is unavailable.';
  end if;

  if p_sender_role = 'business_owner' and p_recipient_role = 'customer' and p_sender_business_id is null
     or p_recipient_role = 'business_owner' and p_sender_role = 'customer' and p_recipient_business_id is null then
    raise exception using errcode = '22023', message = 'Select the StoreNest business for this customer conversation.';
  end if;
  if p_sender_role <> 'business_owner' and p_sender_business_id is not null
     or p_recipient_role <> 'business_owner' and p_recipient_business_id is not null then
    raise exception using errcode = '22023', message = 'A business identity can only be used by its owner.';
  end if;

  v_context_business_id := coalesce(p_sender_business_id, p_recipient_business_id);

  if p_sender_role = 'customer' and p_recipient_role = 'business_owner'
     or p_sender_role = 'business_owner' and p_recipient_role = 'customer' then
    if p_sender_role = 'customer' and not exists (
      select 1 from public.businesses as b
      where b.id = p_recipient_business_id and b.owner_id = v_recipient and b.is_published
    ) then
      raise exception using errcode = '42501', message = 'Customers can only contact the owner of a published StoreNest business.';
    end if;
    if p_sender_role = 'business_owner' and not exists (
      select 1 from public.storefront_orders as o
      where o.business_id = p_sender_business_id and o.customer_user_id = v_recipient
      union all
      select 1 from public.service_booking_requests as booking
      where booking.business_id = p_sender_business_id and booking.customer_user_id = v_recipient
      union all
      select 1 from public.storefront_conversations as prior
      where prior.business_id = p_sender_business_id
        and (prior.participant_a_id = v_recipient or prior.participant_b_id = v_recipient)
    ) then
      raise exception using errcode = '42501', message = 'A business can only start a customer conversation from its existing order, booking or conversation record.';
    end if;
  elsif p_sender_role = 'business_owner' and p_recipient_role = 'publisher'
     or p_sender_role = 'publisher' and p_recipient_role = 'business_owner' then
    if not exists (
      select 1
      from public.business_owner_profiles as owner_profile
      join public.publisher_profiles as publisher on publisher.id = owner_profile.referred_by_publisher_id
      where owner_profile.user_id = case when p_sender_role = 'business_owner' then v_sender else v_recipient end
        and publisher.user_id = case when p_sender_role = 'publisher' then v_sender else v_recipient end
    ) then
      raise exception using errcode = '42501', message = 'Publisher and Business Owner conversations require an existing referral relationship.';
    end if;
  elsif p_sender_role = 'customer' and p_recipient_role = 'publisher'
     or p_sender_role = 'publisher' and p_recipient_role = 'customer' then
    null;
  elsif p_sender_role = 'hq' or p_recipient_role = 'hq' then
    null;
  else
    raise exception using errcode = '22023', message = 'This StoreNest role pairing is not available.';
  end if;

  if p_sender_role = 'customer' then v_customer_id := v_sender;
  elsif p_recipient_role = 'customer' then v_customer_id := v_recipient;
  end if;
  if v_customer_id is not null then
    select coalesce(nullif(pg_catalog.btrim(p.profile_name), ''), 'Customer')
      into v_customer_label
    from public.customer_profiles as p where p.user_id = v_customer_id;
  end if;

  if v_sender < v_recipient then
    v_a_id := v_sender; v_b_id := v_recipient;
    v_a_role := p_sender_role; v_b_role := p_recipient_role;
    v_a_business_id := p_sender_business_id; v_b_business_id := p_recipient_business_id;
  else
    v_a_id := v_recipient; v_b_id := v_sender;
    v_a_role := p_recipient_role; v_b_role := p_sender_role;
    v_a_business_id := p_recipient_business_id; v_b_business_id := p_sender_business_id;
  end if;

  if exists (
    select 1 from public.message_user_blocks as block
    where (block.blocker_user_id = v_sender and block.blocked_user_id = v_recipient)
       or (block.blocked_user_id = v_sender and block.blocker_user_id = v_recipient)
  ) then
    raise exception using errcode = '42501', message = 'Messaging is blocked between these accounts.';
  end if;

  insert into public.storefront_conversations (
    business_id, customer_id, customer_label, participant_a_id, participant_b_id,
    participant_a_role, participant_b_role, participant_a_business_id, participant_b_business_id,
    requester_user_id, request_status
  )
  values (
    v_context_business_id, v_customer_id, v_customer_label, v_a_id, v_b_id,
    v_a_role, v_b_role, v_a_business_id, v_b_business_id, v_sender, 'pending'
  )
  on conflict do nothing
  returning id into v_conversation_id;

  if v_conversation_id is not null then
    v_is_new := true;
    v_status := 'pending';
  else
    select c.id, c.request_status, c.participant_a_role, c.participant_b_role,
           c.participant_a_business_id, c.participant_b_business_id
      into v_match
    from public.storefront_conversations as c
    where c.participant_a_id = v_a_id and c.participant_b_id = v_b_id
      and c.business_id is not distinct from v_context_business_id
    for update;
    if v_match.id is null then
      raise exception using errcode = '40001', message = 'The conversation is being created. Please try again.';
    end if;
    v_conversation_id := v_match.id;
    v_status := v_match.request_status;

    if v_status = 'declined' then
      raise exception using errcode = '42501', message = 'This message request was declined.';
    elsif v_status = 'pending' and exists (
      select 1 from public.storefront_conversations as c
      where c.id = v_conversation_id and c.requester_user_id <> v_sender
    ) then
      return query select v_conversation_id, v_status, false;
      return;
    elsif v_status = 'pending' then
      raise exception using errcode = '42501', message = 'Your message request is awaiting a response.';
    end if;

    if v_match.participant_a_role is distinct from v_a_role
       or v_match.participant_b_role is distinct from v_b_role
       or v_match.participant_a_business_id is distinct from v_a_business_id
       or v_match.participant_b_business_id is distinct from v_b_business_id then
      raise exception using errcode = '22023', message = 'This conversation already uses another StoreNest identity.';
    end if;

    insert into public.storefront_messages (conversation_id, sender_id, body)
    values (v_conversation_id, v_sender, p_initial_message);
  end if;

  if v_is_new then
    insert into public.storefront_messages (conversation_id, sender_id, body)
    values (v_conversation_id, v_sender, p_initial_message);
  end if;

  return query select v_conversation_id, v_status, v_is_new;
end;
$function$;

revoke all on function public.start_storefront_conversation(uuid, text, text, uuid, uuid, text) from public, anon;
grant execute on function public.start_storefront_conversation(uuid, text, text, uuid, uuid, text) to authenticated;

create or replace function public.get_my_message_contacts()
returns table (
  contact_user_id uuid,
  contact_role text,
  contact_display_name text,
  business_id uuid,
  business_name text
)
language sql
stable
security definer
set search_path = pg_catalog
as $function$
  select owner_profile.user_id, 'business_owner'::text, coalesce(nullif(pg_catalog.btrim(business.name), ''), owner_profile.full_name, 'Business Owner'),
         business.id, nullif(pg_catalog.btrim(business.name), '')
  from public.publisher_profiles as publisher
  join public.business_owner_profiles as owner_profile on owner_profile.referred_by_publisher_id = publisher.id
  left join public.businesses as business on business.owner_id = owner_profile.user_id
  where publisher.user_id = auth.uid() and publisher.status = 'active'
  union all
  select publisher.user_id, 'publisher'::text, publisher.display_name, business.id, nullif(pg_catalog.btrim(business.name), '')
  from public.business_owner_profiles as owner_profile
  join public.publisher_profiles as publisher on publisher.id = owner_profile.referred_by_publisher_id and publisher.status = 'active'
  left join public.businesses as business on business.owner_id = owner_profile.user_id
  where owner_profile.user_id = auth.uid()
  union all
  select linked.customer_user_id, 'customer'::text, coalesce(nullif(pg_catalog.btrim(customer.profile_name), ''), 'Customer'),
         linked.business_id, nullif(pg_catalog.btrim(business.name), '')
  from (
    select orders.customer_user_id, orders.business_id
    from public.storefront_orders as orders
    where orders.customer_user_id is not null
    union
    select booking.customer_user_id, booking.business_id
    from public.service_booking_requests as booking
    where booking.customer_user_id is not null
  ) as linked
  join public.businesses as business on business.id = linked.business_id and business.owner_id = auth.uid()
  join public.customer_profiles as customer on customer.user_id = linked.customer_user_id
  group by linked.customer_user_id, customer.profile_name, linked.business_id, business.name
  order by 3, 5 nulls first;
$function$;

revoke all on function public.get_my_message_contacts() from public, anon;
grant execute on function public.get_my_message_contacts() to authenticated;
