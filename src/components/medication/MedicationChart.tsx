import React, { useMemo, useState } from 'react';
import { addDays, addWeeks, format, parseISO, startOfWeek } from 'date-fns';
import { Check, ChevronLeft, ChevronRight, Minus, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorState, LoadingState } from '@/components/admin/DataState';
import { useMedicationRecords, useMedications } from '@/hooks/data/useMedication';
import type { MedicationRecordRow, MedicationRow } from '@/lib/database.types';
import { formatDate, formatTime } from '@/lib/format';
import { OUTCOME_LABEL, OUTCOME_STYLE, canSignDose, dayKey, doseState, hhmm, isOnChart, recordFor, signedLate, timesLabel, type DoseState } from '@/lib/medication';
import SignDoseDialog, { type DoseTarget } from '@/components/medication/SignDoseDialog';
import { cn } from '@/lib/utils';

const WEEK = { weekStartsOn: 1 as const };

const CELL: Record<DoseState, { className: string; label: string }> = {
  given: { className: 'bg-green-100 text-green-800', label: 'Given' },
  refused: { className: 'bg-amber-100 text-amber-900', label: 'Refused' },
  not_given: { className: 'bg-red-100 text-red-800', label: 'Not given' },
  missed: { className: 'bg-gray-100 text-gray-500', label: 'Not signed' },
  due: { className: 'bg-blue-50 text-blue-700', label: 'Due now' },
  later: { className: '', label: '' },
};

const CellIcon: React.FC<{ state: DoseState }> = ({ state }) =>
  state === 'given' ? <Check className="h-4 w-4 mx-auto" /> :
  state === 'refused' ? <span className="text-xs font-bold">R</span> :
  state === 'not_given' ? <X className="h-4 w-4 mx-auto" /> :
  state === 'missed' ? <Minus className="h-4 w-4 mx-auto" /> :
  state === 'due' ? <span className="text-[10px] font-semibold">due</span> : null;

/** One signed dose, in words. */
export const RecordLine: React.FC<{ r: MedicationRecordRow }> = ({ r }) => (
  <li className="text-sm flex flex-wrap items-center gap-x-2 gap-y-0.5">
    <span className={cn('px-2 py-0.5 rounded-full text-xs font-medium border', OUTCOME_STYLE[r.outcome])}>{OUTCOME_LABEL[r.outcome]}</span>
    <span className="font-medium">{r.medication_name}</span>
    <span className="text-gray-600">{r.dose}</span>
    <span className="text-gray-600">
      · {r.dose_time ? `${hhmm(r.dose_time)} dose, ` : 'when needed, '}signed {signedLate(r) ? `late, on ${formatDate(r.recorded_at)} at ` : ''}{formatTime(r.recorded_at)} by {r.recorded_by_name}
    </span>
    {r.reason && <span className="w-full text-gray-700 pl-1">“{r.reason}”</span>}
  </li>
);

/** The current medicines, read only. */
export const MedicineList: React.FC<{ meds: MedicationRow[]; emptyText?: string }> = ({ meds, emptyText }) => {
  const today = dayKey(new Date());
  const current = meds.filter((m) => isOnChart(m, today) || m.start_date > today);
  if (current.length === 0) return <p className="text-sm text-muted-foreground">{emptyText ?? 'No medicines on the chart.'}</p>;
  return (
    <ul className="divide-y">
      {current.map((m) => (
        <li key={m.id} className="py-2">
          <p className="font-medium">{m.name} <span className="font-normal text-gray-600">· {m.dose}</span></p>
          <p className="text-sm text-gray-700">{timesLabel(m)}{m.start_date > today && ` · starts ${formatDate(m.start_date)}`}{m.end_date && ` · until ${formatDate(m.end_date)}`}</p>
          {m.instructions && <p className="text-sm text-gray-600">{m.instructions}</p>}
        </li>
      ))}
    </ul>
  );
};

/**
 * The medication chart (MAR) for one patient, a week at a time: one row per medicine and dose time,
 * one column per day. Used by the office, caregivers and the patient.
 * With `myCaregiverId` (caregivers only) open doses are tick boxes: today's from an hour before,
 * and forgotten ones up to 2 days late. The database decides who may sign which day.
 */
