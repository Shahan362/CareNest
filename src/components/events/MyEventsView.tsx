import React from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { format, parseISO } from 'date-fns';
import { CalendarClock, CalendarHeart, Check, MapPin, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState, ErrorState, LoadingState } from '@/components/admin/DataState';
import { useMyEvents, useRespondToEvent } from '@/hooks/data/useEvents';
import type { EventAnswer, MyEventRow } from '@/lib/database.types';
import { formatDate, formatTime } from '@/lib/format';
import { ANSWER_LABEL, canSayGoing, placesLabel } from '@/lib/events';
import { cn } from '@/lib/utils';

const EventCard: React.FC<{ e: MyEventRow }> = ({ e }) => {
  const respond = useRespondToEvent();
  const now = new Date();
  const cancelled = e.status === 'cancelled';
  const open = !cancelled && parseISO(e.starts_at) > now;
  const places = placesLabel(e.going_count, e.capacity, true);
  const goingAllowed = canSayGoing(e.going_count, e.capacity, e.my_response);

  const answer = async (a: EventAnswer) => {
    try {
      await respond.mutateAsync({ id: e.id, answer: a });
      toast.success(a === 'going' ? "You're going. The office has been told." : "Thanks for letting the office know.");
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  return (
    <li className={cn('bg-white rounded-lg border p-4', open && !e.my_response && 'border-blue-200', cancelled && 'opacity-75')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className={cn('font-semibold', cancelled && 'line-through')}>{e.title}</p>
          <p className="text-sm text-gray-700 flex items-center gap-1">
            <CalendarClock className="h-3.5 w-3.5" />
            {format(parseISO(e.starts_at), 'EEEE')} {formatDate(e.starts_at)}, {formatTime(e.starts_at)}-{formatTime(e.ends_at)}
          </p>
          {e.location && <p className="text-sm text-gray-700 flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{e.location}</p>}
        </div>
        {cancelled ? (
          <span className="px-2.5 py-0.5 rounded-full text-xs font-medium border bg-red-100 text-red-800 border-red-200">Cancelled</span>
        ) : e.my_response ? (
          <span
            className={cn(
              'px-2.5 py-0.5 rounded-full text-xs font-medium border',
              e.my_response === 'going' ? 'bg-green-100 text-green-800 border-green-200' : 'bg-gray-100 text-gray-600 border-gray-200',
            )}
          >
            {ANSWER_LABEL[e.my_response]}
          </span>
        ) : open ? (
          <span className="px-2.5 py-0.5 rounded-full text-xs font-medium border bg-blue-100 text-blue-800 border-blue-200">Please answer</span>
        ) : null}
      </div>

      {e.description && <p className="text-sm mt-2 whitespace-pre-wrap">{e.description}</p>}
      {cancelled && (
        <p className="text-sm mt-2 text-red-800">The office cancelled this event{e.cancel_reason ? `: ${e.cancel_reason}` : '.'}</p>
      )}

      {open && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={e.my_response === 'going' ? 'default' : 'outline'}
            disabled={respond.isPending || !goingAllowed}
            onClick={() => answer('going')}
          >
            <Check className="h-4 w-4 mr-1" />Going
          </Button>
          <Button
            size="sm"
            variant={e.my_response === 'not_going' ? 'default' : 'outline'}
            disabled={respond.isPending}
            onClick={() => answer('not_going')}
          >
            <X className="h-4 w-4 mr-1" />Can't go
          </Button>
          {places && <span className={cn('text-xs', places === 'Full' ? 'text-amber-800 font-medium' : 'text-muted-foreground')}>{places}</span>}
        </div>
      )}
      {open && e.my_response && <p className="text-xs text-muted-foreground mt-2">You can change your answer until the event starts.</p>}
    </li>
  );
};

/** Events the office invited me to (caregiver and patient Events pages). */
const MyEventsView: React.FC = () => {
  const { data = [], isLoading, error, refetch } = useMyEvents();
  const now = new Date();
  const upcoming = data.filter((e) => e.status === 'scheduled' && parseISO(e.ends_at) > now);
  const toAnswer = upcoming.filter((e) => !e.my_response && parseISO(e.starts_at) > now);
  const answered = upcoming.filter((e) => !toAnswer.includes(e));
  const past = data.filter((e) => !upcoming.includes(e)).reverse();

  if (isLoading) return <LoadingState />;
  if (error) return <div className="bg-white rounded-lg border"><ErrorState error={error} onRetry={refetch} /></div>;
  if (data.length === 0) {
    return (
      <div className="bg-white rounded-lg border">
        <EmptyState title="No events yet" description="When the office invites you to training, a meeting or a social event, it appears here." />
      </div>
    );
  }

  const section = (title: string, rows: MyEventRow[]) =>
    rows.length > 0 && (
      <section>
        <h2 className="font-semibold mb-2">{title}</h2>
        <ul className="space-y-3">{rows.map((e) => <EventCard key={e.id} e={e} />)}</ul>
      </section>
    );

  return (
    <div className="space-y-6">
      {section('Waiting for your answer', toAnswer)}
      {section('Coming up', answered)}
      {section('Past and cancelled', past)}
    </div>
  );
};

export default MyEventsView;

/** Home-page notice: "You have 2 event invitations to answer". Hidden when there are none. */
export const EventInvitesNotice: React.FC<{ href: string }> = ({ href }) => {
  const { data = [] } = useMyEvents();
  const now = new Date();
  const count = data.filter((e) => e.status === 'scheduled' && !e.my_response && parseISO(e.starts_at) > now).length;
  if (count === 0) return null;
  return (
    <div className="mb-6 rounded-lg border border-blue-200 bg-blue-50 p-4 flex flex-col sm:flex-row sm:items-center gap-3">
      <CalendarHeart className="h-7 w-7 text-blue-700 flex-shrink-0" />
      <p className="flex-1 text-sm">
        You have <span className="font-semibold">{count} event {count === 1 ? 'invitation' : 'invitations'}</span> to answer.
      </p>
      <Button size="sm" asChild><Link to={href}>See events</Link></Button>
    </div>
  );
};
