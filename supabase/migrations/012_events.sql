-- CareNest: events.
--   * The office creates events (training, team meetings, coffee mornings...) and invites
--     everyone, all caregivers, all patients, or chosen people.
--   * Invited caregivers / patients answer "Going" or "Can't go" and can change their answer
--     until the event starts.
--   * Optional limit on places: when full, nobody else can say "Going" (no waitlist).
--   * Caregivers and patients only see head counts, never who else is going.
--   * Every change goes through the functions below so the right people are notified.
--
-- Run AFTER 011_agency_code_rules.sql. Safe to run more than once.
-- Dashboard -> SQL Editor -> New query -> paste -> Run.

-- ---------- Tables ----------

create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references public.agencies (id) on delete cascade,
  title text not null check (length(trim(title)) between 1 and 120),
  description text,
  location text,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  -- 'chosen' = only the people in event_invites.
  audience text not null check (audience in ('everyone', 'caregivers', 'patients', 'chosen')),
  -- Number of places; empty = no limit.
  capacity int check (capacity is null or capacity between 1 and 1000),
  status text not null default 'scheduled' check (status in ('scheduled', 'cancelled')),
  cancel_reason text,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create index if not exists events_agency_idx on public.events (agency_id, starts_at desc);

-- The people invited to a 'chosen' event.
create table if not exists public.event_invites (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id) on delete cascade,
  caregiver_id uuid references public.caregivers (id) on delete cascade,
  patient_id uuid references public.patients (id) on delete cascade,
  check (num_nonnulls(caregiver_id, patient_id) = 1)
);

create unique index if not exists event_invites_cg_idx on public.event_invites (event_id, caregiver_id) where caregiver_id is not null;
create unique index if not exists event_invites_pt_idx on public.event_invites (event_id, patient_id) where patient_id is not null;

-- "Going" / "Can't go" answers. One per person per event.
create table if not exists public.event_responses (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id) on delete cascade,
  caregiver_id uuid references public.caregivers (id) on delete cascade,
  patient_id uuid references public.patients (id) on delete cascade,
  response text not null check (response in ('going', 'not_going')),
  responded_by uuid references auth.users (id) on delete set null default auth.uid(),
  responded_at timestamptz not null default now(),
  check (num_nonnulls(caregiver_id, patient_id) = 1)
);

create unique index if not exists event_responses_cg_idx on public.event_responses (event_id, caregiver_id) where caregiver_id is not null;
create unique index if not exists event_responses_pt_idx on public.event_responses (event_id, patient_id) where patient_id is not null;

-- ---------- Who can read what ----------
-- The office reads everything for its agency. Caregivers and patients have no direct access:
-- they use my_events() (head counts only) and respond_to_event().
-- All changes go through the functions below.

alter table public.events enable row level security;
alter table public.event_invites enable row level security;
alter table public.event_responses enable row level security;

drop policy if exists "Office reads events" on public.events;
create policy "Office reads events" on public.events
  for select to authenticated using (public.is_agency_admin(agency_id));

drop policy if exists "Office reads event invites" on public.event_invites;
create policy "Office reads event invites" on public.event_invites
  for select to authenticated
  using (exists (select 1 from public.events e where e.id = event_id and public.is_agency_admin(e.agency_id)));

drop policy if exists "Office reads event answers" on public.event_responses;
create policy "Office reads event answers" on public.event_responses
  for select to authenticated
  using (exists (select 1 from public.events e where e.id = event_id and public.is_agency_admin(e.agency_id)));

