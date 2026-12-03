import React, { useState } from 'react';
import { toast } from 'sonner';
import { format, parseISO } from 'date-fns';
import { CalendarClock, ChevronDown, ChevronUp, MapPin, Pencil, Plus, Users, X } from 'lucide-react';
import Layout from '@/components/layout/Layout';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import EventFormDialog from '@/components/admin/EventFormDialog';
import { EmptyState, ErrorState, LoadingState } from '@/components/admin/DataState';
import { useCaregiverRows, usePatientRows } from '@/hooks/data/useAgencyData';
import { useAdminEvents, useCancelEvent } from '@/hooks/data/useEvents';
import type { AdminEventRow } from '@/lib/database.types';
import { formatDate, formatTime } from '@/lib/format';
import { AUDIENCE_LABEL, invitedPeople, placesLabel, type InvitedPerson } from '@/lib/events';
import { cn } from '@/lib/utils';

const PeopleList: React.FC<{ title: string; people: InvitedPerson[]; tone: string }> = ({ title, people, tone }) => (
  <div>
    <p className={cn('text-xs font-semibold mb-1', tone)}>{title} ({people.length})</p>
    {people.length === 0 ? (
      <p className="text-xs text-muted-foreground">Nobody</p>
    ) : (
      <ul className="text-sm space-y-0.5">
        {people.map((p) => (
          <li key={`${p.kind}-${p.id}`}>
            {p.name} <span className="text-xs text-muted-foreground">· {p.kind}{!p.hasLogin && ', no app login'}</span>
          </li>
        ))}
      </ul>
    )}
  </div>
);

const EventCard: React.FC<{
  e: AdminEventRow;
  people: InvitedPerson[];
  onEdit: () => void;
  onCancel: () => void;
}> = ({ e, people, onEdit, onCancel }) => {
  const [open, setOpen] = useState(false);
  const going = people.filter((p) => p.answer === 'going');
  const notGoing = people.filter((p) => p.answer === 'not_going');
  const waiting = people.filter((p) => !p.answer);
  const cancelled = e.status === 'cancelled';
  const upcoming = !cancelled && parseISO(e.starts_at) > new Date();
  const places = placesLabel(going.length, e.capacity);

  return (
    <li className={cn('bg-white rounded-lg border p-4', cancelled && 'opacity-75')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className={cn('font-semibold', cancelled && 'line-through')}>{e.title}</p>
          <p className="text-sm text-gray-700 flex items-center gap-1">
            <CalendarClock className="h-3.5 w-3.5" />
            {format(parseISO(e.starts_at), 'EEE')} {formatDate(e.starts_at)}, {formatTime(e.starts_at)}-{formatTime(e.ends_at)}
          </p>
          {e.location && (
            <p className="text-sm text-gray-700 flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{e.location}</p>
          )}
          <p className="text-xs text-gray-500 flex items-center gap-1 mt-0.5">
            <Users className="h-3.5 w-3.5" />
            {AUDIENCE_LABEL[e.audience]}{e.audience === 'chosen' && ` (${people.length})`}
          </p>
        </div>
        {cancelled ? (
          <span className="px-2.5 py-0.5 rounded-full text-xs font-medium border bg-red-100 text-red-800 border-red-200">Cancelled</span>
        ) : places === 'Full' ? (
          <span className="px-2.5 py-0.5 rounded-full text-xs font-medium border bg-amber-100 text-amber-900 border-amber-200">Full</span>
        ) : null}
      </div>

      {e.description && <p className="text-sm mt-2 whitespace-pre-wrap rounded-lg bg-gray-50 p-3">{e.description}</p>}
      {cancelled && e.cancel_reason && <p className="text-sm mt-2"><span className="text-gray-500">Reason:</span> {e.cancel_reason}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="text-green-700 font-medium">{going.length} going</span>
        <span className="text-red-700">{notGoing.length} can't go</span>
        <span className="text-gray-600">{waiting.length} not answered</span>
        {places && places !== 'Full' && <span className="text-gray-600">· {places}</span>}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)}>
          {open ? <ChevronUp className="h-4 w-4 mr-1" /> : <ChevronDown className="h-4 w-4 mr-1" />}
          {open ? 'Hide answers' : 'See answers'}
        </Button>
        {upcoming && (
          <>
            <Button size="sm" variant="outline" onClick={onEdit}><Pencil className="h-4 w-4 mr-1" />Edit</Button>
            <Button size="sm" variant="outline" className="text-red-700" onClick={onCancel}><X className="h-4 w-4 mr-1" />Cancel event</Button>
          </>
        )}
      </div>

      {open && (
        <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-4 rounded-lg border p-3">
          <PeopleList title="Going" people={going} tone="text-green-700" />
          <PeopleList title="Can't go" people={notGoing} tone="text-red-700" />
          <PeopleList title="Not answered" people={waiting} tone="text-gray-600" />
        </div>
      )}
    </li>
  );
};

