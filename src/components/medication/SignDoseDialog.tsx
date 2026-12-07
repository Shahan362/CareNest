import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import { Check, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useSignMedication } from '@/hooks/data/useMedication';
import type { DoseOutcome, MedicationRecordRow, MedicationRow } from '@/lib/database.types';
import { OUTCOME_LABEL } from '@/lib/medication';

export interface DoseTarget {
  med: MedicationRow;
  /** "yyyy-MM-dd" */
  day: string;
  /** "HH:mm", or null for a "when needed" medicine */
  time: string | null;
  /** My earlier answer for this dose, if any (I can still change it while the day is open). */
  record?: MedicationRecordRow;
}

/** Tick one dose on the chart: Given, or Refused / Not given with a reason. */
const SignDoseDialog: React.FC<{ target: DoseTarget | null; onClose: () => void }> = ({ target, onClose }) => {
  const sign = useSignMedication();
  const [asking, setAsking] = useState<Exclude<DoseOutcome, 'given'> | null>(null);
  const [reason, setReason] = useState('');

  useEffect(() => {
    setAsking(null);
    setReason('');
  }, [target]);

  if (!target) return null;
  const { med, day, time, record } = target;
  const daysLate = differenceInCalendarDays(new Date(), parseISO(day));
  const prn = time === null;

  const submit = async (outcome: DoseOutcome, why?: string) => {
    try {
      await sign.mutateAsync({ medicationId: med.id, date: day, time, outcome, reason: why });
      toast.success(prn ? `${med.name}: dose recorded` : `${med.name} ${time}: ${OUTCOME_LABEL[outcome]}`);
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{med.name}</DialogTitle>
          <DialogDescription>
            {med.dose} · {format(parseISO(day), 'EEEE d MMMM')} · {prn ? 'when needed' : `${time} dose`}
          </DialogDescription>
        </DialogHeader>

        {med.instructions && <p className="text-sm text-gray-700">{med.instructions}</p>}
        {daysLate > 0 && (
          <p className="text-sm rounded-md border border-amber-200 bg-amber-50 text-amber-900 p-2">
            You are ticking this {daysLate === 1 ? 'a day' : `${daysLate} days`} late. The real time you sign is saved on the chart.
          </p>
        )}
        {record && <p className="text-sm text-gray-600">You signed this as <strong>{OUTCOME_LABEL[record.outcome]}</strong>. You can change it until the day closes.</p>}

        {prn ? (
          <div className="space-y-2">
            <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why was it needed? e.g. pain in left knee" />
            <DialogFooter>
              <Button disabled={sign.isPending || reason.trim().length < 3} onClick={() => submit('given', reason)}>
                <Check className="h-4 w-4 mr-1" />Record dose given
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="space-y-3">
            <Button className="w-full h-12 text-base" disabled={sign.isPending} onClick={() => submit('given')}>
              <Check className="h-5 w-5 mr-2" />Given
            </Button>
            <div className="grid grid-cols-2 gap-2">
              <Button variant={asking === 'refused' ? 'default' : 'outline'} disabled={sign.isPending} onClick={() => setAsking('refused')}>Refused</Button>
              <Button variant={asking === 'not_given' ? 'default' : 'outline'} disabled={sign.isPending} onClick={() => setAsking('not_given')}>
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
                <Button disabled={sign.isPending || reason.trim().length < 3} onClick={() => submit(asking, reason)}>Save</Button>
              </div>
            )}
          </div>
        )}
        <p className="text-xs text-muted-foreground">Your name and the time are saved. Only sign for doses you saw the patient take.</p>
      </DialogContent>
    </Dialog>
  );
};

export default SignDoseDialog;
