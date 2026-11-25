-- CareNest: agency code rules.
--   * Sign-up (caregiver / patient): the agency code is required. There is no agency list at sign-up.
--   * Adding another agency after sign-in: search the agency by name, branch or postcode,
--     but its code is required; if an agency was picked from the list, the code must be its code.
--   * Switching between agencies you already belong to: nothing needed.
--   * The agency search is only for signed-in users now.
--
-- Run AFTER 010_agency_directory.sql. Safe to run more than once.
-- Dashboard -> SQL Editor -> New query -> paste -> Run.

-- ---------- Sign-up: caregivers and patients need the agency code ----------

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  meta jsonb := new.raw_user_meta_data;
  user_role text := meta ->> 'role';
  v_agency_id uuid;
begin
  if user_role = 'admin' then
    insert into public.agencies (name, branch_name, registration_number, email, phone, address, postcode, code)
    values (
      meta ->> 'agency_name',
      nullif(trim(meta ->> 'branch_name'), ''),
      meta ->> 'registration_number',
      new.email,
      meta ->> 'phone',
      meta ->> 'address',
      meta ->> 'postcode',
      public.generate_agency_code()
    )
    returning id into v_agency_id;
  elsif user_role in ('caregiver', 'patient') then
    select id into v_agency_id from public.agencies where code = upper(trim(coalesce(meta ->> 'agency_code', '')));
    if v_agency_id is null then
      raise exception 'Invalid agency code. Ask your agency for its code.';
    end if;
  else
    raise exception 'Invalid role';
  end if;

  insert into public.profiles (
    id, role, agency_id, email, first_name, last_name, phone, date_of_birth, address, postcode
  ) values (
    new.id, user_role, v_agency_id, new.email, meta ->> 'first_name', meta ->> 'last_name', meta ->> 'phone',
    nullif(meta ->> 'date_of_birth', '')::date, meta ->> 'address', meta ->> 'postcode'
  );

  if user_role = 'caregiver' then
    update public.caregivers set user_id = new.id
      where agency_id = v_agency_id and lower(email) = lower(new.email) and user_id is null;
    if not found then
      insert into public.caregivers (agency_id, user_id, first_name, last_name, email, phone)
      values (v_agency_id, new.id, coalesce(meta ->> 'first_name', ''), coalesce(meta ->> 'last_name', ''), new.email, meta ->> 'phone');
    end if;
  elsif user_role = 'patient' then
    update public.patients set user_id = new.id
      where agency_id = v_agency_id and lower(email) = lower(new.email) and user_id is null;
    if not found then
      insert into public.patients (agency_id, user_id, first_name, last_name, email, phone, date_of_birth, address, postcode)
      values (
        v_agency_id, new.id, coalesce(meta ->> 'first_name', ''), coalesce(meta ->> 'last_name', ''), new.email,
        meta ->> 'phone', nullif(meta ->> 'date_of_birth', '')::date, meta ->> 'address', meta ->> 'postcode'
      );
    end if;
  end if;

  return new;
end;
$$;

-- ---------- Agency search: signed-in users only (used when adding another agency) ----------

revoke execute on function public.search_agencies(text) from public, anon;
grant execute on function public.search_agencies(text) to authenticated;

-- ---------- The joining itself (only called by the two functions below) ----------

create or replace function public.join_agency_core(p_agency_id uuid, p_role text)
returns text language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  me public.profiles;
  who text;
begin
  select * into me from public.profiles where id = uid;
  if me.id is null then
    raise exception 'Please sign in again.';
  end if;
  if me.role = 'admin' then
    raise exception 'Office accounts belong to one agency. Use a separate email to join another agency.';
  end if;
  if p_role not in ('caregiver', 'patient') then
    raise exception 'Choose caregiver or patient.';
  end if;
  if exists (select 1 from public.caregivers where user_id = uid and agency_id = p_agency_id)
     or exists (select 1 from public.patients where user_id = uid and agency_id = p_agency_id) then
    raise exception 'You already belong to this agency.';
  end if;

  if p_role = 'caregiver' then
    -- Use the record the agency already made for this email, if there is one.
    update public.caregivers set user_id = uid
      where agency_id = p_agency_id and lower(email) = lower(me.email) and user_id is null;
    if not found then
      insert into public.caregivers (agency_id, user_id, first_name, last_name, email, phone)
      values (p_agency_id, uid, coalesce(me.first_name, ''), coalesce(me.last_name, ''), me.email, me.phone);
    end if;
  else
    update public.patients set user_id = uid
      where agency_id = p_agency_id and lower(email) = lower(me.email) and user_id is null;
    if not found then
      insert into public.patients (agency_id, user_id, first_name, last_name, email, phone, date_of_birth, address, postcode)
      values (p_agency_id, uid, coalesce(me.first_name, ''), coalesce(me.last_name, ''), me.email, me.phone,
              me.date_of_birth, me.address, me.postcode);
    end if;
  end if;

  who := coalesce(nullif(trim(coalesce(me.first_name, '') || ' ' || coalesce(me.last_name, '')), ''), me.email);
  perform public.notify_admins(p_agency_id, 'signup', who || ' joined as a ' || p_role, me.email,
    case p_role when 'caregiver' then '/admin/caregivers' else '/admin/patients' end);

  update public.profiles set agency_id = p_agency_id, role = p_role where id = uid;
  return p_role;
end;
$$;

-- ---------- Join by code only ----------

create or replace function public.join_agency(p_code text, p_role text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_agency uuid;
begin
  select id into v_agency from public.agencies where code = upper(trim(coalesce(p_code, '')));
  if v_agency is null then
    raise exception 'This agency code is not valid. Check it with the agency.';
  end if;
  return public.join_agency_core(v_agency, p_role);
end;
$$;

-- ---------- Join an agency picked from the list: its code is still required ----------

drop function if exists public.join_agency_by_id(uuid, text);
drop function if exists public.join_agency_by_id(uuid, text, text);
create function public.join_agency_by_id(p_agency_id uuid, p_code text, p_role text)
returns text language plpgsql security definer set search_path = public as $$
declare
  a public.agencies;
begin
  select * into a from public.agencies where id = p_agency_id;
  if a.id is null then
    raise exception 'That agency was not found.';
  end if;
  if trim(coalesce(p_code, '')) = '' then
    raise exception 'Please enter the agency code. Ask % for it.', a.name;
  end if;
  if a.code <> upper(trim(p_code)) then
    raise exception 'That code is not the code for %. Check it with the agency.', a.name;
  end if;
  return public.join_agency_core(a.id, p_role);
end;
$$;

-- ---------- Permissions ----------

do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('join_agency', 'join_agency_by_id')
  loop
    execute format('revoke execute on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;

  -- Internal: can only be reached through the two functions above (which check the code).
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'join_agency_core'
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;