const CancelEventDialog: React.FC<{ event: AdminEventRow | null; onClose: () => void }> = ({ event, onClose }) => {
  const cancel = useCancelEvent();
  const [reason, setReason] = useState('');

  const confirm = async () => {
    if (!event) return;
    try {
      await cancel.mutateAsync({ id: event.id, reason });
      toast.success('Event cancelled. Everyone invited has been told.');
      setReason('');
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <Dialog open={!!event} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Cancel "{event?.title}"?</DialogTitle>
          <DialogDescription>Everyone invited gets a notification (except people who already said they can't go). This can't be undone.</DialogDescription>
        </DialogHeader>
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional), e.g. The trainer is ill. We will send a new date." />
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Keep the event</Button>
          <Button variant="destructive" disabled={cancel.isPending} onClick={confirm}>{cancel.isPending ? 'Cancelling...' : 'Cancel event'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

const AdminEvents: React.FC = () => {
  const events = useAdminEvents();
  const { data: caregivers = [] } = useCaregiverRows();
  const { data: patients = [] } = usePatientRows();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AdminEventRow | null>(null);
  const [cancelling, setCancelling] = useState<AdminEventRow | null>(null);

  const now = new Date();
  const all = events.data ?? [];
  const upcoming = all
    .filter((e) => e.status === 'scheduled' && parseISO(e.ends_at) > now)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const past = all.filter((e) => !upcoming.includes(e));

  const list = (rows: AdminEventRow[], empty: React.ReactNode) =>
    rows.length === 0 ? (
      <div className="bg-white rounded-lg border">{empty}</div>
    ) : (
      <ul className="space-y-3">
        {rows.map((e) => (
          <EventCard
            key={e.id}
            e={e}
            people={invitedPeople(e, caregivers, patients)}
            onEdit={() => { setEditing(e); setFormOpen(true); }}
            onCancel={() => setCancelling(e)}
          />
        ))}
      </ul>
    );

  return (
    <Layout title="Events" role="admin">
      <Tabs defaultValue="upcoming">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <TabsList>
            <TabsTrigger value="upcoming">Upcoming{upcoming.length > 0 && ` (${upcoming.length})`}</TabsTrigger>
            <TabsTrigger value="past">Past and cancelled</TabsTrigger>
          </TabsList>
          <Button onClick={() => { setEditing(null); setFormOpen(true); }}>
            <Plus className="h-4 w-4 mr-2" />New event
          </Button>
        </div>

        {events.isLoading ? (
          <LoadingState />
        ) : events.error ? (
          <div className="bg-white rounded-lg border"><ErrorState error={events.error} onRetry={events.refetch} /></div>
        ) : (
          <>
            <TabsContent value="upcoming">
              {list(
                upcoming,
                <EmptyState
                  title="No upcoming events"
                  description="Invite caregivers and patients to training, team meetings or social events. They answer Going or Can't go in their app."
                />,
              )}
            </TabsContent>
            <TabsContent value="past">
              {list(past, <EmptyState title="No past events yet" />)}
            </TabsContent>
          </>
        )}
      </Tabs>

      <EventFormDialog open={formOpen} onOpenChange={setFormOpen} event={editing} />
      <CancelEventDialog event={cancelling} onClose={() => setCancelling(null)} />
    </Layout>
  );
};

export default AdminEvents;
