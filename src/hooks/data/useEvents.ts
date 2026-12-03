import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import type { AdminEventRow, EventAnswer, EventAudience, MyEventRow } from '@/lib/database.types';

// Agency events (012_events.sql). The office reads the tables directly (Row Level Security);
// caregivers and patients only go through my_events() and respond_to_event().

function unwrap<T>({ data, error }: { data: T | null; error: { message: string } | null }): T {
  if (error) throw new Error(error.message);
  return data as T;
}

// ---------- Office ----------

export function useAdminEvents() {
  return useQuery({
    queryKey: ['events', 'admin'],
    queryFn: async () =>
      unwrap(
        await supabase
          .from('events')
          .select('*, event_invites(caregiver_id, patient_id), event_responses(caregiver_id, patient_id, response, responded_at)')
          .order('starts_at', { ascending: false })
          .limit(300),
      ) as AdminEventRow[],
  });
}

export interface EventInput {
  id?: string | null;
  title: string;
  description: string;
  location: string;
  startsAt: string;
  endsAt: string;
  audience: EventAudience;
  capacity: number | null;
  caregiverIds: string[];
  patientIds: string[];
}

export function useSaveEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (e: EventInput) =>
      unwrap(
        await supabase.rpc('save_event', {
          p_event_id: e.id ?? null,
          p_title: e.title,
          p_description: e.description,
          p_location: e.location,
          p_starts_at: e.startsAt,
          p_ends_at: e.endsAt,
          p_audience: e.audience,
          p_capacity: e.capacity,
          p_caregiver_ids: e.audience === 'chosen' ? e.caregiverIds : [],
          p_patient_ids: e.audience === 'chosen' ? e.patientIds : [],
        }),
      ) as string,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['events'] }),
  });
}

export function useCancelEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { id: string; reason: string }) =>
      unwrap(await supabase.rpc('cancel_event', { p_event_id: a.id, p_reason: a.reason })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['events'] }),
  });
}

// ---------- Caregiver / patient ----------

export function useMyEvents() {
  return useQuery({
    queryKey: ['events', 'mine'],
    queryFn: async () => unwrap(await supabase.rpc('my_events')) as MyEventRow[],
  });
}

export function useRespondToEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { id: string; answer: EventAnswer }) =>
      unwrap(await supabase.rpc('respond_to_event', { p_event_id: a.id, p_response: a.answer })) as EventAnswer,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['events'] }),
  });
}
