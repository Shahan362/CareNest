import React, { useState } from 'react';
import { toast } from 'sonner';
import { Pencil, Pill, Plus, Square, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import MedicationChart from '@/components/medication/MedicationChart';
import { useDeleteMedication, useMedications, useSaveMedication, useStopMedication } from '@/hooks/data/useMedication';
import type { MedicationRow } from '@/lib/database.types';
import { formatDate } from '@/lib/format';
import { dayKey, hhmm, isOnChart, parseTimes, timesLabel } from '@/lib/medication';
import { cn } from '@/lib/utils';

// ---------- Add / edit one medicine ----------

const MedicineForm: React.FC<{ patientId: string; med: MedicationRow | null; onDone: () => void }> = ({ patientId, med, onDone }) => {
  const save = useSaveMedication();
  const [name, setName] = useState(med?.name ?? '');
  const [dose, setDose] = useState(med?.dose ?? '');
  const [instructions, setInstructions] = useState(med?.instructions ?? '');
  const [asNeeded, setAsNeeded] = useState(med?.as_needed ?? false);
  const [times, setTimes] = useState(med ? med.times.map(hhmm).join(', ') : '08:00');
  const [startDate, setStartDate] = useState(med?.start_date ?? dayKey(new Date()));
  const [endDate, setEndDate] = useState(med?.end_date ?? '');
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    if (!name.trim()) return setError('Enter the medicine name.');
    if (!dose.trim()) return setError('Enter the dose, e.g. 500 mg, 1 tablet.');
    const parsed = parseTimes(times);
    if (!asNeeded && (!parsed || parsed.length === 0)) return setError('Enter the dose times like 08:00, 13:00, 18:00.');
    if (!startDate) return setError('Choose a start date.');
    if (endDate && endDate < startDate) return setError('The end date must be on or after the start date.');
    try {
      await save.mutateAsync({ id: med?.id, patientId, name, dose, instructions, times: parsed ?? [], asNeeded, startDate, endDate: endDate || null });
      toast.success(med ? 'Medicine updated' : 'Medicine added to the chart');
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="rounded-lg border p-3 space-y-3 bg-gray-50">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <Label htmlFor="med-name">Medicine</Label>
          <Input id="med-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Metformin" />
        </div>
        <div>
          <Label htmlFor="med-dose">Dose</Label>
          <Input id="med-dose" value={dose} onChange={(e) => setDose(e.target.value)} placeholder="e.g. 500 mg, 1 tablet" />
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={asNeeded} onCheckedChange={(c) => setAsNeeded(c === true)} />
        When needed only (no fixed times), e.g. paracetamol for pain
      </label>
      {!asNeeded && (
        <div>
          <Label htmlFor="med-times">Times each day</Label>
          <Input id="med-times" value={times} onChange={(e) => setTimes(e.target.value)} placeholder="08:00, 13:00, 18:00" />
        </div>
      )}
      <div>
        <Label htmlFor="med-instr">Instructions (optional)</Label>
        <Textarea id="med-instr" rows={2} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder={asNeeded ? 'e.g. Max 4 doses in 24 hours, at least 4 hours apart.' : 'e.g. With food. Swallow whole.'} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="med-start">Start date</Label>
          <Input id="med-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="med-end">End date (optional)</Label>
          <Input id="med-end" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </div>
      </div>
      {error && <p className="text-sm font-medium text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button size="sm" onClick={submit} disabled={save.isPending}>{save.isPending ? 'Saving...' : med ? 'Save changes' : 'Add medicine'}</Button>
        <Button size="sm" variant="outline" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
};

// ---------- Dialog ----------

/** Office: the patient's medicines (copied from the GP / pharmacy) and the signed chart. */
const MedicationDialog: React.FC<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  patient: { id: string; name: string } | null;
}> = ({ open, onOpenChange, patient }) => {
  const meds = useMedications(open ? patient?.id : null);
  const stop = useStopMedication();
  const del = useDeleteMedication();
  const [editing, setEditing] = useState<MedicationRow | 'new' | null>(null);
  const today = dayKey(new Date());

  if (!patient) return null;
  const all = meds.data ?? [];
  const current = all.filter((m) => isOnChart(m, today) || m.start_date > today);
  const past = all.filter((m) => !current.includes(m));

  const doStop = async (m: MedicationRow) => {
    if (!window.confirm(`Stop ${m.name} from today? Past records stay on the chart.`)) return;
    try {
      await stop.mutateAsync(m);
      toast.success(`${m.name} stopped`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const doDelete = async (m: MedicationRow) => {
    if (!window.confirm(`Delete ${m.name}? Use this only for a mistake.`)) return;
    try {
      await del.mutateAsync(m.id);
      toast.success(`${m.name} deleted`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const medRow = (m: MedicationRow, isCurrent: boolean) => (
    <li key={m.id} className={cn('py-2 flex flex-wrap items-start justify-between gap-2', !isCurrent && 'opacity-70')}>
      <div className="min-w-0">
        <p className="font-medium">{m.name} <span className="font-normal text-gray-600">· {m.dose}</span></p>
        <p className="text-sm text-gray-700">
          {timesLabel(m)} · from {formatDate(m.start_date)}{m.end_date && ` to ${formatDate(m.end_date)}`}
          {m.status === 'stopped' && ' · stopped'}
        </p>
        {m.instructions && <p className="text-xs text-gray-600">{m.instructions}</p>}
      </div>
      {isCurrent && (
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => setEditing(m)} aria-label={`Edit ${m.name}`}><Pencil className="h-4 w-4" /></Button>
          <Button size="sm" variant="ghost" onClick={() => doStop(m)} aria-label={`Stop ${m.name}`}><Square className="h-4 w-4" /></Button>
          <Button size="sm" variant="ghost" className="text-red-700" onClick={() => doDelete(m)} aria-label={`Delete ${m.name}`}><Trash2 className="h-4 w-4" /></Button>
        </div>
      )}
    </li>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) setEditing(null); onOpenChange(o); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Pill className="h-5 w-5" />Medication · {patient.name}</DialogTitle>
          <DialogDescription>
            Copy the list from the GP or pharmacy. Caregivers tick each dose on the chart (up to 2 days late); the patient and their family can see the chart.
          </DialogDescription>
        </DialogHeader>

        <section>
          <div className="flex items-center justify-between mb-1">
            <h3 className="font-semibold">Medicines</h3>
            {editing === null && (
              <Button size="sm" onClick={() => setEditing('new')}><Plus className="h-4 w-4 mr-1" />Add medicine</Button>
            )}
          </div>
          {editing !== null && (
            <MedicineForm key={editing === 'new' ? 'new' : editing.id} patientId={patient.id} med={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
          )}
          {meds.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading...</p>
          ) : meds.error ? (
            <p className="text-sm text-destructive">{(meds.error as Error).message}</p>
          ) : current.length === 0 ? (
            <p className="text-sm text-muted-foreground py-2">No medicines on the chart.</p>
          ) : (
            <ul className="divide-y">{current.map((m) => medRow(m, true))}</ul>
          )}
          {past.length > 0 && (
            <details className="mt-2">
              <summary className="text-sm text-gray-600 cursor-pointer">Stopped and finished ({past.length})</summary>
              <ul className="divide-y">{past.map((m) => medRow(m, false))}</ul>
            </details>
          )}
        </section>

        <section className="mt-4">
          <h3 className="font-semibold mb-1">Medication chart</h3>
          <MedicationChart patientId={patient.id} />
        </section>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default MedicationDialog;
