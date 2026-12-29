import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { AlertTriangle, CheckCircle2, PauseCircle, Snowflake } from 'lucide-react';
import MemberTrainerCard from '../components/MemberTrainerCard.jsx';
import MessageHistory from '../components/MessageHistory.jsx';
import {
  BackLink,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  PageHeader,
  ReasonDialog,
  Select,
  StatusBadge,
  Textarea,
  formatDate,
  pkr,
  statusLabel,
  gymToday,
} from '../components/ui.jsx';

const todayKey = () => gymToday();
const dayKeyOf = (d) => (d ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date(d)) : '');

const EMPTY_RENEW = {
  planId: '',
  startDate: '',
  amountPaid: 0,
  method: 'cash',
  terms: 'standard',
  discountPkr: '',
  reason: '',
};

export default function MemberDetail() {
  const { id } = useParams();
  const { gym, user } = useAuth();
  const isOwner = user?.role === 'owner';
  const toast = useToast();
  const navigate = useNavigate();
  const paymentMethods = gym?.paymentMethods?.length
    ? gym.paymentMethods
    : ['cash', 'bank_transfer', 'jazzcash', 'easypaisa'];
  const [pack, setPack] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [plans, setPlans] = useState([]);
  const [chatwootMessages, setChatwootMessages] = useState([]);
  const [chatwootSyncing, setChatwootSyncing] = useState(false);
  const [notices, setNotices] = useState([]);
  const [edit, setEdit] = useState(false);
  const [renew, setRenew] = useState(false);
  const [archive, setArchive] = useState(false);
  const [portalModal, setPortalModal] = useState(false);
  const [portalForm, setPortalForm] = useState({ portalEnabled: true, password: '', sendCredentials: true });
  const [form, setForm] = useState({});
  const [renewForm, setRenewForm] = useState(EMPTY_RENEW);
  const [eligibility, setEligibility] = useState(null);
  const [freezeOpen, setFreezeOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [endFreezeTarget, setEndFreezeTarget] = useState(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    const [{ data }, { data: planList }] = await Promise.all([
      api.get(`/members/${id}`),
      api.get('/plans', { params: { includeInactive: 'true' } }),
    ]);
    setPack(data);
    setPlans(planList);
    const m = data.member;
    setForm({
      fullName: m.fullName,
      phone: m.phone,
      email: m.email || '',
      joiningDate: m.joiningDate?.slice(0, 10),
      photoUrl: m.photoUrl || '',
    });
    setPortalForm({ portalEnabled: Boolean(m.portalEnabled), password: '', sendCredentials: true });
    setRenewForm({ ...EMPTY_RENEW, planId: m.currentPlan?._id || planList.find((p) => p.isActive)?._id || '' });
    api
      .get(`/members/${id}/eligibility`)
      .then((r) => setEligibility(r.data))
      .catch(() => setEligibility(null));
    api
      .get(`/members/${id}/messages`)
      .then((r) => setNotices(Array.isArray(r.data) ? r.data : []))
      .catch(() => setNotices([]));
    try {
      const { data: messageList } = await api.get(`/integrations/chatwoot/members/${id}/messages`, {
        params: { limit: 30 },
      });
      setChatwootMessages(messageList.items || []);
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not load conversation history');
    }
  }

  async function syncChatwootContact() {
    setChatwootSyncing(true);
    try {
      await api.post(`/integrations/chatwoot/members/${id}/sync`);
      toast.success('Member contact synced to Chatwoot');
      const { data } = await api.get(`/integrations/chatwoot/members/${id}/messages`, {
        params: { limit: 30 },
      });
      setChatwootMessages(data.items || []);
    } catch (error) {
      toast.error(error.response?.data?.message || 'Chatwoot contact sync failed');
    } finally {
      setChatwootSyncing(false);
    }
  }

  useEffect(() => {
    setPack(null);
    setLoadError('');
    load().catch((e) => {
      const message = e.response?.data?.message || 'This member profile could not be loaded.';
      setLoadError(message);
      toast.error(message);
    });
  }, [id]);

  if (loadError) {
    return (
      <div>
        <BackLink to="/app/members">Back to Members</BackLink>
        <ErrorState title="Member not available" message={loadError} onRetry={() => { setLoadError(''); load().catch((e) => setLoadError(e.response?.data?.message || 'This member profile could not be loaded.')); }} />
      </div>
    );
  }
  if (!pack) {
    return (
      <div>
        <BackLink to="/app/members">Back to Members</BackLink>
        <LoadingState label="Loading profile…" rows={4} />
      </div>
    );
  }
  const { member, memberships, payments, attendance, membershipBalances = [] } = pack;
  const today = todayKey();
  const selectedPlan = plans.find((p) => p._id === renewForm.planId);
  const openMemberships = memberships.filter((m) => ['active', 'scheduled', 'pending_payment'].includes(m.status));
  const freezable = memberships.find((m) => m.status === 'active');
  const freezes = memberships.flatMap((ms) =>
    (ms.freezes || [])
      .filter((f) => !f.cancelledAt)
      .map((f) => ({ ...f, membershipId: ms._id, planName: ms.plan?.name }))
  );
  const currentFreeze = freezes.find((f) => !f.endedEarlyAt && dayKeyOf(f.startDate) <= today && dayKeyOf(f.endDate) >= today);
  const upcomingFreezes = freezes.filter((f) => !f.endedEarlyAt && dayKeyOf(f.startDate) > today);
  const runAction = async (fn, success) => {
    setBusy(true);
    try {
      await fn();
      toast.success(success);
      await load();
      return true;
    } catch (err) {
      toast.error(err.response?.data?.message || 'Action failed');
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <BackLink to="/app/members">Back to Members</BackLink>
      <PageHeader
        title={member.fullName}
        subtitle={`${member.memberCode} · ${statusLabel(member.membershipStatus)}`}
        actions={
          <div className="flex flex-wrap gap-2">
            {freezable && !currentFreeze && (
              <Button variant="secondary" onClick={() => setFreezeOpen(true)}>
                <Snowflake size={16} /> Freeze
              </Button>
            )}
            <Button variant="secondary" onClick={() => setPortalModal(true)}>
              Portal access
            </Button>
            <Button variant="secondary" onClick={() => setEdit(true)}>
              Edit
            </Button>
            <Button onClick={() => setRenew(true)}>Renew</Button>
            <Button variant="danger" onClick={() => setArchive(true)}>
              Archive
            </Button>
          </div>
        }
      />
      {eligibility && (
        <div
          role="status"
          className={`mb-4 flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm ${
            eligibility.allowed
              ? eligibility.warnings?.length
                ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200'
                : 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200'
              : 'border-red-200 bg-red-50 text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200'
          }`}
        >
          {eligibility.allowed ? (
            eligibility.warnings?.length ? <AlertTriangle size={18} className="mt-0.5 shrink-0" /> : <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          ) : eligibility.status === 'frozen' ? (
            <PauseCircle size={18} className="mt-0.5 shrink-0" />
          ) : (
            <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          )}
          <div>
            <p className="font-medium">{eligibility.allowed ? 'Can check in today' : 'Check-in blocked today'}</p>
            {eligibility.message && <p>{eligibility.message}</p>}
            {(eligibility.warnings || []).map((w) => (
              <p key={w}>{w}</p>
            ))}
          </div>
        </div>
      )}
      {(currentFreeze || upcomingFreezes.length > 0) && (
        <Card className="mb-4 p-4">
          <h3 className="flex items-center gap-2 font-semibold">
            <Snowflake size={16} className="text-sky-500" /> Freezes
          </h3>
          <ul className="mt-2 space-y-2 text-sm">
            {[currentFreeze, ...upcomingFreezes].filter(Boolean).map((f) => (
              <li key={f._id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {formatDate(f.startDate)} – {formatDate(f.endDate)} · {f.days} days · {f.reason}{' '}
                  <Badge tone={f === currentFreeze ? 'teal' : 'slate'}>{f === currentFreeze ? 'Frozen now' : 'Upcoming'}</Badge>
                </span>
                <Button variant="ghost" type="button" onClick={() => setEndFreezeTarget(f)}>
                  {f === currentFreeze ? 'End freeze today' : 'Cancel freeze'}
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="p-5">
          {member.photoUrl && <img src={member.photoUrl} alt="" className="mb-4 h-28 w-28 rounded-2xl object-cover" />}
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-slate-500">Phone</dt>
              <dd>{member.phone}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Email</dt>
              <dd>{member.email || '—'}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Joined</dt>
              <dd>{formatDate(member.joiningDate)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Plan</dt>
              <dd>{member.currentPlan?.name || '—'}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Start</dt>
              <dd>{formatDate(member.membershipStartDate)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Expiry</dt>
              <dd>{formatDate(member.membershipExpiryDate)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Membership</dt>
              <dd>
                <StatusBadge status={member.membershipStatus} />
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Payment</dt>
              <dd>
                <StatusBadge status={member.paymentStatus} />
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Member portal</dt>
              <dd>
                <Badge tone={member.portalEnabled ? 'green' : 'slate'}>
                  {member.portalEnabled ? 'Enabled' : 'Disabled'}
                </Badge>
              </dd>
            </div>
          </dl>
        </Card>
        <Card className="p-5 lg:col-span-2">
          <h3 className="mb-3 font-semibold">Membership history</h3>
          {memberships.length === 0 ? (
            <p className="text-sm text-slate-500">No memberships yet. Use Renew to start one.</p>
          ) : (
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2">Plan</th>
                <th>Start</th>
                <th>End</th>
                <th>Price</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {memberships.map((ms) => (
                <tr key={ms._id} className="border-t border-slate-100 align-top dark:border-slate-800">
                  <td className="py-2">
                    {ms.plan?.name}
                    {ms.complimentary && <span className="block text-xs text-teal-600">Complimentary: {ms.complimentaryReason}</span>}
                    {ms.discountPkr > 0 && <span className="block text-xs text-slate-500">Discount {pkr(ms.discountPkr)}: {ms.discountReason}</span>}
                    {ms.activatedOnCredit && <span className="block text-xs text-amber-600">On credit: {ms.creditReason}</span>}
                    {ms.cancelReason && <span className="block text-xs text-slate-500">Cancelled: {ms.cancelReason}</span>}
                  </td>
                  <td className="py-2">{formatDate(ms.startDate)}</td>
                  <td className="py-2">{formatDate(ms.endDate)}</td>
                  <td className="py-2">{ms.complimentary ? 'Free' : pkr(ms.pricePkr)}</td>
                  <td className="py-2"><StatusBadge status={ms.status} /></td>
                  <td className="py-2 text-right">
                    {['pending_payment', 'scheduled'].includes(ms.status) && (
                      <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => setCancelTarget(ms)}>
                        Cancel
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          )}
        </Card>
        <Card className="p-5">
          <h3 className="mb-3 font-semibold">Membership balances</h3>
          <ul className="space-y-2 text-sm">
            {membershipBalances.map((balance) => (
              <li key={balance.membershipId.toString()} className="flex items-start justify-between gap-3">
                <span>
                  {balance.membership.plan?.name || 'Membership'}: paid {pkr(balance.amountPaid)} of{' '}
                  {pkr(balance.amountDue)} · remaining {pkr(balance.remainingBalance)}
                </span>
                <StatusBadge status={balance.status} />
              </li>
            ))}
          </ul>
          <h4 className="mb-2 mt-5 font-medium">Payment history</h4>
          {payments.length ? (
            <ul className="space-y-2 text-sm">
              {payments.map((payment) => (
                <li key={payment._id} className="flex items-start justify-between gap-3 border-t border-slate-100 pt-2 dark:border-slate-800">
                  <span className={payment.voidedAt ? 'text-slate-400 line-through' : ''}>
                    {pkr(payment.amountPaid)} · {statusLabel(payment.method)} · {formatDate(payment.paidAt)}
                    {payment.receiptNo && <span className="block text-xs text-slate-500 no-underline">{payment.receiptNo}</span>}
                    {payment.notes ? <span className="block text-slate-500">{payment.notes}</span> : null}
                  </span>
                  <StatusBadge
                    status={
                      payment.voidedAt
                        ? payment.voidType === 'refund'
                          ? 'refunded'
                          : 'voided'
                        : // The membership's balance today, so a part payment shows Paid once the rest is paid.
                          membershipBalances.find((b) => String(b.membershipId) === String(payment.membership))?.status ||
                          payment.status
                    }
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">No payments recorded.</p>
          )}
        </Card>
        <Card className="p-5 lg:col-span-2">
          <h3 className="mb-3 font-semibold">Attendance history</h3>
          {attendance.length === 0 && <p className="text-sm text-slate-500">No check-ins yet.</p>}
          <ul className="grid gap-2 text-sm md:grid-cols-2">
            {attendance.map((a) => (
              <li key={a._id} className="rounded-xl border border-slate-100 px-3 py-2 dark:border-slate-800">
                In {new Date(a.checkInAt).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' })}
                {a.checkOutAt ? ` · Out ${new Date(a.checkOutAt).toLocaleTimeString('en-PK', { timeZone: 'Asia/Karachi' })}` : ''}
                {a.override && <span className="mt-1 block text-xs text-amber-600">Override ({statusLabel(a.overrideStatus)}): {a.overrideReason}</span>}
              </li>
            ))}
          </ul>
        </Card>
        <MemberTrainerCard member={member} />
        <Card className="p-5 lg:col-span-3">
          <h3 className="font-semibold">Notifications sent to this member</h3>
          <p className="mb-4 mt-1 text-sm text-slate-500">
            Welcome message, payment receipts and renewal confirmations, by WhatsApp and email.
          </p>
          <MessageHistory messages={notices} empty="No notifications sent yet." />
        </Card>
        <Card className="p-5 lg:col-span-3">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-semibold">Customer conversations</h3>
              <p className="mt-1 text-sm text-slate-500">
                Sent renewal messages appear as private Chatwoot notes.
              </p>
            </div>
            <Button
              variant="secondary"
              type="button"
              disabled={chatwootSyncing}
              onClick={syncChatwootContact}
            >
              {chatwootSyncing ? 'Syncing…' : 'Sync contact to Chatwoot'}
            </Button>
          </div>
          {chatwootMessages.length === 0 ? (
            <p className="text-sm text-slate-500">No synchronized conversation messages yet.</p>
          ) : (
            <ul className="space-y-3">
              {chatwootMessages.map((message) => (
                <li
                  key={message._id}
                  className="rounded-xl border border-slate-100 px-3 py-3 dark:border-slate-800"
                >
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                    <span>
                      {message.direction === 'incoming' ? 'Customer' : 'Gym'}
                      {message.private ? ' · Private note' : ''}
                    </span>
                    <time dateTime={message.sentAt}>
                      {new Date(message.sentAt).toLocaleString('en-PK')}
                    </time>
                  </div>
                  <p className="whitespace-pre-wrap text-sm">{message.content}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Modal open={edit} title="Edit member" onClose={() => setEdit(false)}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api.patch(`/members/${id}`, form);
              toast.success('Updated');
              setEdit(false);
              load();
            } catch (err) {
              toast.error(err.response?.data?.message || 'Update failed');
            }
          }}
        >
          <Input id="n" label="Full name" value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} />
          <Input id="p" label="Phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          <Input id="e" label="Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <Input id="j" label="Joining date" type="date" value={form.joiningDate} onChange={(e) => setForm({ ...form, joiningDate: e.target.value })} />
          <Input id="ph" label="Photo URL" value={form.photoUrl} onChange={(e) => setForm({ ...form, photoUrl: e.target.value })} />
          <Button className="w-full">Save</Button>
        </form>
      </Modal>

      <Modal open={renew} title="Renew membership" onClose={() => setRenew(false)}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const body = {
              planId: renewForm.planId,
              startDate: renewForm.startDate || undefined,
              amountPaid: renewForm.terms === 'complimentary' ? 0 : Number(renewForm.amountPaid || 0),
              method: renewForm.method,
            };
            if (renewForm.terms === 'complimentary') Object.assign(body, { complimentary: true, complimentaryReason: renewForm.reason });
            if (renewForm.terms === 'discount') Object.assign(body, { discountPkr: Number(renewForm.discountPkr || 0), discountReason: renewForm.reason });
            if (renewForm.terms === 'credit') Object.assign(body, { activateOnCredit: true, creditReason: renewForm.reason });
            setBusy(true);
            try {
              const { data } = await api.post(`/members/${id}/renew`, body);
              const status = data?.membership?.status || data?.status;
              toast.success(
                status === 'scheduled'
                  ? 'Renewal saved. It starts when the current period ends — no days lost.'
                  : status === 'pending_payment'
                    ? 'Renewal saved as awaiting payment. It activates once paid.'
                    : 'Membership renewed. Previous period kept in history.'
              );
              setRenew(false);
              load();
            } catch (err) {
              toast.error(err.response?.data?.message || 'Renewal failed');
            } finally {
              setBusy(false);
            }
          }}
        >
          <Select id="rp" label="Plan" value={renewForm.planId} onChange={(e) => setRenewForm({ ...renewForm, planId: e.target.value })}>
            {plans.filter((p) => p.isActive).map((p) => (
              <option key={p._id} value={p._id}>
                {p.name} — {p.durationDays} days — {pkr(p.pricePkr)}
              </option>
            ))}
          </Select>
          <div>
            <Input id="rs" label="Start date (optional)" type="date" min={today} value={renewForm.startDate} onChange={(e) => setRenewForm({ ...renewForm, startDate: e.target.value })} />
            <p className="mt-1 text-xs text-slate-500">
              {openMemberships.length
                ? 'Leave blank to start the day after the current membership ends, so no days are lost.'
                : 'Leave blank to start today.'}
            </p>
          </div>
          {isOwner && (
            <Select id="rt" label="Terms" value={renewForm.terms} onChange={(e) => setRenewForm({ ...renewForm, terms: e.target.value })}>
              <option value="standard">Standard price</option>
              <option value="discount">Discount (owner)</option>
              <option value="complimentary">Complimentary / free (owner)</option>
              <option value="credit">Activate on credit, pay later (owner)</option>
            </Select>
          )}
          {renewForm.terms === 'discount' && (
            <Input id="rd" label="Discount (PKR)" type="number" min="1" max={selectedPlan?.pricePkr || undefined} required value={renewForm.discountPkr} onChange={(e) => setRenewForm({ ...renewForm, discountPkr: e.target.value })} />
          )}
          {renewForm.terms !== 'standard' && (
            <Textarea id="rr" label="Reason (required, kept in the audit log)" required minLength={3} maxLength={300} value={renewForm.reason} onChange={(e) => setRenewForm({ ...renewForm, reason: e.target.value })} />
          )}
          {renewForm.terms !== 'complimentary' && (
            <>
              <Input id="ra" label="Amount paid now (PKR)" type="number" min="0" value={renewForm.amountPaid} onChange={(e) => setRenewForm({ ...renewForm, amountPaid: e.target.value })} />
              {selectedPlan && (
                <p className="text-xs text-slate-500">
                  Due {pkr(Math.max(0, selectedPlan.pricePkr - (renewForm.terms === 'discount' ? Number(renewForm.discountPkr || 0) : 0)))}.{' '}
                  {renewForm.terms === 'credit'
                    ? 'Activates now; the balance stays outstanding.'
                    : gym?.allowPartialActivation === false
                      ? 'Only full payment activates the membership.'
                      : 'Any payment activates it; with no payment it waits as "Awaiting payment".'}
                </p>
              )}
            </>
          )}
          <Select id="rm" label="Method" value={renewForm.method} onChange={(e) => setRenewForm({ ...renewForm, method: e.target.value })}>
            {paymentMethods.map((m) => (
              <option key={m} value={m}>
                {m.replace(/_/g, ' ').toUpperCase()}
              </option>
            ))}
          </Select>
          <Button className="w-full" disabled={busy}>Confirm renewal</Button>
        </form>
      </Modal>

      <Modal open={portalModal} title="Member Portal Access" onClose={() => setPortalModal(false)}>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const { data } = await api.post(`/members/${id}/portal-access`, portalForm);
              const sent = data.notification && ['sent', 'queued'].some((s) => [data.notification.email, data.notification.whatsapp].includes(s));
              toast.success(sent ? 'Portal access saved · sign-in details sent to the member' : 'Member portal access updated');
              setPortalModal(false);
              load();
            } catch (err) {
              toast.error(err.response?.data?.message || 'Could not update portal access');
            }
          }}
        >
          <p className="text-xs text-slate-500">
            Member signs in at <code>/portal/login</code> using ID <strong>{member.memberCode}</strong>, email, or phone.
          </p>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={portalForm.portalEnabled}
              onChange={(e) => setPortalForm({ ...portalForm, portalEnabled: e.target.checked })}
            />
            Enable Member Portal login
          </label>
          <Input
            id="mp-pass"
            label={member.portalEnabled ? 'Reset portal password (optional, min 8 chars)' : 'Set portal password (min 8 chars)'}
            type="password"
            minLength={8}
            value={portalForm.password}
            onChange={(e) => setPortalForm({ ...portalForm, password: e.target.value })}
          />
          {member.chatwootOnboarding?.status ? (
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={portalForm.sendCredentials}
                onChange={(e) => setPortalForm({ ...portalForm, sendCredentials: e.target.checked })}
              />
              <span>Send the sign-in details (link, member ID and this password) to the member by email and WhatsApp</span>
            </label>
          ) : (
            <p className="text-xs text-slate-500">
              Sign-in details are sent automatically only to members added recently. Give this member their password in person.
            </p>
          )}
          <Button className="w-full">Save portal settings</Button>
        </form>
      </Modal>

      <ReasonDialog
        open={freezeOpen}
        title="Freeze membership"
        body="The member cannot check in while frozen. The frozen days are added to the end of the membership (max 180 days)."
        confirmLabel="Freeze"
        busy={busy}
        onClose={() => setFreezeOpen(false)}
        onConfirm={async ({ startDate, endDate, reason }) => {
          const ok = await runAction(() => api.post(`/members/${id}/freeze`, { startDate, endDate, reason }), 'Membership frozen; the end date was extended.');
          if (ok) setFreezeOpen(false);
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Input id="fz-start" name="startDate" type="date" label="From" min={today} defaultValue={today} required />
          <Input id="fz-end" name="endDate" type="date" label="Until (inclusive)" min={today} required />
        </div>
      </ReasonDialog>

      <ReasonDialog
        open={Boolean(cancelTarget)}
        title="Cancel membership"
        body={cancelTarget ? `${cancelTarget.plan?.name || 'Membership'} (${statusLabel(cancelTarget.status)}). Only memberships with no payments can be cancelled; paid ones need a refund first.` : ''}
        confirmLabel="Cancel membership"
        danger
        busy={busy}
        onClose={() => setCancelTarget(null)}
        onConfirm={async ({ reason }) => {
          const ok = await runAction(() => api.post(`/members/${id}/memberships/${cancelTarget._id}/cancel`, { reason }), 'Membership cancelled (kept in history).');
          if (ok) setCancelTarget(null);
        }}
      />

      <ConfirmDialog
        open={Boolean(endFreezeTarget)}
        title={endFreezeTarget && dayKeyOf(endFreezeTarget.startDate) > today ? 'Cancel this freeze?' : 'End the freeze today?'}
        body="Unused frozen days are removed from the membership end date. The freeze stays in history."
        confirmLabel="Confirm"
        onClose={() => setEndFreezeTarget(null)}
        onConfirm={async () => {
          await runAction(
            () => api.post(`/members/${id}/memberships/${endFreezeTarget.membershipId}/freezes/${endFreezeTarget._id}/end`),
            'Freeze ended.'
          );
          setEndFreezeTarget(null);
        }}
      />

      <ConfirmDialog
        open={archive}
        title="Archive this member?"
        body="They will disappear from the active list but the record remains."
        confirmLabel="Archive"
        onClose={() => setArchive(false)}
        onConfirm={async () => {
          try {
            await api.post(`/members/${id}/archive`);
            toast.success('Archived');
            navigate('/app/members');
          } catch (err) {
            toast.error(err.response?.data?.message || 'Could not archive');
          }
        }}
      />
    </div>
  );
}