-- ---------- Everyone invited to an event (active caregivers / patients) ----------
-- user_id is empty for people without an app login (they are invited but can't answer).

create or replace function public.event_people(p_event_id uuid)
returns table (caregiver_id uuid, patient_id uuid, user_id uuid)
language sql stable security definer set search_path = public as $$
  select c.id, null::uuid, c.user_id
  from public.events e
  join public.caregivers c on c.agency_id = e.agency_id and c.status = 'active'
  where e.id = p_event_id
    and (e.audience in ('everyone', 'caregivers')
         or (e.audience = 'chosen'
             and exists (select 1 from public.event_invites i where i.event_id = e.id and i.caregiver_id = c.id)))
  union all
  select null::uuid, p.id, p.user_id
  from public.events e
  join public.patients p on p.agency_id = e.agency_id and p.status = 'active'
  where e.id = p_event_id
    and (e.audience in ('everyone', 'patients')
         or (e.audience = 'chosen'
             and exists (select 1 from public.event_invites i where i.event_id = e.id and i.patient_id = p.id)));
$$;

-- "Tue 18/11 10:00 · Community Hall"
create or replace function public.event_when_where(p_starts_at timestamptz, p_location text)
returns text language sql stable as $$
  select public.fmt_when(p_starts_at) || coalesce(' · ' || nullif(trim(p_location), ''), '');
$$;

-- ---------- Office: create or edit an event ----------

create or replace function public.save_event(
  p_event_id uuid,
  p_title text,
  p_description text,
  p_location text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_audience text,
  p_capacity int,
  p_caregiver_ids uuid[] default '{}',
  p_patient_ids uuid[] default '{}'
)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_agency uuid := public.my_agency_id();
  v_cg uuid[] := coalesce(p_caregiver_ids, '{}');
  v_pt uuid[] := coalesce(p_patient_ids, '{}');
  old_e public.events;
  v_id uuid;
  v_title text := trim(coalesce(p_title, ''));
  v_going int;
  v_before uuid[] := '{}';
  v_changed boolean := false;
  v_link text;
  r record;
begin
  if not public.is_agency_admin(v_agency) then
    raise exception 'Only the agency office can manage events.';
  end if;
  if v_title = '' then
    raise exception 'Please give the event a title.';
  end if;
  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then
    raise exception 'The event must end after it starts.';
  end if;
  if p_starts_at < now() then
    raise exception 'The event must start in the future.';
  end if;
  if p_audience is null or p_audience not in ('everyone', 'caregivers', 'patients', 'chosen') then
    raise exception 'Choose who is invited.';
  end if;
  if p_capacity is not null and p_capacity < 1 then
    raise exception 'Places must be at least 1. Leave it empty for no limit.';
  end if;
  if p_audience = 'chosen' then
    if cardinality(v_cg) + cardinality(v_pt) = 0 then
      raise exception 'Choose at least one person to invite.';
    end if;
    if exists (select 1 from unnest(v_cg) x where not exists (select 1 from public.caregivers c where c.id = x and c.agency_id = v_agency))
       or exists (select 1 from unnest(v_pt) x where not exists (select 1 from public.patients p where p.id = x and p.agency_id = v_agency)) then
      raise exception 'Someone you chose is not in this agency.';
    end if;
  end if;

  if p_event_id is null then
    insert into public.events (agency_id, title, description, location, starts_at, ends_at, audience, capacity)
    values (v_agency, v_title, nullif(trim(p_description), ''), nullif(trim(p_location), ''),
            p_starts_at, p_ends_at, p_audience, p_capacity)
    returning id into v_id;
  else
    select * into old_e from public.events where id = p_event_id and agency_id = v_agency for update;
    if old_e.id is null then
      raise exception 'That event was not found.';
    end if;
    if old_e.status = 'cancelled' then
      raise exception 'This event was cancelled and can no longer be changed.';
    end if;
    if old_e.starts_at <= now() then
      raise exception 'This event has already started and can no longer be changed.';
    end if;
    select coalesce(array_agg(ep.user_id), '{}') into v_before from public.event_people(p_event_id) ep where ep.user_id is not null;
    v_changed := old_e.starts_at <> p_starts_at or old_e.ends_at <> p_ends_at
                 or coalesce(old_e.location, '') <> coalesce(nullif(trim(p_location), ''), '');
    update public.events
    set title = v_title, description = nullif(trim(p_description), ''), location = nullif(trim(p_location), ''),
        starts_at = p_starts_at, ends_at = p_ends_at, audience = p_audience, capacity = p_capacity, updated_at = now()
    where id = p_event_id;
    v_id := p_event_id;
  end if;

  -- The invite list (only used for 'chosen').
  if p_audience = 'chosen' then
    delete from public.event_invites i
    where i.event_id = v_id
      and not (coalesce(i.caregiver_id = any (v_cg), false) or coalesce(i.patient_id = any (v_pt), false));
    insert into public.event_invites (event_id, caregiver_id)
      select distinct v_id, x from unnest(v_cg) x on conflict do nothing;
    insert into public.event_invites (event_id, patient_id)
      select distinct v_id, x from unnest(v_pt) x on conflict do nothing;
  else
    delete from public.event_invites where event_id = v_id;
  end if;

  -- Answers from people who are no longer invited are removed.
  delete from public.event_responses er
  where er.event_id = v_id
    and not exists (
      select 1 from public.event_people(v_id) ep
      where ep.caregiver_id is not distinct from er.caregiver_id and ep.patient_id is not distinct from er.patient_id
    );

  select count(*) into v_going from public.event_responses where event_id = v_id and response = 'going';
  if p_capacity is not null and v_going > p_capacity then
    raise exception '% people are already going. Places cannot be fewer than that.', v_going;
  end if;

  -- New invitees get an invitation; people already invited hear about a new time or place
  -- (unless they said they can't go).
  for r in select * from public.event_people(v_id) ep where ep.user_id is not null loop
    v_link := case when r.caregiver_id is not null then '/caregiver/events' else '/patient/events' end;
    if not (r.user_id = any (v_before)) then
      perform public.notify(r.user_id, v_agency, 'event', 'You''re invited: ' || v_title,
        public.event_when_where(p_starts_at, p_location) || '. Let the office know if you can come.', v_link);
    elsif v_changed and not exists (
      select 1 from public.event_responses er
      where er.event_id = v_id and er.response = 'not_going'
        and (er.caregiver_id = r.caregiver_id or er.patient_id = r.patient_id)
    ) then
      perform public.notify(r.user_id, v_agency, 'event_changed', 'Event changed: ' || v_title,
        'Now ' || public.event_when_where(p_starts_at, p_location), v_link);
    end if;
  end loop;

  return v_id;
end;
$$;

-- ---------- Office: cancel an event ----------

create or replace function public.cancel_event(p_event_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  e public.events;
  r record;
begin
  select * into e from public.events where id = p_event_id for update;
  if e.id is null or not public.is_agency_admin(e.agency_id) then
    raise exception 'That event was not found.';
  end if;
  if e.status = 'cancelled' then
    raise exception 'This event is already cancelled.';
  end if;
  if e.starts_at <= now() then
    raise exception 'This event has already started.';
  end if;

  update public.events set status = 'cancelled', cancel_reason = nullif(trim(p_reason), ''), updated_at = now()
  where id = e.id;

  -- Tell everyone invited, except people who already said they can't go.
  for r in select * from public.event_people(e.id) ep where ep.user_id is not null loop
    if not exists (
      select 1 from public.event_responses er
      where er.event_id = e.id and er.response = 'not_going'
        and (er.caregiver_id = r.caregiver_id or er.patient_id = r.patient_id)
    ) then
      perform public.notify(r.user_id, e.agency_id, 'event_cancelled', 'Event cancelled: ' || e.title,
        public.fmt_when(e.starts_at) || coalesce('. ' || nullif(trim(p_reason), ''), ''),
        case when r.caregiver_id is not null then '/caregiver/events' else '/patient/events' end);
    end if;
  end loop;
end;
$$;

-- ---------- Caregiver / patient: the events I'm invited to ----------

drop function if exists public.my_events();
create function public.my_events()
returns table (
  id uuid,
  title text,
  description text,
  location text,
  starts_at timestamptz,
  ends_at timestamptz,
  capacity int,
  status text,
  cancel_reason text,
  going_count int,
  my_response text
)
language sql stable security definer set search_path = public as $$
  with me as (select public.my_caregiver_id() as cg, public.my_patient_id() as pt)
  select e.id, e.title, e.description, e.location, e.starts_at, e.ends_at, e.capacity, e.status, e.cancel_reason,
         (select count(*)::int from public.event_responses er where er.event_id = e.id and er.response = 'going'),
         (select er.response from public.event_responses er
          where er.event_id = e.id
            and ((me.cg is not null and er.caregiver_id = me.cg) or (me.pt is not null and er.patient_id = me.pt)))
  from public.events e, me
  where e.agency_id = public.my_agency_id()
    and (me.cg is not null or me.pt is not null)
    and e.ends_at > now() - interval '60 days'
    and exists (
      select 1 from public.event_people(e.id) ep
      where (me.cg is not null and ep.caregiver_id = me.cg) or (me.pt is not null and ep.patient_id = me.pt)
    )
  order by e.starts_at;
$$;

-- ---------- Caregiver / patient: Going or Can't go ----------

create or replace function public.respond_to_event(p_event_id uuid, p_response text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_cg uuid := public.my_caregiver_id();
  v_pt uuid := public.my_patient_id();
  e public.events;
  v_old text;
  v_going int;
begin
  if v_cg is null and v_pt is null then
    raise exception 'Your account is not linked to this agency yet. Please contact the office.';
  end if;
  if p_response is null or p_response not in ('going', 'not_going') then
    raise exception 'Choose Going or Can''t go.';
  end if;

  -- Locking the event makes two people taking the last place at once impossible.
  select * into e from public.events where id = p_event_id and agency_id = public.my_agency_id() for update;
  if e.id is null or not exists (
    select 1 from public.event_people(e.id) ep
    where (v_cg is not null and ep.caregiver_id = v_cg) or (v_pt is not null and ep.patient_id = v_pt)
  ) then
    raise exception 'That event was not found.';
  end if;
  if e.status = 'cancelled' then
    raise exception 'This event has been cancelled.';
  end if;
  if e.starts_at <= now() then
    raise exception 'This event has already started.';
  end if;

  select er.response into v_old from public.event_responses er
  where er.event_id = e.id and ((v_cg is not null and er.caregiver_id = v_cg) or (v_pt is not null and er.patient_id = v_pt));
  if v_old is not distinct from p_response then
    return p_response;
  end if;

  if p_response = 'going' and e.capacity is not null then
    select count(*) into v_going from public.event_responses where event_id = e.id and response = 'going';
    if v_going >= e.capacity then
      raise exception 'Sorry, this event is full.';
    end if;
  end if;

  update public.event_responses er
  set response = p_response, responded_by = auth.uid(), responded_at = now()
  where er.event_id = e.id and ((v_cg is not null and er.caregiver_id = v_cg) or (v_pt is not null and er.patient_id = v_pt));
  if not found then
    insert into public.event_responses (event_id, caregiver_id, patient_id, response)
    values (e.id, v_cg, case when v_cg is null then v_pt end, p_response);
  end if;

  select count(*) into v_going from public.event_responses where event_id = e.id and response = 'going';
  perform public.notify_admins(e.agency_id, 'event_response',
    coalesce(public.my_display_name(), 'Someone') || case when p_response = 'going' then ' is going to ' else ' can''t go to ' end || e.title,
    v_going || ' going' || coalesce(' of ' || e.capacity || ' places', ''),
    '/admin/events', true);

  return p_response;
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
    where n.nspname = 'public' and p.proname in ('save_event', 'cancel_event', 'my_events', 'respond_to_event')
  loop
    execute format('revoke execute on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;

  -- Internal helpers: only the functions above use these.
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('event_people', 'event_when_where')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;
