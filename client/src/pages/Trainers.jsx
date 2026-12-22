import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CalendarDays, ChevronLeft, ChevronRight, Clock, Dumbbell, LogIn, LogOut, Plus, UserCheck, Users } from 'lucide-react';
import api from '../api/client.js';
import { useToast } from '../context/ToastContext.jsx';
import { Badge, Button, Card, EmptyState, ErrorState, Input, LoadingState, PageHeader, Select, StatCard, gymToday } from '../components/ui.jsx';
import {
  SHORT_DAYS,
  SessionDialog,
  SessionList,
  SessionStatus,
  TrainerAvatar,
  TrainerFormModal,
  addDaysKey,
  dayKeyOf,
  errorMessage,
  fmtTime,
  formatMinutes,
  weekdayOfKey,
} from '../components/trainers.jsx';

const TABS = [
  { key: 'trainers', label: 'Trainers' },
  { key: 'schedule', label: 'Schedule' },
  { key: 'attendance', label: 'Attendance' },
  { key: 'reports', label: 'Reports' },
];

export default function Trainers() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.some((t) => t.key === params.get('tab')) ? params.get('tab') : 'trainers';
  return (
    <div>
      <PageHeader title="Trainers" subtitle="Trainer profiles, member assignments, sessions and attendance" />
      <div role="tablist" aria-label="Trainer sections" className="mb-5 flex gap-1 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-1 dark:border-slate-800 dark:bg-slate-900">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            type="button"
            aria-selected={tab === t.key}
            onClick={() => setParams(t.key === 'trainers' ? {} : { tab: t.key })}
            className={`shrink-0 rounded-xl px-4 py-2 text-sm font-medium transition ${
              tab === t.key ? 'bg-accent text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'trainers' && <TrainerListTab />}
      {tab === 'schedule' && <ScheduleTab />}
      {tab === 'attendance' && <AttendanceTab />}
      {tab === 'reports' && <ReportsTab />}
    </div>
  );
}

// ------------------------------------------------------------ Trainers

function TrainerListTab() {
  const [trainers, setTrainers] = useState([]);
  const [specializations, setSpecializations] = useState([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('current');
  const [specialization, setSpecialization] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [stats, setStats] = useState(null);
  const [formOpen, setFormOpen] = useState(false);

  const loadStats = useCallback(() => {
    api.get('/trainers').then(({ data }) => {
      const list = data.trainers;
      setStats({
        total: list.length,
        active: list.filter((t) => t.status === 'active').length,
        assigned: list.reduce((sum, t) => sum + t.assignedMembers, 0),
        today: list.reduce((sum, t) => sum + t.todaySessions, 0),
        checkedIn: list.filter((t) => t.todayAttendance).length,
      });
      setSpecializations(data.specializations);
    }).catch(() => setStats(null));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data } = await api.get('/trainers', { params: { q: q || undefined, status, specialization: specialization || undefined } });
      setTrainers(data.trainers);
    } catch (err) {
      setError(errorMessage(err, 'Could not load trainers'));
    } finally {
      setLoading(false);
    }
  }, [q, status, specialization]);

  useEffect(() => {
    const timer = setTimeout(load, 250);
    return () => clearTimeout(timer);
  }, [load]);
  useEffect(loadStats, [loadStats]);

  return (
    <div className="space-y-5">
      {stats && (
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
          <StatCard label="Trainers" value={stats.total} icon={Dumbbell} />
          <StatCard label="Active" value={stats.active} icon={UserCheck} tone="green" />
          <StatCard label="Members assigned" value={stats.assigned} icon={Users} tone="blue" />
          <StatCard label="Sessions today" value={stats.today} icon={CalendarDays} tone="violet" />
          <StatCard label="Checked in today" value={stats.checkedIn} icon={Clock} tone="amber" />
        </div>
      )}
      <Card className="p-4">
        <div className="grid gap-3 md:grid-cols-[1fr_auto_auto_auto] md:items-end">
          <Input id="trainer-search" label="Search" placeholder="Name, phone, email or specialization" value={q} onChange={(e) => setQ(e.target.value)} />
          <Select id="trainer-status-filter" label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="current">Active and inactive</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="archived">Archived</option>
          </Select>
          <Select id="trainer-specialization-filter" label="Specialization" value={specialization} onChange={(e) => setSpecialization(e.target.value)}>
            <option value="">All</option>
            {specializations.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </Select>
          <Button onClick={() => setFormOpen(true)}><Plus size={16} /> Add trainer</Button>
        </div>
      </Card>

      {loading ? (
        <LoadingState label="Loading trainers…" />
      ) : error ? (
        <ErrorState message={error} onRetry={load} />
      ) : trainers.length === 0 ? (
        <EmptyState
          title={q || specialization || status !== 'current' ? 'No trainers match' : 'No trainers yet'}
          body={q || specialization || status !== 'current' ? 'Try a different search or filter.' : 'Add your first trainer to start assigning members and booking sessions.'}
          action={!q && !specialization && status === 'current' ? <Button onClick={() => setFormOpen(true)}><Plus size={16} /> Add trainer</Button> : null}
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {trainers.map((t) => (
            <Link key={t._id} to={`/app/trainers/${t._id}`} className="block rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
              <Card className="h-full p-4 transition hover:-translate-y-0.5 hover:shadow-lg">
                <div className="flex items-start gap-3">
                  <TrainerAvatar trainer={t} size="h-12 w-12" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate font-semibold text-slate-900 dark:text-white">{t.name}</p>
                      {t.archivedAt ? <Badge tone="red">Archived</Badge> : <Badge tone={t.status === 'active' ? 'green' : 'amber'}>{t.status === 'active' ? 'Active' : 'Inactive'}</Badge>}
                      {t.showOnPublicPage && !t.archivedAt && <Badge tone="teal">Public</Badge>}
                    </div>
                    <p className="truncate text-sm text-slate-500">{t.specialization || 'No specialization set'}</p>
                    <p className="text-sm text-slate-500">{t.phone}</p>
                  </div>
                </div>
                <dl className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
                  <div className="rounded-xl bg-slate-50 p-2 dark:bg-slate-800/60">
                    <dt className="text-slate-500">Members</dt>
                    <dd className="mt-0.5 text-base font-semibold text-slate-900 dark:text-white">{t.assignedMembers}</dd>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-2 dark:bg-slate-800/60">
                    <dt className="text-slate-500">Today</dt>
                    <dd className="mt-0.5 text-base font-semibold text-slate-900 dark:text-white">{t.todaySessions}</dd>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-2 dark:bg-slate-800/60">
                    <dt className="text-slate-500">Attendance</dt>
                    <dd className="mt-0.5 font-medium text-slate-900 dark:text-white">
                      {t.todayAttendance ? (t.todayAttendance.checkOutAt ? 'Left' : 'In') : '—'}
                    </dd>
                  </div>
                </dl>
              </Card>
            </Link>
          ))}
        </div>
      )}
      <TrainerFormModal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        onSaved={() => {
          setFormOpen(false);
          load();
          loadStats();
        }}
      />
    </div>
  );
}

// ------------------------------------------------------------ Schedule

function startOfWeekKey(key) {
  // Weeks start on Monday.
  const day = weekdayOfKey(key);
  return addDaysKey(key, day === 0 ? -6 : 1 - day);
}

function ScheduleTab() {
  const [view, setView] = useState('day');
  const [date, setDate] = useState(gymToday());
  const [trainerId, setTrainerId] = useState('');
  const [trainers, setTrainers] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [booking, setBooking] = useState(false);

  const from = view === 'day' ? date : startOfWeekKey(date);
  const to = view === 'day' ? date : addDaysKey(from, 6);

  useEffect(() => {
    api.get('/trainers').then((r) => setTrainers(r.data.trainers)).catch(() => setTrainers([]));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data } = await api.get('/training-sessions', { params: { from, to, trainerId: trainerId || undefined } });
      setSessions(data.sessions);
    } catch (err) {
      setError(errorMessage(err, 'Could not load sessions'));
    } finally {
      setLoading(false);
    }
  }, [from, to, trainerId]);

  useEffect(() => {
    load();
  }, [load]);

  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDaysKey(from, i)), [from]);
  const byDay = useMemo(() => {
    const map = new Map(days.map((d) => [d, []]));
    for (const s of sessions) map.get(dayKeyOf(s.startAt))?.push(s);
    return map;
  }, [sessions, days]);
  const step = view === 'day' ? 1 : 7;
  const counts = sessions.reduce((acc, s) => ({ ...acc, [s.status]: (acc[s.status] || 0) + 1 }), {});
  const title =
    view === 'day'
      ? new Date(`${date}T00:00:00+05:00`).toLocaleDateString('en-PK', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Karachi' })
      : `${new Date(`${from}T00:00:00+05:00`).toLocaleDateString('en-PK', { day: 'numeric', month: 'short', timeZone: 'Asia/Karachi' })} – ${new Date(`${to}T00:00:00+05:00`).toLocaleDateString('en-PK', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Karachi' })}`;

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex rounded-xl border border-slate-200 p-0.5 dark:border-slate-700" role="group" aria-label="Schedule view">
              {['day', 'week'].map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  onClick={() => setView(v)}
                  className={`rounded-lg px-3 py-1.5 text-sm font-medium ${view === v ? 'bg-accent text-white' : 'text-slate-600 dark:text-slate-300'}`}
                >
                  {v === 'day' ? 'Day' : 'Week'}
                </button>
              ))}
            </div>
            <Button variant="secondary" className="px-3" aria-label="Previous" onClick={() => setDate(addDaysKey(date, -step))}><ChevronLeft size={16} /></Button>
            <Button variant="secondary" onClick={() => setDate(gymToday())}>Today</Button>
            <Button variant="secondary" className="px-3" aria-label="Next" onClick={() => setDate(addDaysKey(date, step))}><ChevronRight size={16} /></Button>
            <input
              type="date"
              aria-label="Go to date"
              value={date}
              onChange={(e) => e.target.value && setDate(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <select
              aria-label="Filter by trainer"
              value={trainerId}
              onChange={(e) => setTrainerId(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="">All trainers</option>
              {trainers.map((t) => (
                <option key={t._id} value={t._id}>{t.name}</option>
              ))}
            </select>
            <Button onClick={() => setBooking(true)}><Plus size={16} /> Book session</Button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <h2 className="font-semibold text-slate-900 dark:text-white">{title}</h2>
          <span className="text-slate-500">
            {sessions.length} session{sessions.length === 1 ? '' : 's'}
            {['scheduled', 'completed', 'missed', 'cancelled'].filter((k) => counts[k]).map((k) => ` · ${counts[k]} ${k}`).join('')}
          </span>
        </div>
      </Card>

      {loading ? (
        <LoadingState label="Loading sessions…" />
      ) : error ? (
        <ErrorState message={error} onRetry={load} />
      ) : view === 'day' ? (
        <Card className="p-4">
          <SessionList sessions={sessions} showDate={false} onChanged={load} empty="No sessions on this day." />
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-7">
          {days.map((d) => (
            <Card key={d} className={`p-3 ${d === gymToday() ? 'ring-2 ring-accent/40' : ''}`}>
              <button type="button" onClick={() => { setDate(d); setView('day'); }} className="mb-2 w-full text-left text-sm font-semibold text-slate-900 hover:text-accent dark:text-white">
                {SHORT_DAYS[weekdayOfKey(d)]} {Number(d.slice(8))}
                <span className="ml-1 font-normal text-slate-500">({byDay.get(d).length})</span>
              </button>
              <ul className="space-y-1.5">
                {byDay.get(d).map((s) => (
                  <li key={s._id} className={`rounded-lg border px-2 py-1.5 text-xs dark:border-slate-700 ${s.status === 'cancelled' ? 'opacity-60' : ''}`}>
                    <p className="font-medium text-slate-900 dark:text-white">{fmtTime(s.startAt)}</p>
                    <p className="truncate text-slate-600 dark:text-slate-300">{s.member?.fullName}</p>
                    <p className="truncate text-slate-500">{s.trainer?.name}</p>
                    <span className="mt-1 inline-block"><SessionStatus status={s.status} /></span>
                  </li>
                ))}
                {byDay.get(d).length === 0 && <li className="text-xs text-slate-400">No sessions</li>}
              </ul>
            </Card>
          ))}
        </div>
      )}
      <SessionDialog
        open={booking}
        defaults={{ trainerId, date }}
        onClose={() => setBooking(false)}
        onSaved={() => {
          setBooking(false);
          load();
        }}
      />
    </div>
  );
}

// ------------------------------------------------------------ Attendance

function AttendanceTab() {
  const toast = useToast();
  const [date, setDate] = useState(gymToday());
  const [daily, setDaily] = useState(null);
  const [month, setMonth] = useState(gymToday().slice(0, 7));
  const [monthly, setMonthly] = useState(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');

  const loadDaily = useCallback(() => {
    setError('');
    api.get('/trainer-attendance', { params: { date } }).then((r) => setDaily(r.data)).catch((err) => setError(errorMessage(err, 'Could not load attendance')));
  }, [date]);
  const loadMonthly = useCallback(() => {
    api.get('/trainer-attendance/monthly', { params: { month } }).then((r) => setMonthly(r.data)).catch(() => setMonthly(null));
  }, [month]);
  useEffect(loadDaily, [loadDaily]);
  useEffect(loadMonthly, [loadMonthly]);

  async function mark(trainer, action) {
    setBusyId(trainer._id);
    try {
      await api.post(`/trainers/${trainer._id}/${action}`);
      toast.success(`${trainer.name} ${action === 'check-in' ? 'checked in' : 'checked out'}`);
      loadDaily();
      loadMonthly();
    } catch (err) {
      toast.error(errorMessage(err, 'Could not record attendance'));
    } finally {
      setBusyId('');
    }
  }

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card className="p-4">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="font-semibold text-slate-900 dark:text-white">Daily trainer attendance</h2>
            <p className="text-xs text-slate-500">Separate from member check-ins. Check-in and check-out are recorded for today only.</p>
          </div>
          <input
            type="date"
            aria-label="Attendance date"
            max={gymToday()}
            value={date}
            onChange={(e) => e.target.value && setDate(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
        </div>
        {error ? (
          <ErrorState message={error} onRetry={loadDaily} />
        ) : !daily ? (
          <LoadingState rows={2} />
        ) : daily.trainers.length === 0 ? (
          <p className="text-sm text-slate-500">No trainers yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {daily.trainers.map(({ trainer, record }) => (
              <li key={trainer._id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div className="flex min-w-0 items-center gap-3">
                  <TrainerAvatar trainer={trainer} size="h-9 w-9" />
                  <div className="min-w-0 text-sm">
                    <Link to={`/app/trainers/${trainer._id}`} className="font-medium text-slate-900 hover:text-accent dark:text-white">{trainer.name}</Link>
                    <p className="text-xs text-slate-500">
                      {record
                        ? `In ${fmtTime(record.checkInAt)}${record.checkedInBy?.name ? ` (${record.checkedInBy.name})` : ''}${record.checkOutAt ? ` · Out ${fmtTime(record.checkOutAt)}` : ''}`
                        : trainer.status === 'active' ? 'Not checked in' : 'Inactive'}
                    </p>
                  </div>
                </div>
                {daily.isToday && trainer.status === 'active' && (
                  !record ? (
                    <Button variant="secondary" className="px-3 py-1.5" disabled={busyId === trainer._id} onClick={() => mark(trainer, 'check-in')}><LogIn size={15} /> Check in</Button>
                  ) : !record.checkOutAt ? (
                    <Button variant="secondary" className="px-3 py-1.5" disabled={busyId === trainer._id} onClick={() => mark(trainer, 'check-out')}><LogOut size={15} /> Check out</Button>
                  ) : (
                    <Badge tone="green">Done for today</Badge>
                  )
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card className="p-4">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <h2 className="font-semibold text-slate-900 dark:text-white">Monthly summary</h2>
          <input
            type="month"
            aria-label="Summary month"
            max={gymToday().slice(0, 7)}
            value={month}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
        </div>
        {!monthly ? (
          <LoadingState rows={2} />
        ) : monthly.trainers.length === 0 ? (
          <p className="text-sm text-slate-500">No trainers yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-sm">
              <thead className="text-left text-xs uppercase text-slate-500">
                <tr><th className="py-2">Trainer</th><th>Days present</th><th>Hours</th><th>Avg / day</th><th>No check-out</th></tr>
              </thead>
              <tbody>
                {monthly.trainers.map(({ trainer, summary }) => (
                  <tr key={trainer._id} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="py-2 font-medium">{trainer.name}</td>
                    <td>{summary.daysPresent}</td>
                    <td>{summary.totalHours}</td>
                    <td>{summary.daysPresent ? formatMinutes(summary.averageMinutesPerDay) : '—'}</td>
                    <td>{summary.daysWithoutCheckOut || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------ Reports

function ReportsTab() {
  const today = gymToday();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setError('');
    setReport(null);
    api.get('/trainers/report', { params: { from, to } }).then((r) => setReport(r.data)).catch((err) => setError(errorMessage(err, 'Could not load the report')));
  }, [from, to]);
  useEffect(load, [load]);

  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-end gap-3 p-4">
        <Input id="report-from" label="From" type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        <Input id="report-to" label="To" type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} />
        <p className="pb-2 text-xs text-slate-500">Sessions by start date and trainer attendance in this range. Member counts are current assignments.</p>
      </Card>
      {error ? (
        <ErrorState message={error} onRetry={load} />
      ) : !report ? (
        <LoadingState />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
            <StatCard label="Sessions" value={report.totals.sessions.total} icon={CalendarDays} />
            <StatCard label="Completed" value={report.totals.sessions.completed} tone="green" />
            <StatCard label="Missed" value={report.totals.sessions.missed} tone="red" />
            <StatCard label="Cancelled" value={report.totals.sessions.cancelled} tone="slate" />
            <StatCard label="Trainer hours on site" value={report.totals.attendanceHours} hint={`${report.totals.attendanceDays} attendance days`} tone="amber" />
          </div>
          <Card className="p-4">
            <h2 className="mb-3 font-semibold text-slate-900 dark:text-white">Trainer activity</h2>
            {report.trainers.length === 0 ? (
              <p className="text-sm text-slate-500">No trainers in this period.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-sm">
                  <thead className="text-left text-xs uppercase text-slate-500">
                    <tr>
                      <th className="py-2">Trainer</th><th>Members</th><th>Scheduled</th><th>Completed</th><th>Missed</th><th>Cancelled</th><th>Training time</th><th>Completion</th><th>Days present</th><th>Hours</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.trainers.map((r) => (
                      <tr key={r.trainerId} className="border-t border-slate-100 dark:border-slate-800">
                        <td className="py-2">
                          <Link to={`/app/trainers/${r.trainerId}`} className="font-medium hover:text-accent">{r.name}</Link>
                          {r.status !== 'active' && <span className="ml-2"><Badge tone={r.status === 'archived' ? 'red' : 'amber'}>{r.status}</Badge></span>}
                        </td>
                        <td>{r.assignedMembers}</td>
                        <td>{r.sessions.scheduled}</td>
                        <td>{r.sessions.completed}</td>
                        <td>{r.sessions.missed}</td>
                        <td>{r.sessions.cancelled}</td>
                        <td>{formatMinutes(r.completedMinutes)}</td>
                        <td>{r.completionRatePercent === null ? '—' : `${r.completionRatePercent}%`}</td>
                        <td>{r.attendance.daysPresent}</td>
                        <td>{r.attendance.totalHours}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
