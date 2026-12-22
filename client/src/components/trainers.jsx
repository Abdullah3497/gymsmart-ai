import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Search, Trash2, UserRound } from 'lucide-react';
import api from '../api/client.js';
import { useToast } from '../context/ToastContext.jsx';
import { Badge, Button, Input, Modal, ReasonDialog, Select, Spinner, Textarea, gymToday } from './ui.jsx';

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const DURATIONS = [15, 30, 45, 60, 75, 90, 120, 150, 180, 240];
const KARACHI = 'Asia/Karachi';

/** "10:30 am" in Pakistan time. */
export function fmtTime(value) {
  if (!value) return '—';
  return new Date(value).toLocaleTimeString('en-PK', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: KARACHI });
}

/** "Tue, 22 Dec" in Pakistan time. */
export function fmtDay(value) {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('en-PK', { weekday: 'short', day: 'numeric', month: 'short', timeZone: KARACHI });
}

/** YYYY-MM-DD of an instant in Pakistan time. */
export function dayKeyOf(value) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: KARACHI }).format(new Date(value));
}

/** HH:MM (24h) of an instant in Pakistan time. */
export function timeKeyOf(value) {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: KARACHI }).format(new Date(value));
}

/** Adds whole days to a YYYY-MM-DD key (calendar arithmetic, no time zone involved). */
export function addDaysKey(key, days) {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

/** Weekday (0 = Sunday) of a YYYY-MM-DD key. */
export function weekdayOfKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function formatMinutes(total) {
  const minutes = Math.round(total || 0);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

const SESSION_TONES = { scheduled: 'teal', completed: 'green', missed: 'red', cancelled: 'slate' };
export function SessionStatus({ status }) {
  return <Badge tone={SESSION_TONES[status] || 'slate'}>{status.charAt(0).toUpperCase() + status.slice(1)}</Badge>;
}

export function TrainerAvatar({ trainer, size = 'h-10 w-10' }) {
  const [broken, setBroken] = useState(false);
  if (trainer?.photoUrl && !broken) {
    return <img src={trainer.photoUrl} alt="" onError={() => setBroken(true)} className={`${size} shrink-0 rounded-full object-cover`} />;
  }
  return (
    <span className={`${size} inline-flex shrink-0 items-center justify-center rounded-full bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-200`}>
      <UserRound size={18} aria-hidden="true" />
    </span>
  );
}

export function availabilityText(availability = []) {
  if (!availability.length) return 'Any time (no working hours set)';
  return availability.map((w) => `${SHORT_DAYS[w.day]} ${w.start}–${w.end}`).join(', ');
}

export function errorMessage(err, fallback) {
  return err?.response?.data?.message || fallback;
}

// ------------------------------------------------------------ Trainer form

function emptyTrainer() {
  return {
    name: '',
    phone: '',
    email: '',
    photoUrl: '',
    specialization: '',
    qualifications: '',
    experienceYears: '',
    joiningDate: gymToday(),
    status: 'active',
    showOnPublicPage: false,
    bio: '',
    availability: [],
  };
}

export function TrainerFormModal({ open, trainer, onClose, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState(emptyTrainer);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setForm(
      trainer
        ? {
            ...emptyTrainer(),
            ...trainer,
            experienceYears: trainer.experienceYears ?? '',
            joiningDate: trainer.joiningDate ? dayKeyOf(trainer.joiningDate) : gymToday(),
            availability: (trainer.availability || []).map(({ day, start, end }) => ({ day, start, end })),
          }
        : emptyTrainer()
    );
  }, [open, trainer]);

  const set = (key) => (event) => setForm((cur) => ({ ...cur, [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value }));
  const setWindow = (index, key, value) =>
    setForm((cur) => ({ ...cur, availability: cur.availability.map((w, i) => (i === index ? { ...w, [key]: key === 'day' ? Number(value) : value } : w)) }));

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const body = {
      name: form.name,
      phone: form.phone,
      email: form.email,
      photoUrl: form.photoUrl,
      specialization: form.specialization,
      qualifications: form.qualifications,
      experienceYears: form.experienceYears === '' ? 0 : Number(form.experienceYears),
      joiningDate: form.joiningDate,
      status: form.status,
      showOnPublicPage: form.showOnPublicPage,
      bio: form.bio,
      availability: form.availability,
    };
    try {
      const { data } = trainer ? await api.patch(`/trainers/${trainer._id}`, body) : await api.post('/trainers', body);
      toast.success(trainer ? 'Trainer updated' : 'Trainer added');
      onSaved(data);
    } catch (err) {
      setError(errorMessage(err, 'Could not save trainer'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title={trainer ? `Edit ${trainer.name}` : 'Add trainer'} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Input id="trainer-name" label="Full name" value={form.name} onChange={set('name')} required minLength={2} maxLength={80} />
          <Input id="trainer-phone" label="Phone" value={form.phone} onChange={set('phone')} required placeholder="03XXXXXXXXX" maxLength={20} />
          <Input id="trainer-email" label="Email (optional)" type="email" value={form.email} onChange={set('email')} maxLength={120} />
          <Input id="trainer-photo" label="Photo URL (optional)" type="url" value={form.photoUrl} onChange={set('photoUrl')} placeholder="https://…" maxLength={500} />
          <Input id="trainer-specialization" label="Specialization" value={form.specialization} onChange={set('specialization')} placeholder="Strength, yoga, boxing…" maxLength={120} />
          <Input id="trainer-experience" label="Experience (years)" type="number" min={0} max={60} step={1} value={form.experienceYears} onChange={set('experienceYears')} />
          <Input id="trainer-joining" label="Joining date" type="date" value={form.joiningDate} onChange={set('joiningDate')} required />
          <Select id="trainer-status" label="Status" value={form.status} onChange={set('status')}>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </Select>
        </div>
        <Textarea id="trainer-qualifications" label="Qualifications" value={form.qualifications} onChange={set('qualifications')} rows={2} maxLength={500} />
        <Textarea id="trainer-bio" label="Short bio (shown on your public page if approved)" value={form.bio} onChange={set('bio')} rows={2} maxLength={600} />
        <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" className="mt-0.5" checked={form.showOnPublicPage} onChange={set('showOnPublicPage')} />
          <span>
            Show on the gym's public page
            <span className="block text-xs text-slate-500">Only name, photo, specialization, qualifications, experience and bio are shown. Phone and email stay private.</span>
          </span>
        </label>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-slate-700 dark:text-slate-200">Working hours</legend>
          <p className="text-xs text-slate-500">Sessions can only be booked inside these hours. Leave empty to allow any time.</p>
          {form.availability.map((w, index) => (
            <div key={index} className="flex flex-wrap items-end gap-2">
              <select
                aria-label="Day"
                value={w.day}
                onChange={(e) => setWindow(index, 'day', e.target.value)}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                {WEEKDAYS.map((name, day) => (
                  <option key={name} value={day}>{name}</option>
                ))}
              </select>
              <input aria-label="Start" type="time" value={w.start} required onChange={(e) => setWindow(index, 'start', e.target.value)} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100" />
              <span className="pb-2 text-sm text-slate-500">to</span>
              <input aria-label="End" type="time" value={w.end} required onChange={(e) => setWindow(index, 'end', e.target.value)} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100" />
              <Button type="button" variant="ghost" aria-label="Remove working hours" onClick={() => setForm((cur) => ({ ...cur, availability: cur.availability.filter((_, i) => i !== index) }))}>
                <Trash2 size={16} />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="secondary"
            disabled={form.availability.length >= 21}
            onClick={() => setForm((cur) => ({ ...cur, availability: [...cur.availability, { day: 1, start: '09:00', end: '17:00' }] }))}
          >
            <Plus size={16} /> Add working hours
          </Button>
        </fieldset>

        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy && <Spinner />} {trainer ? 'Save changes' : 'Add trainer'}</Button>
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------ Pickers

/** Search-as-you-type member picker. Uses the trainer-scoped endpoint (name, code and status only). */
export function MemberPicker({ value, onChange, id = 'member-picker' }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (value) return undefined;
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      api
        .get('/trainers/member-options', { params: { q } })
        .then((r) => !cancelled && setResults(r.data))
        .catch(() => !cancelled && setResults([]))
        .finally(() => !cancelled && setLoading(false));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [q, value]);

  if (value) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2.5 text-sm dark:border-slate-700">
        <span>
          {value.fullName} <span className="text-slate-500">({value.memberCode})</span>
        </span>
        <Button type="button" variant="ghost" className="px-2 py-1" onClick={() => onChange(null)}>Change</Button>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <div className="relative">
        <Search size={16} className="pointer-events-none absolute left-3 top-3 text-slate-400" aria-hidden="true" />
        <input
          id={id}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search member by name or code"
          className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm outline-none ring-accent/30 focus:ring-2 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
        />
      </div>
      <ul className="max-h-44 overflow-y-auto rounded-xl border border-slate-100 dark:border-slate-800">
        {loading && <li className="px-3 py-2 text-sm text-slate-500">Searching…</li>}
        {!loading && results.length === 0 && <li className="px-3 py-2 text-sm text-slate-500">No members found</li>}
        {!loading &&
          results.map((m) => (
            <li key={m._id}>
              <button type="button" onClick={() => onChange(m)} className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-800">
                <span>{m.fullName} <span className="text-slate-500">({m.memberCode})</span></span>
                <span className="text-xs text-slate-500">{m.membershipStatus}</span>
              </button>
            </li>
          ))}
      </ul>
    </div>
  );
}

/** Active, non-archived trainers for selects. */
export function useActiveTrainers(enabled = true) {
  const [trainers, setTrainers] = useState([]);
  const [loading, setLoading] = useState(enabled);
  useEffect(() => {
    if (!enabled) return;
    setLoading(true);
    api
      .get('/trainers', { params: { status: 'active' } })
      .then((r) => setTrainers(r.data.trainers))
      .catch(() => setTrainers([]))
      .finally(() => setLoading(false));
  }, [enabled]);
  return { trainers, loading };
}

// ------------------------------------------------------------ Booking

export function SessionDialog({ open, onClose, onSaved, session = null, defaults = {} }) {
  const toast = useToast();
  const rescheduling = Boolean(session);
  const { trainers } = useActiveTrainers(open && !rescheduling);
  const [trainerId, setTrainerId] = useState('');
  const [member, setMember] = useState(null);
  const [date, setDate] = useState(gymToday());
  const [time, setTime] = useState('');
  const [duration, setDuration] = useState(60);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setBusy(false);
    if (session) {
      setDate(dayKeyOf(session.startAt));
      setTime(timeKeyOf(session.startAt));
      setDuration(session.durationMinutes);
    } else {
      setTrainerId(defaults.trainerId || '');
      setMember(defaults.member || null);
      setDate(defaults.date && defaults.date >= gymToday() ? defaults.date : gymToday());
      setTime('');
      setDuration(60);
      setNotes('');
    }
  }, [open, session, defaults.trainerId, defaults.member, defaults.date]);

  const trainer = rescheduling ? session.trainer : trainers.find((t) => t._id === trainerId);
  const dayWindows = (trainer?.availability || []).filter((w) => w.day === weekdayOfKey(date));

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { data } = rescheduling
        ? await api.post(`/training-sessions/${session._id}/reschedule`, { date, time, durationMinutes: Number(duration) })
        : await api.post('/training-sessions', { trainerId, memberId: member?._id, date, time, durationMinutes: Number(duration), notes });
      toast.success(rescheduling ? 'Session rescheduled' : 'Session booked');
      onSaved(data);
    } catch (err) {
      setError(errorMessage(err, 'Could not save the session'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title={rescheduling ? 'Reschedule session' : 'Book training session'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {rescheduling ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {session.member?.fullName} with {session.trainer?.name}, now {fmtDay(session.startAt)} at {fmtTime(session.startAt)}.
          </p>
        ) : (
          <>
            {defaults.member ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">Member: <strong>{defaults.member.fullName}</strong> ({defaults.member.memberCode})</p>
            ) : (
              <div className="space-y-1.5">
                <span className="text-sm font-medium text-slate-700 dark:text-slate-200">Member</span>
                <MemberPicker value={member} onChange={setMember} />
              </div>
            )}
            <Select id="session-trainer" label="Trainer" value={trainerId} onChange={(e) => setTrainerId(e.target.value)} required>
              <option value="">Choose a trainer</option>
              {trainers.map((t) => (
                <option key={t._id} value={t._id}>{t.name}{t.specialization ? ` · ${t.specialization}` : ''}</option>
              ))}
            </Select>
          </>
        )}
        <div className="grid gap-3 sm:grid-cols-3">
          <Input id="session-date" label="Date" type="date" min={gymToday()} value={date} onChange={(e) => setDate(e.target.value)} required />
          <Input id="session-time" label="Start time" type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} required />
          <Select id="session-duration" label="Duration" value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
            {DURATIONS.map((d) => (
              <option key={d} value={d}>{formatMinutes(d)}</option>
            ))}
          </Select>
        </div>
        {trainer && (
          <p className="text-xs text-slate-500">
            {trainer.availability?.length
              ? dayWindows.length
                ? `${trainer.name} works ${WEEKDAYS[weekdayOfKey(date)]} ${dayWindows.map((w) => `${w.start}–${w.end}`).join(', ')}.`
                : `${trainer.name} does not work on ${WEEKDAYS[weekdayOfKey(date)]}s.`
              : `${trainer.name} has no working hours set, so any time can be booked.`}{' '}
            Times are Pakistan time.
          </p>
        )}
        {!rescheduling && <Textarea id="session-notes" label="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={1000} />}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || (!rescheduling && (!member || !trainerId))}>
            {busy && <Spinner />} {rescheduling ? 'Reschedule' : 'Book session'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------ Session list with actions

function SessionOutcomeDialog({ session, kind, onClose, onDone }) {
  const toast = useToast();
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setNotes(session?.notes || '');
    setError('');
  }, [session, kind]);
  if (!session) return null;
  const labels = {
    complete: { title: 'Mark session completed', button: 'Mark completed', path: 'complete', toast: 'Session completed' },
    missed: { title: 'Mark session missed', button: 'Mark missed', path: 'missed', toast: 'Session marked missed' },
    notes: { title: 'Session notes', button: 'Save notes', path: 'notes', toast: 'Notes saved' },
  }[kind];
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { data } =
        kind === 'notes'
          ? await api.patch(`/training-sessions/${session._id}/notes`, { notes })
          : await api.post(`/training-sessions/${session._id}/${labels.path}`, { notes });
      toast.success(labels.toast);
      onDone(data);
    } catch (err) {
      setError(errorMessage(err, 'Could not update the session'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open title={labels.title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {session.member?.fullName} with {session.trainer?.name} · {fmtDay(session.startAt)} {fmtTime(session.startAt)}
        </p>
        <Textarea id="session-outcome-notes" label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={1000} />
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy && <Spinner />} {labels.button}</Button>
        </div>
      </form>
    </Modal>
  );
}

function sessionAudit(s) {
  if (s.status === 'completed') return `Completed by ${s.completedBy?.name || 'staff'}`;
  if (s.status === 'missed') return `Marked missed by ${s.missedBy?.name || 'staff'}`;
  if (s.status === 'cancelled') return `Cancelled by ${s.cancelledBy?.name || 'staff'}${s.cancelReason ? `: ${s.cancelReason}` : ''}`;
  return s.scheduledBy?.name ? `Booked by ${s.scheduledBy.name}` : '';
}

/**
 * Sessions with their actions. `show` picks which names to print ('member', 'trainer' or both),
 * `canManage` hides every action for read-only viewers.
 */
export function SessionList({ sessions, onChanged, show = ['member', 'trainer'], showDate = true, canManage = true, empty = 'No sessions.' }) {
  const toast = useToast();
  const [outcome, setOutcome] = useState(null);
  const [rescheduling, setRescheduling] = useState(null);
  const [cancelling, setCancelling] = useState(null);
  const [busy, setBusy] = useState(false);
  const now = Date.now();

  async function cancel({ reason }) {
    setBusy(true);
    try {
      const { data } = await api.post(`/training-sessions/${cancelling._id}/cancel`, { reason });
      toast.success('Session cancelled');
      setCancelling(null);
      onChanged?.(data);
    } catch (err) {
      toast.error(errorMessage(err, 'Could not cancel the session'));
    } finally {
      setBusy(false);
    }
  }

  if (!sessions.length) return <p className="text-sm text-slate-500">{empty}</p>;
  return (
    <>
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {sessions.map((s) => {
          const started = new Date(s.startAt).getTime() <= now;
          return (
            <li key={s._id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 text-sm">
                <p className="font-medium text-slate-900 dark:text-white">
                  {showDate && `${fmtDay(s.startAt)} · `}
                  {fmtTime(s.startAt)}–{fmtTime(s.endAt)}
                  <span className="ml-2 align-middle"><SessionStatus status={s.status} /></span>
                </p>
                <p className="text-slate-600 dark:text-slate-300">
                  {show.includes('member') && s.member && (
                    <Link to={`/app/members/${s.member._id}`} className="hover:text-accent">
                      {s.member.fullName} ({s.member.memberCode})
                    </Link>
                  )}
                  {show.includes('member') && show.includes('trainer') && ' with '}
                  {show.includes('trainer') && s.trainer && (
                    <Link to={`/app/trainers/${s.trainer._id}`} className="hover:text-accent">{s.trainer.name}</Link>
                  )}
                  <span className="text-slate-500"> · {formatMinutes(s.durationMinutes)}</span>
                </p>
                {s.notes && <p className="mt-0.5 whitespace-pre-line text-slate-500">{s.notes}</p>}
                <p className="mt-0.5 text-xs text-slate-400">
                  {sessionAudit(s)}
                  {s.rescheduledFrom?.length ? ` · Rescheduled ${s.rescheduledFrom.length}×` : ''}
                </p>
              </div>
              {canManage && (
                <div className="flex shrink-0 flex-wrap gap-1.5">
                  {s.status === 'scheduled' && started && (
                    <>
                      <Button variant="secondary" className="px-3 py-1.5" onClick={() => setOutcome({ session: s, kind: 'complete' })}>Complete</Button>
                      <Button variant="secondary" className="px-3 py-1.5" onClick={() => setOutcome({ session: s, kind: 'missed' })}>Missed</Button>
                    </>
                  )}
                  {s.status === 'scheduled' && !started && (
                    <Button variant="secondary" className="px-3 py-1.5" onClick={() => setRescheduling(s)}>Reschedule</Button>
                  )}
                  {s.status === 'scheduled' && (
                    <Button variant="ghost" className="px-3 py-1.5" onClick={() => setCancelling(s)}>Cancel</Button>
                  )}
                  <Button variant="ghost" className="px-3 py-1.5" onClick={() => setOutcome({ session: s, kind: 'notes' })}>Notes</Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <SessionOutcomeDialog
        session={outcome?.session}
        kind={outcome?.kind}
        onClose={() => setOutcome(null)}
        onDone={(data) => {
          setOutcome(null);
          onChanged?.(data);
        }}
      />
      <SessionDialog
        open={Boolean(rescheduling)}
        session={rescheduling}
        onClose={() => setRescheduling(null)}
        onSaved={(data) => {
          setRescheduling(null);
          onChanged?.(data);
        }}
      />
      <ReasonDialog
        open={Boolean(cancelling)}
        title="Cancel session"
        body={cancelling ? `${cancelling.member?.fullName} with ${cancelling.trainer?.name} on ${fmtDay(cancelling.startAt)} at ${fmtTime(cancelling.startAt)}.` : ''}
        confirmLabel="Cancel session"
        danger
        busy={busy}
        onClose={() => setCancelling(null)}
        onConfirm={cancel}
      />
    </>
  );
}
