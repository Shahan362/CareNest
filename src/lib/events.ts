import type {
  AdminEventRow,
  CaregiverRow,
  EventAnswer,
  EventAudience,
  PatientRow,
} from '@/lib/database.types';

// Labels and rules for agency events (012_events.sql).

export const AUDIENCES: { value: EventAudience; label: string; hint: string }[] = [
  { value: 'everyone', label: 'Everyone', hint: 'All active caregivers and patients.' },
  { value: 'caregivers', label: 'All caregivers', hint: 'e.g. team meetings and training.' },
  { value: 'patients', label: 'All patients', hint: 'e.g. a coffee morning or summer party.' },
  { value: 'chosen', label: 'Chosen people', hint: 'e.g. induction training for new starters.' },
];

export const AUDIENCE_LABEL = Object.fromEntries(AUDIENCES.map((a) => [a.value, a.label])) as Record<EventAudience, string>;

export const ANSWER_LABEL: Record<EventAnswer, string> = {
  going: 'Going',
  not_going: "Can't go",
};

export interface InvitedPerson {
  kind: 'caregiver' | 'patient';
  id: string;
  name: string;
  /** False when they have no app login: they can't see or answer the invitation. */
  hasLogin: boolean;
  answer: EventAnswer | null;
}

/**
 * Everyone invited to an event, with their answer. Same rule as event_people() in the
 * database: active caregivers / patients in the audience, or on the invite list for 'chosen'.
 */
export function invitedPeople(
  event: Pick<AdminEventRow, 'audience' | 'event_invites' | 'event_responses'>,
  caregivers: Pick<CaregiverRow, 'id' | 'first_name' | 'last_name' | 'status' | 'user_id'>[],
  patients: Pick<PatientRow, 'id' | 'first_name' | 'last_name' | 'status' | 'user_id'>[],
): InvitedPerson[] {
  const chosenCg = new Set(event.event_invites.map((i) => i.caregiver_id).filter(Boolean));
  const chosenPt = new Set(event.event_invites.map((i) => i.patient_id).filter(Boolean));
  const answerOf = (kind: 'caregiver' | 'patient', id: string) =>
    event.event_responses.find((r) => (kind === 'caregiver' ? r.caregiver_id : r.patient_id) === id)?.response ?? null;

  const cgIn = (id: string) =>
    event.audience === 'everyone' || event.audience === 'caregivers' || (event.audience === 'chosen' && chosenCg.has(id));
  const ptIn = (id: string) =>
    event.audience === 'everyone' || event.audience === 'patients' || (event.audience === 'chosen' && chosenPt.has(id));

  const people: InvitedPerson[] = [
    ...caregivers
      .filter((c) => c.status === 'active' && cgIn(c.id))
      .map((c) => ({ kind: 'caregiver' as const, id: c.id, name: `${c.first_name} ${c.last_name}`.trim(), hasLogin: !!c.user_id, answer: answerOf('caregiver', c.id) })),
    ...patients
      .filter((p) => p.status === 'active' && ptIn(p.id))
      .map((p) => ({ kind: 'patient' as const, id: p.id, name: `${p.first_name} ${p.last_name}`.trim(), hasLogin: !!p.user_id, answer: answerOf('patient', p.id) })),
  ];
  return people.sort((a, b) => a.name.localeCompare(b.name));
}

/** "3 of 12 places taken", "2 places left", "Full" or "" when there is no limit. */
export function placesLabel(going: number, capacity: number | null, forInvitee = false): string {
  if (capacity == null) return '';
  const left = Math.max(0, capacity - going);
  if (left === 0) return 'Full';
  if (forInvitee) return `${left} ${left === 1 ? 'place' : 'places'} left`;
  return `${going} of ${capacity} places taken`;
}

/** True when an invitee can still say "Going". */
export const canSayGoing = (going: number, capacity: number | null, myAnswer: EventAnswer | null) =>
  myAnswer === 'going' || capacity == null || going < capacity;
