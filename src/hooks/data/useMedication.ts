import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import type { DoseOutcome, MedicationRecordRow, MedicationRow } from '@/lib/database.types';
import { dayKey } from '@/lib/medication';

// Medication chart (013_medication.sql). The same queries serve all three roles:
// Row Level Security returns only what each person may see.

function unwrap<T>({ data, error }: { data: T | null; error: { message: string } | null }): T {
  if (error) throw new Error(error.message);
  return data as T;
}

export function useMedications(patientId: string | null | undefined) {
  return useQuery({
    queryKey: ['medications', patientId],
    enabled: !!patientId,
    queryFn: async () =>
      unwrap(
        await supabase.from('medications').select('*').eq('patient_id', patientId!).order('as_needed').order('name'),
      ) as MedicationRow[],
  });
}

/** Signed doses for a patient between two dates (inclusive, "yyyy-MM-dd"). */
export function useMedicationRecords(patientId: string | null | undefined, from: string, to: string) {
  return useQuery({
    queryKey: ['medication_records', patientId, from, to],
    enabled: !!patientId,
    queryFn: async () =>
      unwrap(
        await supabase
          .from('medication_records')
          .select('*')
          .eq('patient_id', patientId!)
          .gte('dose_date', from)
          .lte('dose_date', to)
          .order('recorded_at'),
      ) as MedicationRecordRow[],
  });
}

// ---------- Office ----------

export interface MedicationInput {
  id?: string | null;
  patientId: string;
  name: string;
  dose: string;
  instructions: string;
  times: string[];
  asNeeded: boolean;
  startDate: string;
  endDate: string | null;
}

export function useSaveMedication() {
  const qc = useQueryClient();
  const { profile } = useAuth();
  return useMutation({
    mutationFn: async (m: MedicationInput) => {
      const row = {
        patient_id: m.patientId,
        name: m.name.trim(),
        dose: m.dose.trim(),
        instructions: m.instructions.trim() || null,
        times: m.asNeeded ? [] : m.times,
        as_needed: m.asNeeded,
        start_date: m.startDate,
        end_date: m.endDate || null,
      };
      return m.id
        ? unwrap(await supabase.from('medications').update(row).eq('id', m.id).select().single())
        : unwrap(await supabase.from('medications').insert({ ...row, agency_id: profile!.agency_id }).select().single());
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['medications'] }),
  });
}

/** Takes the medicine off the chart from today; past records stay. */
export function useStopMedication() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (m: MedicationRow) => {
      const today = dayKey(new Date());
      return unwrap(
        await supabase
          .from('medications')
          .update({ status: 'stopped', end_date: m.start_date > today ? m.start_date : today })
          .eq('id', m.id),
      );
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['medications'] }),
  });
}

/** Only works while no dose has been signed (otherwise use stop). */
export function useDeleteMedication() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const rows = unwrap(await supabase.from('medications').delete().eq('id', id).select('id')) as { id: string }[];
      if (rows.length === 0) throw new Error('Doses of this medicine have been signed, so it stays on the record. Use Stop instead.');
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['medications'] }),
  });
}

// ---------- Caregiver ----------

/**
 * Signs one dose (014_medication_ticks.sql): from the chart or the visit page. Works for today and
 * up to 2 days back; the database checks the caregiver had a visit with the patient that day.
 */
export function useSignMedication() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { medicationId: string; date: string; time: string | null; outcome: DoseOutcome; reason?: string }) =>
      unwrap(
        await supabase.rpc('sign_medication', {
          p_medication_id: a.medicationId,
          p_dose_date: a.date,
          p_dose_time: a.time,
          p_outcome: a.outcome,
          p_reason: a.reason ?? null,
        }),
      ) as MedicationRecordRow,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['medication_records'] }),
  });
}
