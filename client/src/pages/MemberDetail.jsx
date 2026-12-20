import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import {
  BackLink,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  Modal,
  PageHeader,
  Select,
  formatDate,
  pkr,
  statusTone,
} from '../components/ui.jsx';

export default function MemberDetail() {
  const { id } = useParams();
  const { gym } = useAuth();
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
  const [edit, setEdit] = useState(false);
  const [renew, setRenew] = useState(false);
  const [archive, setArchive] = useState(false);
  const [portalModal, setPortalModal] = useState(false);
  const [portalForm, setPortalForm] = useState({ portalEnabled: true, password: '' });
  const [form, setForm] = useState({});
  const [renewForm, setRenewForm] = useState({
    planId: '',
    startDate: new Date().toISOString().slice(0, 10),
    amountPaid: 0,
    method: 'cash',
  });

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
    setPortalForm({ portalEnabled: Boolean(m.portalEnabled), password: '' });
    setRenewForm((f) => ({ ...f, planId: m.currentPlan?._id || planList[0]?._id || '' }));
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
        <Card className="p-8 text-center">
          <p className="font-medium text-slate-900 dark:text-white">Member not available</p>
          <p className="mt-2 text-sm text-slate-500">{loadError}</p>
        </Card>
      </div>
    );
  }
  if (!pack) {
    return (
      <div>
        <BackLink to="/app/members">Back to Members</BackLink>
        <p className="text-slate-500" role="status">Loading profile…</p>
      </div>
    );
  }
  const { member, memberships, payments, attendance, membershipBalances = [] } = pack;

  return (
    <div>
      <BackLink to="/app/members">Back to Members</BackLink>
      <PageHeader
        title={member.fullName}
        subtitle={member.memberCode}
        actions={
          <div className="flex flex-wrap gap-2">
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
                <Badge tone={statusTone(member.membershipStatus)}>{member.membershipStatus}</Badge>
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Payment</dt>
              <dd>
                <Badge tone={statusTone(member.paymentStatus)}>{member.paymentStatus}</Badge>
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
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2">Plan</th>
                <th>Start</th>
                <th>End</th>
                <th>Price</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {memberships.map((ms) => (
                <tr key={ms._id} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="py-2">{ms.plan?.name}</td>
                  <td>{formatDate(ms.startDate)}</td>
                  <td>{formatDate(ms.endDate)}</td>
                  <td>{pkr(ms.pricePkr)}</td>
                  <td>{ms.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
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
                <Badge tone={statusTone(balance.status)}>{balance.status}</Badge>
              </li>
            ))}
          </ul>
          <h4 className="mb-2 mt-5 font-medium">Payment history</h4>
          {payments.length ? (
            <ul className="space-y-2 text-sm">
              {payments.map((payment) => (
                <li key={payment._id} className="flex items-start justify-between gap-3 border-t border-slate-100 pt-2 dark:border-slate-800">
                  <span>
                    {pkr(payment.amountPaid)} · {payment.method} · {formatDate(payment.paidAt)}
                    {payment.notes ? <span className="block text-slate-500">{payment.notes}</span> : null}
                  </span>
                  <Badge tone={statusTone(payment.status)}>{payment.status}</Badge>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">No payments recorded.</p>
          )}
        </Card>
        <Card className="p-5 lg:col-span-2">
          <h3 className="mb-3 font-semibold">Attendance history</h3>
          <ul className="grid gap-2 text-sm md:grid-cols-2">
            {attendance.map((a) => (
              <li key={a._id} className="rounded-xl border border-slate-100 px-3 py-2 dark:border-slate-800">
                In {new Date(a.checkInAt).toLocaleString('en-PK')}
                {a.checkOutAt ? ` · Out ${new Date(a.checkOutAt).toLocaleTimeString('en-PK')}` : ''}
              </li>
            ))}
          </ul>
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
            try {
              await api.post(`/members/${id}/renew`, { ...renewForm, amountPaid: Number(renewForm.amountPaid) });
              toast.success('Membership renewed. Previous period kept in history.');
              setRenew(false);
              load();
            } catch (err) {
              toast.error(err.response?.data?.message || 'Renewal failed');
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
          <Input id="rs" label="Start date" type="date" value={renewForm.startDate} onChange={(e) => setRenewForm({ ...renewForm, startDate: e.target.value })} />
          <Input id="ra" label="Amount paid (PKR)" type="number" value={renewForm.amountPaid} onChange={(e) => setRenewForm({ ...renewForm, amountPaid: e.target.value })} />
          <Select id="rm" label="Method" value={renewForm.method} onChange={(e) => setRenewForm({ ...renewForm, method: e.target.value })}>
            {paymentMethods.map((m) => (
              <option key={m} value={m}>
                {m.replace(/_/g, ' ').toUpperCase()}
              </option>
            ))}
          </Select>
          <Button className="w-full">Confirm renewal</Button>
        </form>
      </Modal>

      <Modal open={portalModal} title="Member Portal Access" onClose={() => setPortalModal(false)}>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api.post(`/members/${id}/portal-access`, portalForm);
              toast.success('Member portal access updated');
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
          <Button className="w-full">Save portal settings</Button>
        </form>
      </Modal>

      <ConfirmDialog
        open={archive}
        title="Archive this member?"
        body="They will disappear from the active list but the record remains."
        confirmLabel="Archive"
        onClose={() => setArchive(false)}
        onConfirm={async () => {
          await api.post(`/members/${id}/archive`);
          toast.success('Archived');
          navigate('/app/members');
        }}
      />
    </div>
  );
}
