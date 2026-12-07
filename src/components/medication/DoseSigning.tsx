import React, { useState } from 'react';
import { toast } from 'sonner';
import { Check, Pill, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ErrorState, LoadingState } from '@/components/admin/DataState';
import { useMedicationRecords, useMedications, useSignMedication } from '@/hooks/data/useMedication';
import type { DoseOutcome, MedicationRow, VisitRow } from '@/lib/database.types';
import { formatTime } from '@/lib/format';
import { OUTCOME_LABEL, OUTCOME_STYLE, canSignAt, dayKey, doseState, dosesForDay, isOnChart, recordFor } from '@/lib/medication';
import { cn } from '@/lib/utils';

/** One fixed-time dose: shows its status and, while checked in, Given / Refused / Not given. */
const DoseRow: React.FC<{
  myCaregiverId: string | null;
  med: MedicationRow;
  time: string;
  record: ReturnType<typeof recordFor>;
  canSign: boolean;
}> = ({ myCaregiverId, med, time, record, canSign }) => {
  const sign = useSignMedication();
  const [asking, setAsking] = useState<Exclude<DoseOutcome, 'given'> | null>(null);
  const [reason, setReason] = useState('');
  const now = new Date();
  const state = doseState(record, dayKey(now), time, now);
  // Signed by me: I can still correct it today. Signed by someone else: final.
  const mine = !record || record.caregiver_id === myCaregiverId;
  const dueYet = canSignAt(time, now);

  const submit = async (outcome: DoseOutcome, why?: string) => {
    try {
      await sign.mutateAsync({ medicationId: med.id, date: dayKey(new Date()), time, outcome, reason: why });
      toast.success(`${med.name} ${time}: ${OUTCOME_LABEL[outcome]}`);
      setAsking(null);
      setReason('');
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <li className={cn('py-3', state === 'due' && 'bg-blue-50/50 -mx-2 px-2 rounded')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium"><span className="tabular-nums">{time}</span> · {med.name}</p>
          <p className="text-sm text-gray-700">{med.dose}</p>
          {med.instructions && <p className="text-xs text-gray-600">{med.instructions}</p>}
        </div>
        {record ? (
          <span className={cn('px-2.5 py-0.5 rounded-full text-xs font-medium border', OUTCOME_STYLE[record.outcome])}>
            {OUTCOME_LABEL[record.outcome]} {formatTime(record.recorded_at)}
          </span>
        ) : state === 'missed' ? (
          <span className="px-2.5 py-0.5 rounded-full text-xs font-medium border bg-gray-100 text-gray-600 border-gray-200">Not signed</span>
        ) : state === 'due' ? (
          <span className="px-2.5 py-0.5 rounded-full text-xs font-medium border bg-blue-100 text-blue-800 border-blue-200">Due</span>
        ) : null}
      </div>
      {record && (
        <p className="text-xs text-gray-600 mt-1">
          by {record.recorded_by_name}{record.reason && `: “${record.reason}”`}
        </p>
      )}

      {canSign && mine && dueYet && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant={record?.outcome === 'given' ? 'default' : 'outline'} disabled={sign.isPending} onClick={() => submit('given')}>
              <Check className="h-4 w-4 mr-1" />Given
            </Button>
            <Button size="sm" variant={record?.outcome === 'refused' || asking === 'refused' ? 'default' : 'outline'} disabled={sign.isPending} onClick={() => setAsking('refused')}>
              Refused
            </Button>
            <Button size="sm" variant={record?.outcome === 'not_given' || asking === 'not_given' ? 'default' : 'outline'} disabled={sign.isPending} onClick={() => setAsking('not_given')}>
              <X className="h-4 w-4 mr-1" />Not given
            </Button>
          </div>
          {asking && (
            <div className="flex gap-2">
              <Input
                autoFocus
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={asking === 'refused' ? 'Why? e.g. said she felt sick' : 'Why? e.g. asleep, out of stock, in hospital'}
              />
              <Button size="sm" disabled={sign.isPending || reason.trim().length < 3} onClick={() => submit(asking, reason)}>Save</Button>
            </div>
          )}
        </div>
      )}
      {canSign && mine && !dueYet && <p className="text-xs text-muted-foreground mt-1">You can sign this from an hour before.</p>}
    </li>
  );
};

/** A "when needed" medicine: record each dose given, with the reason. */
const AsNeededRow: React.FC<{ med: MedicationRow; given: number; canSign: boolean }> = ({ med, given, canSign }) => {
  const sign = useSignMedication();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');

  const submit = async () => {
    try {
      await sign.mutateAsync({ medicationId: med.id, date: dayKey(new Date()), time: null, outcome: 'given', reason });
      toast.success(`${med.name}: dose recorded`);
      setOpen(false);
      setReason('');
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <li className="py-3">
      <p className="font-medium">When needed · {med.name}</p>
      <p className="text-sm text-gray-700">{med.dose}{given > 0 && <span className="text-green-700"> · given {given}× today</span>}</p>
      {med.instructions && <p className="text-xs text-gray-600">{med.instructions}</p>}
      {canSign && (open ? (
        <div className="flex gap-2 mt-2">
          <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why was it needed? e.g. pain in left knee" />
          <Button size="sm" disabled={sign.isPending || reason.trim().length < 3} onClick={submit}>Save</Button>
        </div>
      ) : (
        <Button size="sm" variant="outline" className="mt-2" onClick={() => setOpen(true)}>Record a dose given</Button>
      ))}
    </li>
  );
};

/** Visit page: today's medication for the patient, signed while checked in (the chart on the patient page also works, up to 2 days late). */
const DoseSigning: React.FC<{ visit: VisitRow }> = ({ visit }) => {
  const today = dayKey(new Date());
  const meds = useMedications(visit.patient_id);
  const records = useMedicationRecords(visit.patient_id, today, today);
  const canSign = visit.status === 'in_progress';

  if (meds.isLoading || records.isLoading) return <LoadingState />;
  if (meds.error || records.error) return <ErrorState error={meds.error ?? records.error} onRetry={() => { meds.refetch(); records.refetch(); }} />;

  const all = meds.data ?? [];
  const recs = records.data ?? [];
  const doses = dosesForDay(all, today);
  const asNeeded = all.filter((m) => m.as_needed && isOnChart(m, today));

  if (doses.length === 0 && asNeeded.length === 0) {
    return <p className="text-sm text-muted-foreground">No medication on this patient's chart today.</p>;
  }

  return (
    <div>
      {!canSign && visit.status === 'scheduled' && (
        <p className="text-sm text-gray-600 mb-2 flex items-center gap-1"><Pill className="h-4 w-4" />Check in to sign medication.</p>
      )}
      <ul className="divide-y">
        {doses.map((d) => (
          <DoseRow key={`${d.med.id}-${d.time}`} myCaregiverId={visit.caregiver_id} med={d.med} time={d.time} record={recordFor(recs, d.med.id, today, d.time)} canSign={canSign} />
        ))}
        {asNeeded.map((m) => (
          <AsNeededRow key={m.id} med={m} given={recs.filter((r) => r.medication_id === m.id).length} canSign={canSign} />
        ))}
      </ul>
      {canSign && <p className="text-xs text-muted-foreground mt-2">The time and your name are saved when you sign. Only sign for doses you saw the patient take.</p>}
    </div>
  );
};

export default DoseSigning;
