import { useEffect, useState } from 'react';
import { useFavicon } from '../hooks/useFavicon.js';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  CalendarCheck,
  Printer,
  Snowflake,
  Check,
  CreditCard,
  LogOut,
  RefreshCw,
  User,
  Wallet,
  Dumbbell,
  BookOpen,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import portalApi from '../api/portalClient.js';
import ReceiptModal from '../components/ReceiptModal.jsx';
import PortalErrorBoundary from '../components/PortalErrorBoundary.jsx';
import ExerciseLibrary from '../components/ExerciseLibrary.jsx';

const SESSION_TONES = { scheduled: 'teal', completed: 'green', missed: 'red', cancelled: 'slate' };
const sessionWhen = (value) =>
  new Date(value).toLocaleString('en-PK', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Karachi' });

function TrainerAvatar({ trainer }) {
  const [broken, setBroken] = useState(false);
  if (trainer.photoUrl && !broken) {
    return <img src={trainer.photoUrl} alt="" onError={() => setBroken(true)} className="h-16 w-16 shrink-0 rounded-2xl object-cover" />;
  }
  return (
    <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-200">
      <Dumbbell size={24} aria-hidden="true" />
    </span>
  );
}

/** The member's trainer and personal-training sessions (no staff notes). */
function TrainingCard({ training }) {
  if (!training) return null;
  const { trainer, upcomingSessions = [], recentSessions = [] } = training;
  if (!trainer && !upcomingSessions.length && !recentSessions.length) return null;
  return (
    <Card className="p-5">
      <h2 className="font-semibold">Personal training</h2>
      <div className="mt-4 grid gap-5 md:grid-cols-2">
        <div>
          {trainer ? (
            <div className="flex items-start gap-4">
              <TrainerAvatar trainer={trainer} />
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-wide text-slate-500">Your trainer</p>
                <p className="text-lg font-semibold text-slate-900 dark:text-white">{trainer.name}</p>
                {trainer.specialization && <p className="text-sm font-medium text-accent-dark">{trainer.specialization}</p>}
                {trainer.experienceYears > 0 && <p className="text-xs text-slate-500">{trainer.experienceYears} years experience</p>}
                <p className="mt-1 text-xs text-slate-500">Since {formatDate(trainer.since)}</p>
              </div>
            </div>
          ) : (
            <p className="text-sm text-slate-500">You don't have an assigned trainer right now. Ask reception about personal training.</p>
          )}
          {trainer?.bio && <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">{trainer.bio}</p>}
          <p className="mt-3 text-xs text-slate-500">To change your trainer or a session time, please contact reception.</p>
        </div>
        <div>
          <h3 className="text-sm font-semibold">Upcoming sessions</h3>
          {upcomingSessions.length ? (
            <ul className="mt-2 space-y-2">
              {upcomingSessions.map((s) => (
                <li key={s._id} className="flex items-center justify-between gap-2 rounded-xl border border-teal-100 bg-teal-50/60 px-3 py-2 text-sm dark:border-teal-900 dark:bg-teal-950/30">
                  <span>
                    <span className="font-medium">{sessionWhen(s.startAt)}</span>
                    <span className="block text-xs text-slate-500">{s.durationMinutes} min with {s.trainerName}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-slate-500">No upcoming sessions booked.</p>
          )}
          {recentSessions.length > 0 && (
            <>
              <h3 className="mt-4 text-sm font-semibold">Recent sessions</h3>
              <ul className="mt-2 space-y-1.5 text-sm">
                {recentSessions.map((s) => (
                  <li key={s._id} className="flex items-center justify-between gap-2">
                    <span className="text-slate-600 dark:text-slate-300">{sessionWhen(s.startAt)} · {s.trainerName}</span>
                    <Badge tone={SESSION_TONES[s.status] || 'slate'}>{statusLabel(s.status)}</Badge>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </Card>
  );
}
import { useToast } from '../context/ToastContext.jsx';
import {
  Badge,
  Button,
  Card,
  Input,
  PageHeader,
  Select,
  Textarea,
  formatDate,
  pkr,
  statusTone,
  StatusBadge,
  statusLabel,
  gymToday,
} from '../components/ui.jsx';

const TABS = [
  { id: 'overview', label: 'Overview', icon: Wallet },
  { id: 'attendance', label: 'Attendance', icon: CalendarCheck },
  { id: 'payments', label: 'Payments', icon: CreditCard },
  { id: 'renew', label: 'Renew', icon: RefreshCw },
  { id: 'exercises', label: 'Exercises', icon: BookOpen },
  { id: 'profile', label: 'Profile', icon: User },
];

export default function PortalDashboard() {
  return (
    <PortalErrorBoundary>
      <PortalDashboardContent />
    </PortalErrorBoundary>
  );
}

function PortalDashboardContent() {
  const toast = useToast();
  const navigate = useNavigate();
  const [tab, setTab] = useState('overview');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  useFavicon(data?.gym?.logoUrl);
  const [profileForm, setProfileForm] = useState({
    phone: '',
    email: '',
    emergencyContact: '',
    photoUrl: '',
  });
  const [pwForm, setPwForm] = useState({ currentPassword: '', newPassword: '' });
  const [renewForm, setRenewForm] = useState({
    planId: '',
    preferredStartDate: gymToday(),
    paymentMethod: 'cash',
    notes: '',
  });
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState(null);

  async function load() {
    if (!localStorage.getItem('gs_portal_token')) return null;
    const { data: res } = await portalApi.get('/portal/me');
    setData(res);
    setProfileForm({
      phone: res.member.phone || '',
      email: res.member.email || '',
      emergencyContact: res.member.emergencyContact || '',
      photoUrl: res.member.photoUrl || '',
    });
    setRenewForm((cur) => ({
      ...cur,
      planId: cur.planId || res.member.currentPlan?._id || res.plans?.[0]?._id || '',
      paymentMethod: cur.paymentMethod || res.gym.paymentMethods?.[0] || 'cash',
    }));
  }

  useEffect(() => {
    if (!localStorage.getItem('gs_portal_token')) {
      setLoading(false);
      return;
    }
    load()
      .catch((err) => toast.error(err.response?.data?.message || 'Could not load member portal'))
      .finally(() => setLoading(false));
  }, []);

  function signOut() {
    localStorage.removeItem('gs_portal_token');
    navigate('/portal/login');
  }

  if (!localStorage.getItem('gs_portal_token')) {
    return <Navigate to="/portal/login" replace />;
  }

  if (loading) {
    return <div className="app-themed flex min-h-screen items-center justify-center bg-slate-50 text-slate-500 dark:bg-navy-900">Loading your portal…</div>;
  }

  if (!data) {
    return (
      <div className="app-themed flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-50 px-4 dark:bg-navy-900">
        <p className="text-slate-600">Could not load your member profile.</p>
        <Button onClick={signOut}>Back to login</Button>
      </div>
    );
  }

  const { member, gym, expiryAlert, currentBalance, outstandingTotal, membershipBalances, payments, attendance, renewalRequests, plans } = data;
  const pendingRequest = renewalRequests.find((r) => r.status === 'pending');

  const alertStyles = {
    expired: 'border-red-200 bg-red-50 text-red-900',
    today: 'border-amber-300 bg-amber-50 text-amber-900',
    soon: 'border-amber-200 bg-amber-50 text-amber-900',
    ok: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    frozen: 'border-sky-200 bg-sky-50 text-sky-900',
    pending: 'border-amber-300 bg-amber-50 text-amber-900',
    scheduled: 'border-teal-200 bg-teal-50 text-teal-900',
  };

  return (
    <div className="app-themed min-h-screen bg-slate-50 pb-20 dark:bg-navy-900 md:pb-10">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-navy-900/95">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-navy-800 text-xs font-bold text-white">
              {gym.name.slice(0, 2).toUpperCase()}
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-white">{gym.name}</p>
              <p className="text-xs text-slate-500">
                {member.fullName} · {member.memberCode}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {gym.slug && (
              <Link to={`/gym/${gym.slug}`} className="text-xs font-medium text-accent hover:underline">
                <span className="sm:hidden">Storefront</span>
                <span className="hidden sm:inline">Gym Storefront</span>
              </Link>
            )}
            <button
              type="button"
              onClick={signOut}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200"
            >
              <LogOut size={14} /> Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-6">
        <div className="mb-6 flex flex-wrap gap-2">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition ${
                tab === t.id
                  ? 'bg-navy-800 text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200'
              }`}
            >
              <t.icon size={15} />
              {t.label}
            </button>
          ))}
        </div>

        {expiryAlert && (
          <div className={`mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-sm ${alertStyles[expiryAlert.level]}`}>
            <div className="flex items-center gap-2.5">
              {expiryAlert.level === 'frozen' ? <Snowflake size={18} className="shrink-0" /> : <AlertTriangle size={18} className="shrink-0" />}
              <span>{expiryAlert.message}</span>
            </div>
            {['expired', 'today', 'soon'].includes(expiryAlert.level) && (
              <Button variant="secondary" onClick={() => setTab('renew')}>
                Renew now
              </Button>
            )}
          </div>
        )}

        {tab === 'overview' && (
          <div className="space-y-6">
            <div className="grid gap-4 md:grid-cols-3">
              <Card className="p-5">
                <p className="text-xs uppercase text-slate-500">Current plan</p>
                <p className="mt-1 font-display text-2xl">{member.currentPlan?.name || 'No active plan'}</p>
                <div className="mt-2 flex items-center gap-2">
                  <StatusBadge status={member.membershipStatus} />
                  <span className="text-xs text-slate-500">
                    {member.membershipStatus === 'pending_payment'
                      ? 'Starts once paid'
                      : member.membershipStatus === 'scheduled'
                        ? `Starts ${formatDate(member.membershipStartDate)}`
                        : `Expires ${formatDate(member.membershipExpiryDate)}`}
                  </span>
                </div>
              </Card>

              <Card className="p-5">
                <p className="text-xs uppercase text-slate-500">Outstanding balance</p>
                <p className="mt-1 font-display text-2xl">{pkr(outstandingTotal)}</p>
                <div className="mt-2 flex items-center gap-2">
                  <Badge tone={statusTone(currentBalance?.status || member.paymentStatus)}>
                    {statusLabel(currentBalance?.status || member.paymentStatus)}
                  </Badge>
                  {currentBalance && (
                    <span className="text-xs text-slate-500">
                      Paid {pkr(currentBalance.amountPaid)} of {pkr(currentBalance.amountDue)}
                    </span>
                  )}
                </div>
              </Card>

              <Card className="p-5">
                <p className="text-xs uppercase text-slate-500">Renewal status</p>
                {pendingRequest ? (
                  <>
                    <p className="mt-1 font-display text-xl">Request Pending</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {pendingRequest.plan?.name} · requested {formatDate(pendingRequest.createdAt)}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="mt-1 font-display text-xl">
                      {renewalRequests[0] ? `Last: ${renewalRequests[0].status}` : 'No requests'}
                    </p>
                    <button
                      type="button"
                      onClick={() => setTab('renew')}
                      className="mt-2 text-xs font-semibold text-accent hover:underline"
                    >
                      Submit a renewal request →
                    </button>
                  </>
                )}
              </Card>
            </div>

            <Card className="flex flex-col items-center gap-3 p-5 text-center sm:flex-row sm:text-left">
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <QRCodeSVG value={`GYMSMART:${member.memberCode}`} size={152} level="M" />
              </div>
              <div>
                <h2 className="font-semibold">Your attendance QR</h2>
                <p className="mt-1 text-sm text-slate-500">
                  Show this code to reception to check in. Your member ID is {member.memberCode}.
                </p>
              </div>
            </Card>

            {member.currentPlan && (
              <Card className="p-5">
                <h2 className="font-semibold">Your Plan Details & Benefits</h2>
                <p className="mt-1 text-sm text-slate-500">
                  {member.currentPlan.name} · {member.currentPlan.durationDays} days · {pkr(member.currentPlan.pricePkr)}
                </p>
                {member.currentPlan.description && (
                  <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{member.currentPlan.description}</p>
                )}
                {member.currentPlan.benefits?.length > 0 && (
                  <ul className="mt-4 grid gap-2 sm:grid-cols-2">
                    {member.currentPlan.benefits.map((b) => (
                      <li key={b} className="flex items-center gap-2 text-sm">
                        <Check size={16} className="text-accent" />
                        <span>{b}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            )}

            <TrainingCard training={data.training} />

            <div className="grid gap-4 md:grid-cols-2">
              <Card className="p-5">
                <h2 className="mb-3 font-semibold">Recent Attendance</h2>
                {attendance.length === 0 ? (
                  <p className="text-sm text-slate-500">No attendance check-ins recorded yet.</p>
                ) : (
                  <ul className="space-y-2 text-sm">
                    {attendance.slice(0, 6).map((a) => (
                      <li key={a._id} className="flex justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
                        <span>{new Date(a.checkInAt).toLocaleString('en-PK')}</span>
                        <span className="text-xs text-slate-500">
                          {a.checkOutAt ? `Out ${new Date(a.checkOutAt).toLocaleTimeString('en-PK')}` : 'Checked in'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              <Card className="p-5">
                <h2 className="mb-3 font-semibold">Recent Payments</h2>
                {payments.length === 0 ? (
                  <p className="text-sm text-slate-500">No payments recorded yet.</p>
                ) : (
                  <ul className="space-y-2 text-sm">
                    {payments.slice(0, 6).map((p) => (
                      <li key={p._id} className="flex items-center justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
                        <div>
                          <p className="font-medium">{pkr(p.amountPaid)}</p>
                          <p className="text-xs text-slate-500">
                            {statusLabel(p.method)} · {formatDate(p.paidAt)}
                          </p>
                        </div>
                        <StatusBadge status={p.voidedAt ? (p.voidType === 'refund' ? 'refunded' : 'voided') : p.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
        )}

        {tab === 'attendance' && (
          <Card className="p-5">
            <PageHeader title="Attendance History" subtitle="Your recorded gym check-ins and check-outs" />
            {attendance.length === 0 ? (
              <p className="text-sm text-slate-500">No attendance history yet.</p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {attendance.map((a) => (
                  <div key={a._id} className="rounded-xl border border-slate-100 px-4 py-3 text-sm dark:border-slate-800">
                    <p className="font-medium">Check-in: {new Date(a.checkInAt).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' })}</p>
                    <p className="text-xs text-slate-500">
                      {a.checkOutAt ? `Check-out: ${new Date(a.checkOutAt).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' })}` : 'No check-out recorded'}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </Card>
        )}

        {tab === 'payments' && (
          <div className="space-y-6">
            <Card className="p-5">
              <h2 className="mb-3 font-semibold">Membership Balances</h2>
              {membershipBalances.length === 0 ? (
                <p className="text-sm text-slate-500">No membership billing records.</p>
              ) : (
                <ul className="space-y-3 text-sm">
                  {membershipBalances.map((b) => (
                    <li key={b.membershipId} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
                      <div>
                        <p className="font-medium">{b.membership.plan?.name || 'Membership'}</p>
                        <p className="text-xs text-slate-500">
                          {formatDate(b.membership.startDate)} – {formatDate(b.membership.endDate)}
                        </p>
                        {(b.membership.freezes || [])
                          .filter((f) => !f.cancelledAt)
                          .map((f) => (
                            <p key={f._id} className="mt-0.5 flex items-center gap-1 text-xs text-sky-700 dark:text-sky-300">
                              <Snowflake size={12} aria-hidden="true" /> Frozen {formatDate(f.startDate)} – {formatDate(f.endDate)} ({f.days} day{f.days === 1 ? '' : 's'} added)
                            </p>
                          ))}
                      </div>
                      <div className="text-right">
                        <p>
                          Paid {pkr(b.amountPaid)} / {pkr(b.amountDue)} · Remaining{' '}
                          <strong>{pkr(b.remainingBalance)}</strong>
                        </p>
                        <StatusBadge status={b.status} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card className="overflow-x-auto p-5">
              <h2 className="mb-3 font-semibold">Payment History</h2>
              {payments.length === 0 ? (
                <p className="text-sm text-slate-500">No payments recorded yet.</p>
              ) : (
                <table className="min-w-full text-left text-sm">
                  <thead className="text-xs uppercase text-slate-500">
                    <tr>
                      <th className="py-2">Date</th>
                      <th>Receipt</th>
                      <th>Plan</th>
                      <th>Amount Paid</th>
                      <th>Method</th>
                      <th>Status</th>
                      <th>Notes</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {payments.map((p) => (
                      <tr key={p._id} className="border-t border-slate-100 dark:border-slate-800">
                        <td className="py-2">{formatDate(p.paidAt)}</td>
                        <td className="font-mono text-xs">{p.receiptNo || '—'}</td>
                        <td>{p.plan?.name || '—'}</td>
                        <td className="font-medium">{pkr(p.amountPaid)}</td>
                        <td>{statusLabel(p.method)}</td>
                        <td><StatusBadge status={p.voidedAt ? (p.voidType === 'refund' ? 'refunded' : 'voided') : p.status} /></td>
                        <td className="text-xs text-slate-500">{p.notes || '—'}</td>
                        <td className="py-2 text-right">
                          <Button variant="secondary" className="px-3 py-1.5" onClick={() => setReceipt(p)} aria-label={`Receipt ${p.receiptNo || ''}`}>
                            <Printer size={13} /> Receipt
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          </div>
        )}

        {tab === 'renew' && (
          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="p-5">
              <h2 className="font-semibold">Submit Renewal Request</h2>
              <p className="mt-1 text-sm text-slate-500">
                Choose a plan and preferred start date. Reception will review and activate your renewal.
              </p>
              {pendingRequest ? (
                <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                  <p className="font-medium">You already have a pending request</p>
                  <p className="mt-1">
                    Plan: {pendingRequest.plan?.name} ({pkr(pendingRequest.plan?.pricePkr)}) · Start{' '}
                    {formatDate(pendingRequest.preferredStartDate)}
                  </p>
                  <Button
                    className="mt-3"
                    variant="danger"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await portalApi.delete(`/portal/renewals/${pendingRequest._id}`);
                        toast.success('Pending request cancelled');
                        await load();
                      } catch (err) {
                        toast.error(err.response?.data?.message || 'Could not cancel request');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Cancel pending request
                  </Button>
                </div>
              ) : (
                <form
                  className="mt-4 space-y-3"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setBusy(true);
                    try {
                      await portalApi.post('/portal/renewals', renewForm);
                      toast.success('Renewal request submitted');
                      await load();
                    } catch (err) {
                      toast.error(err.response?.data?.message || 'Could not submit renewal request');
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <Select
                    id="pr-plan"
                    label="Membership plan"
                    value={renewForm.planId}
                    onChange={(e) => setRenewForm({ ...renewForm, planId: e.target.value })}
                    required
                  >
                    {plans.map((p) => (
                      <option key={p._id} value={p._id}>
                        {p.name} — {p.durationDays} days — {pkr(p.pricePkr)}
                      </option>
                    ))}
                  </Select>
                  <Input
                    id="pr-start"
                    label="Preferred start date"
                    type="date"
                    value={renewForm.preferredStartDate}
                    onChange={(e) => setRenewForm({ ...renewForm, preferredStartDate: e.target.value })}
                    required
                  />
                  <Select
                    id="pr-method"
                    label="Preferred payment method"
                    value={renewForm.paymentMethod}
                    onChange={(e) => setRenewForm({ ...renewForm, paymentMethod: e.target.value })}
                  >
                    {(gym.paymentMethods || ['cash', 'bank_transfer', 'jazzcash', 'easypaisa']).map((m) => (
                      <option key={m} value={m}>
                        {m.replace(/_/g, ' ').toUpperCase()}
                      </option>
                    ))}
                  </Select>
                  <Textarea
                    id="pr-notes"
                    label="Notes for reception (optional)"
                    value={renewForm.notes}
                    onChange={(e) => setRenewForm({ ...renewForm, notes: e.target.value })}
                  />
                  <Button className="w-full" disabled={busy || !renewForm.planId}>
                    {busy ? 'Submitting…' : 'Submit renewal request'}
                  </Button>
                </form>
              )}
            </Card>

            <Card className="p-5">
              <h2 className="mb-3 font-semibold">Your Renewal Requests</h2>
              {renewalRequests.length === 0 ? (
                <p className="text-sm text-slate-500">No renewal requests submitted yet.</p>
              ) : (
                <ul className="space-y-3 text-sm">
                  {renewalRequests.map((r) => (
                    <li key={r._id} className="rounded-xl border border-slate-100 p-3 dark:border-slate-800">
                      <div className="flex items-center justify-between">
                        <p className="font-medium">
                          {r.plan?.name} · {pkr(r.plan?.pricePkr)}
                        </p>
                        <Badge tone={r.status === 'approved' ? 'green' : r.status === 'rejected' ? 'red' : 'amber'}>
                          {r.status}
                        </Badge>
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        Preferred start: {formatDate(r.preferredStartDate)} · Method: {r.paymentMethod}
                      </p>
                      {r.reviewNotes && <p className="mt-1 text-xs text-slate-600">Staff note: {r.reviewNotes}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        )}

        {tab === 'exercises' && <ExerciseLibrary />}

        {tab === 'profile' && (
          <div className="grid gap-6 md:grid-cols-2">
            <Card className="p-5">
              <h2 className="font-semibold">Personal Information</h2>
              <p className="mt-1 text-xs text-slate-500">
                Member ID: {member.memberCode} · Joined {formatDate(member.joiningDate)}
              </p>
              <form
                className="mt-4 space-y-3"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBusy(true);
                  try {
                    await portalApi.patch('/portal/profile', profileForm);
                    toast.success('Profile updated');
                    await load();
                  } catch (err) {
                    toast.error(err.response?.data?.message || 'Could not update profile');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Input id="mp-name" label="Full name" value={member.fullName} disabled />
                <Input
                  id="mp-phone"
                  label="Phone"
                  value={profileForm.phone}
                  onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                  required
                />
                <Input
                  id="mp-email"
                  label="Email"
                  type="email"
                  value={profileForm.email}
                  onChange={(e) => setProfileForm({ ...profileForm, email: e.target.value })}
                />
                <Input
                  id="mp-ec"
                  label="Emergency contact"
                  value={profileForm.emergencyContact}
                  onChange={(e) => setProfileForm({ ...profileForm, emergencyContact: e.target.value })}
                />
                <Input
                  id="mp-photo"
                  label="Photo URL"
                  value={profileForm.photoUrl}
                  onChange={(e) => setProfileForm({ ...profileForm, photoUrl: e.target.value })}
                />
                <Button disabled={busy}>Save personal info</Button>
              </form>
            </Card>

            <Card className="p-5">
              <h2 className="font-semibold">Change Portal Password</h2>
              <form
                className="mt-4 space-y-3"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBusy(true);
                  try {
                    const { data } = await portalApi.post('/portal/password', pwForm);
                    if (data?.token) localStorage.setItem('gs_portal_token', data.token);
                    toast.success('Password updated. Other devices have been signed out.');
                    setPwForm({ currentPassword: '', newPassword: '' });
                  } catch (err) {
                    toast.error(err.response?.data?.message || 'Could not change password');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Input
                  id="mp-cp"
                  label="Current password"
                  type="password"
                  value={pwForm.currentPassword}
                  onChange={(e) => setPwForm({ ...pwForm, currentPassword: e.target.value })}
                  required
                />
                <Input
                  id="mp-np"
                  label="New password"
                  type="password"
                  minLength={8}
                  value={pwForm.newPassword}
                  onChange={(e) => setPwForm({ ...pwForm, newPassword: e.target.value })}
                  required
                />
                <Button disabled={busy}>Update password</Button>
              </form>
            </Card>
          </div>
        )}
      </main>
      <ReceiptModal receipt={receipt} gym={gym} member={member} onClose={() => setReceipt(null)} />
    </div>
  );
}
