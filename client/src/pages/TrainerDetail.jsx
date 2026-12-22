import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { LogIn, LogOut, Pencil, Plus } from 'lucide-react';
import api from '../api/client.js';
import { useToast } from '../context/ToastContext.jsx';
import { BackLink, Badge, Button, Card, ConfirmDialog, ErrorState, LoadingState, formatDate, gymToday, statusLabel } from '../components/ui.jsx';
import {
  SessionDialog,
  SessionList,
  TrainerAvatar,
  TrainerFormModal,
  WEEKDAYS,
  errorMessage,
  fmtDay,
  fmtTime,
  formatMinutes,
} from '../components/trainers.jsx';

const END_REASONS = {
  reassigned: 'Reassigned',
  removed: 'Removed',
  trainer_archived: 'Trainer archived',
  member_archived: 'Member archived',
};

export default function TrainerDetail() {
  const { id } = useParams();
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [booking, setBooking] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [month, setMonth] = useState(gymToday().slice(0, 7));
  const [attendance, setAttendance] = useState(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const { data: body } = await api.get(`/trainers/${id}`);
      setData(body);
    } catch (err) {
      setError(errorMessage(err, 'Could not load trainer'));
    }
  }, [id]);
  const loadAttendance = useCallback(() => {
    api.get(`/trainers/${id}/attendance`, { params: { month } }).then((r) => setAttendance(r.data)).catch(() => setAttendance(null));
  }, [id, month]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(loadAttendance, [loadAttendance]);

  async function runAction(path, success) {
    if (busy) return;
    setBusy(true);
    try {
      const { data: body } = await api.post(`/trainers/${id}/${path}`);
      toast.success(typeof success === 'function' ? success(body) : success);
      setConfirm(null);
      load();
      loadAttendance();
    } catch (err) {
      toast.error(errorMessage(err, 'Action failed'));
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  }

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <LoadingState label="Loading trainer…" />;

  const { trainer, assignedMembers, assignmentHistory, sessionCounts, upcomingSessions, recentSessions, todayAttendance } = data;
  const archived = Boolean(trainer.archivedAt);
  const active = trainer.status === 'active' && !archived;

  return (
    <div>
      <BackLink to="/app/trainers">Back to trainers</BackLink>
      <Card className="mb-4 p-5">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="flex items-start gap-4">
            <TrainerAvatar trainer={trainer} size="h-16 w-16" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-2xl text-slate-900 dark:text-white">{trainer.name}</h1>
                {archived ? <Badge tone="red">Archived</Badge> : <Badge tone={active ? 'green' : 'amber'}>{active ? 'Active' : 'Inactive'}</Badge>}
                {trainer.showOnPublicPage && !archived && <Badge tone="teal">On public page</Badge>}
              </div>
              <p className="text-sm text-slate-500">{trainer.specialization || 'No specialization set'}</p>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                {trainer.phone}
                {trainer.email && <> · {trainer.email}</>}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {!archived && (
              <>
                {active && !todayAttendance && (
                  <Button variant="secondary" disabled={busy} onClick={() => runAction('check-in', `${trainer.name} checked in`)}><LogIn size={16} /> Check in</Button>
                )}
                {active && todayAttendance && !todayAttendance.checkOutAt && (
                  <Button variant="secondary" disabled={busy} onClick={() => runAction('check-out', `${trainer.name} checked out`)}><LogOut size={16} /> Check out</Button>
                )}
                {active && <Button onClick={() => setBooking(true)}><Plus size={16} /> Book session</Button>}
                <Button variant="secondary" onClick={() => setEditing(true)}><Pencil size={16} /> Edit</Button>
                <Button variant="ghost" onClick={() => setConfirm('archive')}>Archive</Button>
              </>
            )}
            {archived && <Button variant="secondary" onClick={() => setConfirm('restore')}>Restore</Button>}
          </div>
        </div>
        {todayAttendance && (
          <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
            Today: in at {fmtTime(todayAttendance.checkInAt)}
            {todayAttendance.checkOutAt ? `, out at ${fmtTime(todayAttendance.checkOutAt)}` : ' (on site)'}
          </p>
        )}
        {archived && <p className="mt-3 text-sm text-amber-700 dark:text-amber-300">Archived on {formatDate(trainer.archivedAt)}. Restore to edit, assign members or book sessions.</p>}
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="p-5">
          <h2 className="mb-3 font-semibold">Profile</h2>
          <dl className="space-y-2 text-sm">
            <Row label="Joined">{formatDate(trainer.joiningDate)}</Row>
            <Row label="Experience">{trainer.experienceYears ? `${trainer.experienceYears} year${trainer.experienceYears === 1 ? '' : 's'}` : '—'}</Row>
            <Row label="Qualifications">{trainer.qualifications || '—'}</Row>
            {trainer.bio && <Row label="Bio">{trainer.bio}</Row>}
            <Row label="Working hours">
              {trainer.availability?.length ? (
                <ul>
                  {trainer.availability.map((w) => (
                    <li key={`${w.day}-${w.start}`}>{WEEKDAYS[w.day]} {w.start}–{w.end}</li>
                  ))}
                </ul>
              ) : (
                'Not set (any time can be booked)'
              )}
            </Row>
          </dl>
          <h3 className="mb-2 mt-5 font-semibold">Sessions (all time)</h3>
          <div className="grid grid-cols-2 gap-2 text-center text-xs">
            {['scheduled', 'completed', 'missed', 'cancelled'].map((k) => (
              <div key={k} className="rounded-xl bg-slate-50 p-2 dark:bg-slate-800/60">
                <p className="text-slate-500">{statusLabel(k)}</p>
                <p className="text-base font-semibold text-slate-900 dark:text-white">{sessionCounts[k]}</p>
              </div>
            ))}
          </div>
        </Card>

        <Card className="p-5 lg:col-span-2">
          <h2 className="mb-3 font-semibold">Assigned members ({assignedMembers.length})</h2>
          {assignedMembers.length === 0 ? (
            <p className="text-sm text-slate-500">No members assigned. Assign a trainer from a member's profile.</p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {assignedMembers.map((a) => (
                <li key={a._id} className="rounded-xl border border-slate-100 px-3 py-2 text-sm dark:border-slate-800">
                  <Link to={`/app/members/${a.member?._id}`} className="font-medium hover:text-accent">{a.member?.fullName}</Link>
                  <span className="text-slate-500"> ({a.member?.memberCode})</span>
                  <p className="text-xs text-slate-500">Since {formatDate(a.startedAt)}{a.notes ? ` · ${a.notes}` : ''}</p>
                </li>
              ))}
            </ul>
          )}
          {assignmentHistory.length > 0 && (
            <>
              <h3 className="mb-2 mt-5 text-sm font-semibold">Past assignments</h3>
              <ul className="space-y-1 text-sm">
                {assignmentHistory.map((a) => (
                  <li key={a._id} className="text-slate-600 dark:text-slate-300">
                    {a.member ? `${a.member.fullName} (${a.member.memberCode})` : 'Deleted member'} · {formatDate(a.startedAt)} – {formatDate(a.endedAt)}
                    <span className="text-slate-500"> · {END_REASONS[a.endReason] || 'Ended'}{a.endedBy?.name ? ` by ${a.endedBy.name}` : ''}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>

        <Card className="p-5 lg:col-span-2">
          <h2 className="mb-1 font-semibold">Upcoming sessions</h2>
          <SessionList sessions={upcomingSessions} show={['member']} onChanged={load} empty="No upcoming sessions." />
          <h2 className="mb-1 mt-5 font-semibold">Session history</h2>
          <SessionList sessions={recentSessions} show={['member']} onChanged={load} empty="No past sessions yet." />
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-end justify-between gap-2">
            <h2 className="font-semibold">Attendance</h2>
            <input
              type="month"
              aria-label="Attendance month"
              max={gymToday().slice(0, 7)}
              value={month}
              onChange={(e) => e.target.value && setMonth(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
          {!attendance ? (
            <LoadingState rows={2} />
          ) : (
            <>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {attendance.summary.daysPresent} day{attendance.summary.daysPresent === 1 ? '' : 's'} · {attendance.summary.totalHours} h
                {attendance.summary.daysPresent ? ` · avg ${formatMinutes(attendance.summary.averageMinutesPerDay)}/day` : ''}
                {attendance.summary.daysWithoutCheckOut ? ` · ${attendance.summary.daysWithoutCheckOut} without check-out` : ''}
              </p>
              <ul className="mt-3 space-y-1.5 text-sm">
                {attendance.records.map((r) => (
                  <li key={r._id} className="flex justify-between gap-2 border-t border-slate-100 pt-1.5 dark:border-slate-800">
                    <span>{fmtDay(r.checkInAt)}</span>
                    <span className="text-slate-500">{fmtTime(r.checkInAt)} – {r.checkOutAt ? fmtTime(r.checkOutAt) : 'no check-out'}</span>
                  </li>
                ))}
                {attendance.records.length === 0 && <li className="text-slate-500">No attendance this month.</li>}
              </ul>
            </>
          )}
        </Card>
      </div>

      <TrainerFormModal
        open={editing}
        trainer={trainer}
        onClose={() => setEditing(false)}
        onSaved={() => {
          setEditing(false);
          load();
        }}
      />
      <SessionDialog
        open={booking}
        defaults={{ trainerId: trainer._id }}
        onClose={() => setBooking(false)}
        onSaved={() => {
          setBooking(false);
          load();
        }}
      />
      <ConfirmDialog
        open={confirm === 'archive'}
        title={`Archive ${trainer.name}?`}
        body={`Their ${assignedMembers.length} assigned member${assignedMembers.length === 1 ? '' : 's'} will be released and they will be removed from the public page. Session and attendance history is kept. Trainers with upcoming sessions cannot be archived.`}
        confirmLabel={busy ? 'Archiving…' : 'Archive'}
        danger
        onClose={() => setConfirm(null)}
        onConfirm={() => runAction('archive', (body) => `${trainer.name} archived${body.membersReleased ? `; ${body.membersReleased} member(s) released` : ''}`)}
      />
      <ConfirmDialog
        open={confirm === 'restore'}
        title={`Restore ${trainer.name}?`}
        body="The trainer comes back as inactive. Mark them active when they are ready to take members and sessions."
        confirmLabel={busy ? 'Restoring…' : 'Restore'}
        onClose={() => setConfirm(null)}
        onConfirm={() => runAction('restore', `${trainer.name} restored`)}
      />
    </div>
  );
}

function Row({ label, children }) {
  return (
    <div className="grid grid-cols-[7.5rem_1fr] gap-2">
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-slate-800 dark:text-slate-100">{children}</dd>
    </div>
  );
}
