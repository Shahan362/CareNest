import { format } from 'date-fns';
import type { DoseOutcome, MedicationRecordRow, MedicationRow } from '@/lib/database.types';

// Rules for the medication chart (013_medication.sql). Dates are "yyyy-MM-dd" and times "HH:mm",
// both in UK time (the app is used in the UK, so the device clock is UK time).

export const OUTCOME_LABEL: Record<DoseOutcome, string> = {
  given: 'Given',
  refused: 'Refused',
  not_given: 'Not given',
};

export const OUTCOME_STYLE: Record<DoseOutcome, string> = {
  given: 'bg-green-100 text-green-800 border-green-200',
  refused: 'bg-amber-100 text-amber-900 border-amber-200',
  not_given: 'bg-red-100 text-red-800 border-red-200',
};

/** Carers can sign a dose from this many minutes before its time (same as the database). */
export const SIGN_EARLY_MINUTES = 60;

/** "08:00:00" -> "08:00" */
export const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : '');

export const dayKey = (d: Date) => format(d, 'yyyy-MM-dd');

/** True when the medicine is on the chart that day. Stopping a medicine sets its end date, so history stays. */
export const isOnChart = (m: Pick<MedicationRow, 'status' | 'start_date' | 'end_date'>, day: string) =>
  m.start_date <= day && (m.end_date == null ? m.status === 'active' : m.end_date >= day);

export interface ScheduledDose {
  med: MedicationRow;
  /** "HH:mm" */
  time: string;
}

/** The fixed-time doses for one day, in time order. "When needed" medicines are left out. */
export function dosesForDay(meds: MedicationRow[], day: string): ScheduledDose[] {
  return meds
    .filter((m) => !m.as_needed && isOnChart(m, day))
    .flatMap((m) => m.times.map((t) => ({ med: m, time: hhmm(t) })))
    .sort((a, b) => a.time.localeCompare(b.time) || a.med.name.localeCompare(b.med.name));
}

/** The record for one scheduled dose, if it was signed. */
export const recordFor = (records: MedicationRecordRow[], medId: string, day: string, time: string) =>
  records.find((r) => r.medication_id === medId && r.dose_date === day && hhmm(r.dose_time) === time);

export type DoseState = DoseOutcome | 'missed' | 'due' | 'later';

/**
 * What a chart cell shows. "missed" = the time has passed by more than an hour and nobody signed it;
 * "due" = it can be signed now; "later" = not yet due.
 */
export function doseState(record: MedicationRecordRow | undefined, day: string, time: string, now: Date): DoseState {
  if (record) return record.outcome;
  const at = new Date(`${day}T${time}:00`);
  const diffMin = (at.getTime() - now.getTime()) / 60_000;
  if (diffMin > SIGN_EARLY_MINUTES) return 'later';
  if (diffMin < -SIGN_EARLY_MINUTES) return 'missed';
  return 'due';
}

/** A carer can sign today's dose from an hour before its time (and any time after, on the same day). */
export const canSignAt = (time: string, now: Date) =>
  new Date(`${dayKey(now)}T${time}:00`).getTime() - now.getTime() <= SIGN_EARLY_MINUTES * 60_000;

/** A forgotten dose can still be ticked this many days later (same as the database, 014). */
export const LATE_DAYS = 2;

/**
 * True while a dose can still be ticked: from an hour before its time until the end of the day
 * LATE_DAYS later. `time` is null for "when needed" medicines (any time that day).
 */
export function canSignDose(day: string, time: string | null, now: Date): boolean {
  const today = dayKey(now);
  const earliest = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - LATE_DAYS));
  if (day > today || day < earliest) return false;
  return time === null || day < today || canSignAt(time, now);
}

/** True when the dose was ticked on a later day than the dose itself. */
export const signedLate = (r: Pick<MedicationRecordRow, 'dose_date' | 'recorded_at'>) =>
  dayKey(new Date(r.recorded_at)) > r.dose_date;

/** "08:00, 13:00, 18:00" or "When needed" */
export const timesLabel = (m: Pick<MedicationRow, 'as_needed' | 'times'>) =>
  m.as_needed ? 'When needed' : m.times.map(hhmm).join(', ');

/** Parses "8:00, 13:00 18:00" into sorted unique "HH:mm" values; null if any part is not a time. */
export function parseTimes(input: string): string[] | null {
  const parts = input.split(/[\s,;]+/).filter(Boolean);
  const out: string[] = [];
  for (const p of parts) {
    const m = /^(\d{1,2})[:.](\d{2})$/.exec(p);
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h > 23 || min > 59) return null;
    out.push(`${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`);
  }
  return [...new Set(out)].sort();
}
