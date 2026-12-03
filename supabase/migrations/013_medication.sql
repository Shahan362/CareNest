-- CareNest: medication chart (MAR = medication administration record).
--   * The office keeps each patient's medicine list (copied from the GP / pharmacy):
--     name, dose, instructions, dose times, or "when needed" (PRN) with no fixed times.
--   * A caregiver signs each dose ONLY while checked in to a visit with that patient:
--     Given, Refused or Not given (a reason is required unless given).
--     The time and the carer's name are recorded automatically and can't be faked.
--   * The chart is visible to the office, the patient's caregivers and the patient / family.
--   * Records are never edited or deleted, except that the carer can correct their own answer
--     during the same visit.
--
-- Run AFTER 012_events.sql. Safe to run more than once.
-- Dashboard -> SQL Editor -> New query -> paste -> Run.

-- ---------- Medicines ----------

create table if not exists public.medications (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references public.agencies (id) on delete cascade,
  patient_id uuid not null references public.patients (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  -- e.g. "500 mg, 1 tablet"
  dose text not null check (length(trim(dose)) between 1 and 120),
  -- e.g. "With food. Swallow whole."
  instructions text,
  -- Dose times each day (UK time). Empty for "when needed" medicines.
  times time[] not null default '{}',
  as_needed boolean not null default false,
  start_date date not null default current_date,
  end_date date,
  status text not null default 'active' check (status in ('active', 'stopped')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (as_needed or cardinality(times) > 0),
  check (end_date is null or end_date >= start_date)
);

create index if not exists medications_patient_idx on public.medications (patient_id);

-- ---------- Signed doses ----------

create table if not exists public.medication_records (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references public.agencies (id) on delete cascade,
  patient_id uuid not null references public.patients (id) on delete cascade,
  medication_id uuid not null references public.medications (id) on delete cascade,
  visit_id uuid references public.visits (id) on delete set null,
  caregiver_id uuid references public.caregivers (id) on delete set null,
  -- What was on the chart when it was signed (the office may change the dose later).
  medication_name text not null,
  dose text not null,
  -- The dose this record is for (UK date / time). dose_time is empty for "when needed" doses.
  dose_date date not null,
  dose_time time,
  outcome text not null check (outcome in ('given', 'refused', 'not_given')),
  reason text,
  recorded_at timestamptz not null default now(),
  recorded_by uuid references auth.users (id) on delete set null default auth.uid(),
  recorded_by_name text not null,
  check (outcome = 'given' or length(trim(coalesce(reason, ''))) > 0)
);

-- Each scheduled dose can only be signed once.
create unique index if not exists medication_records_dose_idx
  on public.medication_records (medication_id, dose_date, dose_time) where dose_time is not null;
create index if not exists medication_records_patient_idx on public.medication_records (patient_id, dose_date desc);

-- ---------- Who can see and change what ----------

alter table public.medications enable row level security;
alter table public.medication_records enable row level security;

drop policy if exists "Office reads medications" on public.medications;
create policy "Office reads medications" on public.medications
  for select to authenticated using (public.is_agency_admin(agency_id));

drop policy if exists "Office adds medications" on public.medications;
create policy "Office adds medications" on public.medications
  for insert to authenticated
  with check (
    public.is_agency_admin(agency_id)
    and exists (select 1 from public.patients p where p.id = patient_id and p.agency_id = agency_id)
  );

drop policy if exists "Office changes medications" on public.medications;
create policy "Office changes medications" on public.medications
  for update to authenticated
  using (public.is_agency_admin(agency_id))
  with check (
    public.is_agency_admin(agency_id)
    and exists (select 1 from public.patients p where p.id = patient_id and p.agency_id = agency_id)
  );

-- A medicine that has been signed for is part of the record: stop it instead of deleting it.
drop policy if exists "Office deletes unused medications" on public.medications;
create policy "Office deletes unused medications" on public.medications
  for delete to authenticated
  using (
    public.is_agency_admin(agency_id)
    and not exists (select 1 from public.medication_records r where r.medication_id = medications.id)
  );

drop policy if exists "Caregivers read their patients' medications" on public.medications;
create policy "Caregivers read their patients' medications" on public.medications
  for select to authenticated
  using (public.my_caregiver_id() is not null and public.is_my_patient(patient_id));

drop policy if exists "Patients read own medications" on public.medications;
create policy "Patients read own medications" on public.medications
  for select to authenticated using (patient_id = public.my_patient_id());

-- Records: read only for everyone. They are only written by sign_medication().
drop policy if exists "Office reads medication records" on public.medication_records;
create policy "Office reads medication records" on public.medication_records
  for select to authenticated using (public.is_agency_admin(agency_id));

drop policy if exists "Caregivers read their patients' medication records" on public.medication_records;
create policy "Caregivers read their patients' medication records" on public.medication_records
  for select to authenticated
  using (public.my_caregiver_id() is not null and public.is_my_patient(patient_id));

drop policy if exists "Patients read own medication records" on public.medication_records;
create policy "Patients read own medication records" on public.medication_records
  for select to authenticated using (patient_id = public.my_patient_id());

create or replace function public.touch_medication()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists medications_touch on public.medications;
create trigger medications_touch before update on public.medications
  for each row execute function public.touch_medication();

-- ---------- Caregiver: sign a dose (only while checked in) ----------

create or replace function public.sign_medication(
  p_visit_id uuid,
  p_medication_id uuid,
  p_dose_time time,
  p_outcome text,
  p_reason text default null
)
returns public.medication_records language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_caregiver_id();
  v public.visits;
  m public.medications;
  rec public.medication_records;
  v_now timestamp := now() at time zone 'Europe/London';
  v_today date := (now() at time zone 'Europe/London')::date;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_time time := p_dose_time;
begin
  select * into v from public.visits where id = p_visit_id;
  if v.id is null or me is null or v.caregiver_id is distinct from me then
    raise exception 'This visit is not assigned to you.';
  end if;
  if v.status <> 'in_progress' then
    raise exception 'Check in to the visit first. Medication can only be signed while you are with the patient.';
  end if;

  select * into m from public.medications where id = p_medication_id and patient_id = v.patient_id;
  if m.id is null then
    raise exception 'That medicine is not on this patient''s chart.';
  end if;
  if m.status <> 'active' or m.start_date > v_today or (m.end_date is not null and m.end_date < v_today) then
    raise exception '% is not on the chart for today.', m.name;
  end if;
  if p_outcome is null or p_outcome not in ('given', 'refused', 'not_given') then
    raise exception 'Choose Given, Refused or Not given.';
  end if;
  if p_outcome <> 'given' and (v_reason is null or length(v_reason) < 3) then
    raise exception 'Please give a reason, e.g. asleep, refused, out of stock.';
  end if;

  if m.as_needed then
    if p_outcome <> 'given' then
      raise exception 'For "when needed" medicines, only record doses you gave.';
    end if;
    if v_reason is null or length(v_reason) < 3 then
      raise exception 'Please say why it was needed, e.g. pain in left knee.';
    end if;
    insert into public.medication_records (agency_id, patient_id, medication_id, visit_id, caregiver_id, medication_name, dose,
                                           dose_date, dose_time, outcome, reason, recorded_by_name)
    values (v.agency_id, v.patient_id, m.id, v.id, me, m.name, m.dose, v_today, null, 'given', v_reason,
            coalesce(public.my_display_name(), 'Caregiver'))
    returning * into rec;
    return rec;
  end if;

  if v_time is null or not (v_time = any (m.times)) then
    raise exception 'Choose one of the dose times on the chart.';
  end if;
  if (v_today + v_time) > v_now + interval '60 minutes' then
    raise exception 'The % dose is not due yet. You can sign it from 1 hour before.', to_char(v_time, 'HH24:MI');
  end if;

  select * into rec from public.medication_records
  where medication_id = m.id and dose_date = v_today and dose_time = v_time
  for update;

  if rec.id is not null then
    -- The carer can correct their own answer during the same visit; otherwise it's final.
    if rec.visit_id is distinct from v.id or rec.caregiver_id is distinct from me then
      raise exception 'This dose was already signed by % at %.', rec.recorded_by_name, to_char(rec.recorded_at at time zone 'Europe/London', 'HH24:MI');
    end if;
    update public.medication_records
    set outcome = p_outcome, reason = v_reason, recorded_at = now()
    where id = rec.id
    returning * into rec;
  else
    insert into public.medication_records (agency_id, patient_id, medication_id, visit_id, caregiver_id, medication_name, dose,
                                           dose_date, dose_time, outcome, reason, recorded_by_name)
    values (v.agency_id, v.patient_id, m.id, v.id, me, m.name, m.dose, v_today, v_time, p_outcome, v_reason,
            coalesce(public.my_display_name(), 'Caregiver'))
    returning * into rec;
  end if;

  -- The office follows up every dose that wasn't given.
  if p_outcome <> 'given' then
    perform public.notify_admins(v.agency_id, 'medication',
      'Medication not given: ' || coalesce(public.patient_name(v.patient_id), 'patient'),
      m.name || ' ' || to_char(v_time, 'HH24:MI') || ' · ' || case p_outcome when 'refused' then 'Refused' else 'Not given' end
        || ': ' || v_reason,
      '/admin/patients', true);
  end if;

  return rec;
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
    where n.nspname = 'public' and p.proname = 'sign_medication'
  loop
    execute format('revoke execute on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;
