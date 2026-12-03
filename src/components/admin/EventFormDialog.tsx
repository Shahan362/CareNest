import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { format, parseISO } from 'date-fns';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useCaregiverRows, usePatientRows } from '@/hooks/data/useAgencyData';
import { useSaveEvent } from '@/hooks/data/useEvents';
import type { AdminEventRow, EventAudience } from '@/lib/database.types';
import { AUDIENCES } from '@/lib/events';
import { cn } from '@/lib/utils';

interface EventFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Edit this event; empty = new event. */
  event?: AdminEventRow | null;
}

/** Office: create or edit an event and choose who is invited. */
const EventFormDialog: React.FC<EventFormDialogProps> = ({ open, onOpenChange, event }) => {
  const save = useSaveEvent();
  const { data: caregivers = [] } = useCaregiverRows();
  const { data: patients = [] } = usePatientRows();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [location, setLocation] = useState('');
  const [date, setDate] = useState('');
  const [start, setStart] = useState('10:00');
  const [end, setEnd] = useState('11:00');
  const [capacity, setCapacity] = useState('');
  const [audience, setAudience] = useState<EventAudience>('caregivers');
  const [cgIds, setCgIds] = useState<Set<string>>(new Set());
  const [ptIds, setPtIds] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const s = event ? parseISO(event.starts_at) : null;
    const e = event ? parseISO(event.ends_at) : null;
    setTitle(event?.title ?? '');
    setDescription(event?.description ?? '');
    setLocation(event?.location ?? '');
    setDate(s ? format(s, 'yyyy-MM-dd') : '');
    setStart(s ? format(s, 'HH:mm') : '10:00');
    setEnd(e ? format(e, 'HH:mm') : '11:00');
    setCapacity(event?.capacity ? String(event.capacity) : '');
    setAudience(event?.audience ?? 'caregivers');
    setCgIds(new Set((event?.event_invites ?? []).map((i) => i.caregiver_id).filter(Boolean) as string[]));
    setPtIds(new Set((event?.event_invites ?? []).map((i) => i.patient_id).filter(Boolean) as string[]));
    setSearch('');
    setError(null);
  }, [open, event]);

  const q = search.trim().toLowerCase();
  const people = useMemo(
    () =>
      [
        ...caregivers.filter((c) => c.status === 'active').map((c) => ({ kind: 'caregiver' as const, row: c })),
        ...patients.filter((p) => p.status === 'active').map((p) => ({ kind: 'patient' as const, row: p })),
      ]
        .filter(({ row }) => !q || `${row.first_name} ${row.last_name}`.toLowerCase().includes(q))
        .sort((a, b) => `${a.row.first_name} ${a.row.last_name}`.localeCompare(`${b.row.first_name} ${b.row.last_name}`)),
    [caregivers, patients, q],
  );

  const toggle = (kind: 'caregiver' | 'patient', id: string) => {
    const [set, setter] = kind === 'caregiver' ? [cgIds, setCgIds] : [ptIds, setPtIds];
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setter(next);
  };

  const chosenCount = cgIds.size + ptIds.size;

  const submit = async () => {
    setError(null);
    if (!title.trim()) return setError('Please give the event a title.');
    if (!date) return setError('Please choose a date.');
    const startsAt = new Date(`${date}T${start}`);
    const endsAt = new Date(`${date}T${end}`);
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) return setError('Please enter a start and end time.');
    if (endsAt <= startsAt) return setError('The end time must be after the start time.');
    if (startsAt <= new Date()) return setError('The event must start in the future.');
    const places = capacity.trim() ? Number(capacity) : null;
    if (places != null && (!Number.isInteger(places) || places < 1)) return setError('Places must be a whole number of at least 1, or empty for no limit.');
    if (audience === 'chosen' && chosenCount === 0) return setError('Choose at least one person to invite.');
    try {
      await save.mutateAsync({
        id: event?.id ?? null,
        title,
        description,
        location,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        audience,
        capacity: places,
        caregiverIds: [...cgIds],
        patientIds: [...ptIds],
      });
      toast.success(event ? 'Event updated' : 'Event created and invitations sent');
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{event ? 'Edit event' : 'New event'}</DialogTitle>
          <DialogDescription>
            Invited people with the app get a notification and can answer Going or Can't go.
            {event && ' If you change the time or place, everyone still coming is told.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <Label htmlFor="ev-title">Title</Label>
            <Input id="ev-title" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Safeguarding refresher training" />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-3 sm:col-span-1">
              <Label htmlFor="ev-date">Date</Label>
              <Input id="ev-date" type="date" min={format(new Date(), 'yyyy-MM-dd')} value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="ev-start">Starts</Label>
              <Input id="ev-start" type="time" step={900} value={start} onChange={(e) => setStart(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="ev-end">Ends</Label>
              <Input id="ev-end" type="time" step={900} value={end} onChange={(e) => setEnd(e.target.value)} />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <Label htmlFor="ev-location">Where</Label>
              <Input id="ev-location" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="e.g. Office training room, 1 High St" />
            </div>
            <div>
              <Label htmlFor="ev-places">Places</Label>
              <Input id="ev-places" type="number" min={1} inputMode="numeric" value={capacity} onChange={(e) => setCapacity(e.target.value)} placeholder="No limit" />
            </div>
          </div>

          <div>
            <Label htmlFor="ev-desc">Details (optional)</Label>
            <Textarea
              id="ev-desc"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What it's about, what to bring, parking, whether the time is paid..."
            />
          </div>

          <div>
            <Label>Who is invited?</Label>
            <div className="grid grid-cols-2 gap-2 mt-1">
              {AUDIENCES.map((a) => (
                <button
                  key={a.value}
                  type="button"
                  onClick={() => setAudience(a.value)}
                  className={cn(
                    'rounded-lg border p-2.5 text-left text-sm hover:bg-gray-50',
                    audience === a.value && 'border-primary bg-primary/5 ring-1 ring-primary',
                  )}
                >
                  <span className="font-medium">{a.label}</span>
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground mt-1">{AUDIENCES.find((a) => a.value === audience)?.hint}</p>
          </div>

          {audience === 'chosen' && (
            <div className="rounded-lg border">
              <div className="p-2 border-b flex items-center gap-2">
                <Search className="h-4 w-4 text-gray-400" />
                <input
                  className="flex-1 text-sm outline-none bg-transparent"
                  placeholder="Search caregivers and patients"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <span className="text-xs text-muted-foreground whitespace-nowrap">{chosenCount} chosen</span>
              </div>
              <ul className="max-h-56 overflow-y-auto divide-y">
                {people.length === 0 && <li className="p-3 text-sm text-muted-foreground">Nobody found.</li>}
                {people.map(({ kind, row }) => {
                  const checked = (kind === 'caregiver' ? cgIds : ptIds).has(row.id);
                  return (
                    <li key={`${kind}-${row.id}`}>
                      <label className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-gray-50">
                        <Checkbox checked={checked} onCheckedChange={() => toggle(kind, row.id)} />
                        <span className="flex-1 text-sm">
                          {row.first_name} {row.last_name}
                          {!row.user_id && <span className="text-xs text-muted-foreground"> · no app login</span>}
                        </span>
                        <span className="text-xs text-muted-foreground capitalize">{kind}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {error && <p className="text-sm font-medium text-destructive">{error}</p>}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          <Button onClick={submit} disabled={save.isPending}>
            {save.isPending ? 'Saving...' : event ? 'Save changes' : 'Create and invite'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default EventFormDialog;