const MedicationChart: React.FC<{ patientId: string; myCaregiverId?: string | null }> = ({ patientId, myCaregiverId }) => {
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date(), WEEK));
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);
  const from = dayKey(days[0]);
  const to = dayKey(days[6]);
  const meds = useMedications(patientId);
  const records = useMedicationRecords(patientId, from, to);
  const [selected, setSelected] = useState<string | null>(null);
  const [target, setTarget] = useState<DoseTarget | null>(null);
  const now = new Date();
  const today = dayKey(now);

  if (meds.isLoading || records.isLoading) return <LoadingState />;
  if (meds.error || records.error) {
    return <ErrorState error={meds.error ?? records.error} onRetry={() => { meds.refetch(); records.refetch(); }} />;
  }

  const allMeds = meds.data ?? [];
  const recs = records.data ?? [];
  const inWeek = allMeds.filter((m) => days.some((d) => isOnChart(m, dayKey(d))));
  const rows = [
    ...inWeek.filter((m) => !m.as_needed).flatMap((m) => m.times.map((t) => ({ med: m, time: hhmm(t) }))),
    ...inWeek.filter((m) => m.as_needed).map((m) => ({ med: m, time: null as string | null })),
  ];
  const selectedRecs = selected ? recs.filter((r) => r.dose_date === selected) : [];

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <Button variant="ghost" size="sm" onClick={() => { setWeekStart(addWeeks(weekStart, -1)); setSelected(null); }} aria-label="Previous week">
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <p className="text-sm font-medium">{format(days[0], 'd MMM')} – {format(days[6], 'd MMM yyyy')}</p>
        <Button variant="ghost" size="sm" onClick={() => { setWeekStart(addWeeks(weekStart, 1)); setSelected(null); }} aria-label="Next week">
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground py-4">No medicines on the chart this week.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse min-w-[560px]">
            <thead>
              <tr>
                <th className="text-left font-medium text-gray-600 p-1.5">Medicine</th>
                {days.map((d) => {
                  const k = dayKey(d);
                  return (
                    <th key={k} className="p-1 font-medium">
                      <button
                        type="button"
                        onClick={() => setSelected(selected === k ? null : k)}
                        className={cn('w-full rounded px-1 py-0.5 hover:bg-gray-100', k === today && 'text-primary', selected === k && 'bg-gray-100')}
                      >
                        <span className="block text-xs">{format(d, 'EEE')}</span>
                        <span className="block">{format(d, 'd')}</span>
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ med, time }) => (
                <tr key={`${med.id}-${time ?? 'prn'}`} className="border-t">
                  <td className="p-1.5 align-top">
                    <p className="font-medium leading-tight">{med.name}</p>
                    <p className="text-xs text-gray-600">{med.dose} · {time ?? 'when needed'}</p>
                  </td>
                  {days.map((d) => {
                    const k = dayKey(d);
                    if (!isOnChart(med, k)) return <td key={k} className="p-1 text-center text-gray-300">·</td>;
                    if (time === null) {
                      const given = recs.filter((r) => r.medication_id === med.id && r.dose_date === k).length;
                      const canAdd = !!myCaregiverId && canSignDose(k, null, now);
                      return (
                        <td key={k} className="p-1">
                          <button
                            type="button"
                            title={canAdd ? 'Record a dose given' : undefined}
                            onClick={() => { setSelected(k); if (canAdd) setTarget({ med, day: k, time: null }); }}
                            className={cn('w-full h-8 rounded', given ? 'bg-green-100 text-green-800 text-xs font-semibold' : canAdd && 'border border-dashed border-gray-300 text-gray-400 hover:bg-gray-50')}
                          >
                            {given ? `${given}×` : canAdd ? <Plus className="h-3.5 w-3.5 mx-auto" /> : ''}
                          </button>
                        </td>
                      );
                    }
                    const rec = recordFor(recs, med.id, k, time);
                    const state = doseState(rec, k, time, now);
                    const tickable = !!myCaregiverId && canSignDose(k, time, now) && (!rec || rec.caregiver_id === myCaregiverId);
                    const late = rec && signedLate(rec);
                    return (
                      <td key={k} className="p-1">
                        <button
                          type="button"
                          title={rec
                            ? `${OUTCOME_LABEL[rec.outcome]}${late ? ' (ticked late)' : ''} at ${formatTime(rec.recorded_at)} by ${rec.recorded_by_name}${rec.reason ? `: ${rec.reason}` : ''}`
                            : tickable ? 'Tap to tick' : CELL[state].label}
                          onClick={() => { setSelected(k); if (tickable) setTarget({ med, day: k, time, record: rec }); }}
                          className={cn(
                            'relative w-full h-8 rounded',
                            !rec && tickable ? 'border-2 border-gray-400 bg-white hover:border-primary hover:bg-blue-50' : CELL[state].className,
                            rec && tickable && 'ring-1 ring-inset ring-gray-300',
                          )}
                        >
                          {!rec && tickable ? null : <CellIcon state={state} />}
                          {late && <span className="absolute top-0 right-0.5 text-[9px] font-bold text-amber-700">L</span>}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap gap-3 text-xs text-gray-600 mt-2">
        <span className="flex items-center gap-1"><Check className="h-3.5 w-3.5 text-green-700" /> Given</span>
        <span className="flex items-center gap-1"><span className="font-bold text-amber-800">R</span> Refused</span>
        <span className="flex items-center gap-1"><X className="h-3.5 w-3.5 text-red-700" /> Not given</span>
        <span className="flex items-center gap-1"><Minus className="h-3.5 w-3.5" /> Not signed</span>
        <span className="flex items-center gap-1"><span className="font-bold text-amber-700">L</span> Ticked late</span>
        {myCaregiverId && <span className="flex items-center gap-1"><span className="inline-block h-3.5 w-3.5 rounded-sm border-2 border-gray-400" /> Tap to tick (up to 2 days late)</span>}
        <span>Tap a day for details</span>
      </div>

      {selected && (
        <div className="mt-3 rounded-lg border bg-gray-50 p-3">
          <p className="text-sm font-semibold mb-2">{format(parseISO(selected), 'EEEE')} {formatDate(selected)}</p>
          {selectedRecs.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing signed this day.</p>
          ) : (
            <ul className="space-y-2">{selectedRecs.map((r) => <RecordLine key={r.id} r={r} />)}</ul>
          )}
        </div>
      )}

      <SignDoseDialog target={target} onClose={() => setTarget(null)} />
    </div>
  );
};

export default MedicationChart;
