-- CareNest: caregivers tick the medication chart (changes 013_medication.sql).
--   * Caregivers sign doses straight from the weekly medication chart (a calendar of tick boxes),
--     not only from the visit page while checked in.
--   * A forgotten dose can still be ticked up to 2 days later (today, yesterday or the day before).
--     After that the day is closed and stays "Not signed". The real time of signing is always saved,
--     so the chart shows when a dose was ticked late.
--   * Who can sign a day: the patient's primary caregiver, or a caregiver with a (not cancelled)
--     visit with the patient that day.
--   * A caregiver can correct their own answer while the day is still open. Other people's answers are final.
--   * The office and the patient / family see the same chart (unchanged).
--
-- Run AFTER 013_medication.sql. Safe to run more than once.
-- Dashboard -> SQL Editor -> New query -> paste -> Run.

-- The old version took a visit id and only worked while checked in.
drop function if exists public.sign_medication(uuid, uuid, time, text, text);

create or replace function public.sign_medication(
  p_medication_id uuid,
  p_dose_date date,
  p_dose_time time,
  p_outcome text,
  p_reason text default null
)
returns public.medication_records language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_caregiver_id();
  m public.medications;
  p public.patients;
  rec public.medication_records;
  v_visit uuid;
  v_now timestamp := now() at time zone 'Europe/London';
  v_today date := (now() at time zone 'Europe/London')::date;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_time time := p_dose_time;
  v_when text;
begin
  if me is null then
    raise exception 'Only caregivers can sign the medication chart.';
  end if;

  select * into m from public.medications where id = p_medication_id;
  if m.id is null then
    raise exception 'That medicine is not on the chart.';
  end if;
  select * into p from public.patients where id = m.patient_id;

  if p_dose_date is null or p_dose_date > v_today then
    raise exception 'You can''t sign a dose for a future day.';
  end if;
  if p_dose_date < v_today - 2 then
    raise exception 'Doses can only be ticked up to 2 days late. Please tell the office about this dose.';
  end if;

  -- The visit this caregiver had with the patient that day (the one they are in first).
  select v.id into v_visit
  from public.visits v
  where v.patient_id = m.patient_id and v.caregiver_id = me and v.status <> 'cancelled'
    and (v.start_time at time zone 'Europe/London')::date = p_dose_date
  order by (v.status = 'in_progress') desc, v.start_time
  limit 1;

  if v_visit is null and p.primary_caregiver_id is distinct from me then
    raise exception 'You had no visit with this patient on that day, so you can''t sign for it.';
  end if;

  if m.status = 'stopped' and m.end_date is null
     or m.start_date > p_dose_date or (m.end_date is not null and m.end_date < p_dose_date) then
    raise exception '% was not on the chart that day.', m.name;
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
    values (m.agency_id, m.patient_id, m.id, v_visit, me, m.name, m.dose, p_dose_date, null, 'given', v_reason,
            coalesce(public.my_display_name(), 'Caregiver'))
    returning * into rec;
    return rec;
  end if;

  if v_time is null or not (v_time = any (m.times)) then
    raise exception 'Choose one of the dose times on the chart.';
  end if;
  if (p_dose_date + v_time) > v_now + interval '60 minutes' then
    raise exception 'The % dose is not due yet. You can sign it from 1 hour before.', to_char(v_time, 'HH24:MI');
  end if;

  select * into rec from public.medication_records
  where medication_id = m.id and dose_date = p_dose_date and dose_time = v_time
  for update;

  if rec.id is not null then
    if rec.caregiver_id is distinct from me then
      raise exception 'This dose was already signed by % on %.', rec.recorded_by_name,
        to_char(rec.recorded_at at time zone 'Europe/London', 'DD/MM HH24:MI');
    end if;
    update public.medication_records
    set outcome = p_outcome, reason = v_reason, recorded_at = now(), visit_id = coalesce(v_visit, visit_id)
    where id = rec.id
    returning * into rec;
  else
    insert into public.medication_records (agency_id, patient_id, medication_id, visit_id, caregiver_id, medication_name, dose,
                                           dose_date, dose_time, outcome, reason, recorded_by_name)
    values (m.agency_id, m.patient_id, m.id, v_visit, me, m.name, m.dose, p_dose_date, v_time, p_outcome, v_reason,
            coalesce(public.my_display_name(), 'Caregiver'))
    returning * into rec;
  end if;

  -- The office follows up every dose that wasn't given.
  if p_outcome <> 'given' then
    v_when := to_char(v_time, 'HH24:MI') || case when p_dose_date <> v_today then ' on ' || to_char(p_dose_date, 'DD/MM') else '' end;
    perform public.notify_admins(m.agency_id, 'medication',
      'Medication not given: ' || coalesce(public.patient_name(m.patient_id), 'patient'),
      m.name || ' ' || v_when || ' · ' || case p_outcome when 'refused' then 'Refused' else 'Not given' end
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
