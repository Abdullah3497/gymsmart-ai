import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Button, Card, ConfirmDialog, Modal, Select, Spinner, Textarea, formatDate } from './ui.jsx';
import { SessionDialog, SessionList, TrainerAvatar, errorMessage, useActiveTrainers } from './trainers.jsx';

const END_REASONS = {
  reassigned: 'Reassigned',
  removed: 'Removed',
  trainer_archived: 'Trainer archived',
  member_archived: 'Member archived',
};

/** Trainer, assignment history and training sessions on the member profile. */
export default function MemberTrainerCard({ member }) {
  const { can } = useAuth();
  const toast = useToast();
  const canManage = can('trainers');
  const archived = member.membershipStatus === 'archived';
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [assigning, setAssigning] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [booking, setBooking] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setError('');
    api
      .get(`/members/${member._id}/trainer`)
      .then((r) => setData(r.data))
      .catch((err) => setError(errorMessage(err, 'Could not load trainer details')));
  }, [member._id]);
  useEffect(load, [load]);

  async function remove() {
    if (busy) return;
    setBusy(true);
    try {
      await api.delete(`/members/${member._id}/trainer`);
      toast.success('Trainer removed');
      setRemoving(false);
      load();
    } catch (err) {
      toast.error(errorMessage(err, 'Could not remove the trainer'));
    } finally {
      setBusy(false);
    }
  }

  const current = data?.current;
  return (
    <Card className="p-5 lg:col-span-3">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Trainer</h3>
        {canManage && !archived && data && (
          <div className="flex flex-wrap gap-2">
            {current && (
              <Button variant="secondary" className="px-3 py-1.5" onClick={() => setBooking(true)}>
                <Plus size={15} /> Book session
              </Button>
            )}
            <Button variant="secondary" className="px-3 py-1.5" onClick={() => setAssigning(true)}>
              {current ? 'Reassign' : 'Assign trainer'}
            </Button>
            {current && (
              <Button variant="ghost" className="px-3 py-1.5" onClick={() => setRemoving(true)}>Remove</Button>
            )}
          </div>
        )}
      </div>
      {error ? (
        <p className="text-sm text-red-600">{error}</p>
      ) : !data ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          <div>
            {current ? (
              <div className="flex items-start gap-3">
                <TrainerAvatar trainer={current.trainer} />
                <div className="text-sm">
                  {canManage ? (
                    <Link to={`/app/trainers/${current.trainer?._id}`} className="font-medium hover:text-accent">{current.trainer?.name}</Link>
                  ) : (
                    <p className="font-medium">{current.trainer?.name}</p>
                  )}
                  <p className="text-slate-500">{current.trainer?.specialization || 'Trainer'} · {current.trainer?.phone}</p>
                  <p className="text-xs text-slate-500">
                    Since {formatDate(current.startedAt)}
                    {current.assignedBy?.name ? ` · assigned by ${current.assignedBy.name}` : ''}
                    {current.notes ? ` · ${current.notes}` : ''}
                  </p>
                </div>
              </div>
            ) : (
              <p className="text-sm text-slate-500">No trainer assigned.</p>
            )}
            {data.history.length > 0 && (
              <>
                <h4 className="mb-1 mt-4 text-sm font-medium">Trainer history</h4>
                <ul className="space-y-1 text-sm text-slate-600 dark:text-slate-300">
                  {data.history.map((a) => (
                    <li key={a._id}>
                      {a.trainer?.name || 'Trainer'} · {formatDate(a.startedAt)} – {formatDate(a.endedAt)}
                      <span className="text-slate-500"> · {END_REASONS[a.endReason] || 'Ended'}{a.endedBy?.name ? ` by ${a.endedBy.name}` : ''}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="mt-4 text-xs text-slate-500">
              Sessions: {data.sessionCounts.completed} completed · {data.sessionCounts.missed} missed · {data.sessionCounts.cancelled} cancelled · {data.sessionCounts.scheduled} scheduled
            </p>
          </div>
          <div>
            <h4 className="text-sm font-medium">Upcoming sessions</h4>
            <SessionList sessions={data.upcomingSessions} show={['trainer']} canManage={canManage} onChanged={load} empty="No upcoming sessions." />
            {data.recentSessions.length > 0 && (
              <>
                <h4 className="mt-3 text-sm font-medium">Past sessions</h4>
                <SessionList sessions={data.recentSessions} show={['trainer']} canManage={canManage} onChanged={load} />
              </>
            )}
          </div>
        </div>
      )}
      {canManage && (
        <>
          <AssignTrainerModal
            open={assigning}
            member={member}
            currentTrainerId={current?.trainer?._id}
            onClose={() => setAssigning(false)}
            onSaved={() => {
              setAssigning(false);
              load();
            }}
          />
          <ConfirmDialog
            open={removing}
            title="Remove trainer?"
            body={`${member.fullName} will have no trainer. The assignment stays in their history. Booked sessions are not cancelled.`}
            confirmLabel={busy ? 'Removing…' : 'Remove trainer'}
            danger
            onClose={() => setRemoving(false)}
            onConfirm={remove}
          />
          <SessionDialog
            open={booking}
            defaults={{ trainerId: current?.trainer?._id, member }}
            onClose={() => setBooking(false)}
            onSaved={() => {
              setBooking(false);
              load();
            }}
          />
        </>
      )}
    </Card>
  );
}

function AssignTrainerModal({ open, member, currentTrainerId, onClose, onSaved }) {
  const toast = useToast();
  const { trainers, loading } = useActiveTrainers(open);
  const [trainerId, setTrainerId] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setTrainerId('');
    setNotes('');
    setError('');
  }, [open]);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post(`/members/${member._id}/trainer`, { trainerId, notes });
      toast.success(`${data.trainer?.name || 'Trainer'} assigned to ${member.fullName}`);
      onSaved();
    } catch (err) {
      setError(errorMessage(err, 'Could not assign the trainer'));
    } finally {
      setBusy(false);
    }
  }

  const options = trainers.filter((t) => t._id !== currentTrainerId);
  return (
    <Modal open={open} title={currentTrainerId ? 'Reassign trainer' : 'Assign trainer'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {!loading && options.length === 0 ? (
          <p className="text-sm text-slate-500">
            No other active trainers. <Link to="/app/trainers" className="text-accent">Add or activate a trainer</Link> first.
          </p>
        ) : (
          <Select id="assign-trainer" label="Trainer" value={trainerId} onChange={(e) => setTrainerId(e.target.value)} required>
            <option value="">{loading ? 'Loading trainers…' : 'Choose a trainer'}</option>
            {options.map((t) => (
              <option key={t._id} value={t._id}>
                {t.name}{t.specialization ? ` · ${t.specialization}` : ''} ({t.assignedMembers} member{t.assignedMembers === 1 ? '' : 's'})
              </option>
            ))}
          </Select>
        )}
        <Textarea id="assign-notes" label="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={300} placeholder="Goal, preferred time…" />
        {currentTrainerId && <p className="text-xs text-slate-500">The current assignment ends and is kept in the history.</p>}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !trainerId}>{busy && <Spinner />} {currentTrainerId ? 'Reassign' : 'Assign'}</Button>
        </div>
      </form>
    </Modal>
  );
}
