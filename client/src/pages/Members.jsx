import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Input,
  Modal,
  PageHeader,
  Select,
  formatDate,
  statusTone,
  StatusBadge,
  gymToday,
} from '../components/ui.jsx';

const emptyForm = {
  fullName: '',
  phone: '',
  email: '',
  joiningDate: gymToday(),
  planId: '',
  membershipStartDate: gymToday(),
  amountPaid: 0,
  method: 'cash',
  photoUrl: '',
  portalPassword: '',
  notifyMember: true,
};

export default function Members() {
  const { gym } = useAuth();
  const toast = useToast();
  const paymentMethods = gym?.paymentMethods?.length
    ? gym.paymentMethods
    : ['cash', 'bank_transfer', 'jazzcash', 'easypaisa'];
  const [data, setData] = useState({ items: [], total: 0, page: 1, pages: 1 });
  const [plans, setPlans] = useState([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('all');
  const [planId, setPlanId] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [busy, setBusy] = useState(false);
  const [remove, setRemove] = useState(null);
  // Second step: the member has payment records, and the owner confirms deleting those too.
  const [removePayments, setRemovePayments] = useState(false);

  async function load() {
    const { data: res } = await api.get('/members', { params: { q, status, planId, page, limit: 8 } });
    setData(res);
  }

  useEffect(() => {
    api.get('/plans', { params: { includeInactive: 'true' } }).then((r) => setPlans(r.data));
  }, []);

  useEffect(() => {
    load().catch((e) => toast.error(e.response?.data?.message || 'Failed to load members'));
  }, [q, status, planId, page]);

  async function create(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const { data } = await api.post('/members', { ...form, amountPaid: Number(form.amountPaid) });
      const told = data.welcome && ['sent', 'queued'].some((s) => [data.welcome.email, data.welcome.whatsapp].includes(s));
      const portalSent = data.portal && ['sent', 'queued'].some((s) => [data.portal.email, data.portal.whatsapp].includes(s));
      toast.success(
        [told ? 'Member added · welcome message sent' : 'Member added', portalSent ? 'portal sign-in details sent' : '']
          .filter(Boolean)
          .join(' · ')
      );
      setOpen(false);
      setForm(emptyForm);
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not add member');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="Members"
        subtitle={`${data.total} records`}
        actions={<Button onClick={() => setOpen(true)}>Add member</Button>}
      />
      <div className="mb-4 grid gap-3 md:grid-cols-4">
        <Input id="search" label="Search" placeholder="Name, phone, ID" value={q} onChange={(e) => { setPage(1); setQ(e.target.value); }} />
        <Select id="status" label="Status" value={status} onChange={(e) => { setPage(1); setStatus(e.target.value); }}>
          <option value="all">All (except archived)</option>
          <option value="active">Active</option>
          <option value="pending_payment">Awaiting payment</option>
          <option value="scheduled">Scheduled</option>
          <option value="expired">Expired</option>
          <option value="archived">Archived</option>
        </Select>
        <Select id="plan" label="Plan" value={planId} onChange={(e) => { setPage(1); setPlanId(e.target.value); }}>
          <option value="">All plans</option>
          {plans.map((p) => (
            <option key={p._id} value={p._id}>
              {p.name}
            </option>
          ))}
        </Select>
      </div>

      {data.items.length === 0 ? (
        <EmptyState title="No members yet" body="Add your first member to start tracking memberships." action={<Button onClick={() => setOpen(true)}>Add member</Button>} />
      ) : (
        <Card className="overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800">
              <tr>
                <th className="px-4 py-3">ID</th>
                <th>Name</th>
                <th>Phone</th>
                <th>Plan</th>
                <th>Expiry</th>
                <th>Payment</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((m) => (
                <tr key={m._id} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="px-4 py-3 font-medium">{m.memberCode}</td>
                  <td>{m.fullName}</td>
                  <td>{m.phone}</td>
                  <td>{m.currentPlan?.name || '—'}</td>
                  <td>{formatDate(m.membershipExpiryDate)}</td>
                  <td>
                    <StatusBadge status={m.paymentStatus} />
                  </td>
                  <td>
                    <StatusBadge status={m.membershipStatus} />
                  </td>
                  <td className="space-x-2 px-2">
                    <Link className="text-accent" to={`/app/members/${m._id}`}>
                      View
                    </Link>
                    <button type="button" className="text-red-600" onClick={() => setRemove(m)}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex items-center justify-between px-4 py-3 text-sm">
            <span>
              Page {data.page} of {data.pages}
            </span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <Button variant="secondary" disabled={page >= data.pages} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          </div>
        </Card>
      )}

      <Modal open={open} title="Add member" onClose={() => setOpen(false)}>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={create}>
          <Input id="fullName" label="Full name" value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} required />
          <Input id="phone" label="Phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} required />
          <Input id="email" label="Email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <Input id="joiningDate" label="Joining date" type="date" value={form.joiningDate} onChange={(e) => setForm({ ...form, joiningDate: e.target.value })} />
          <Select id="planId" label="Membership plan" value={form.planId} onChange={(e) => setForm({ ...form, planId: e.target.value })}>
            <option value="">None yet</option>
            {plans.filter((p) => p.isActive).map((p) => (
              <option key={p._id} value={p._id}>
                {p.name} — PKR {p.pricePkr} / {p.durationDays}d
              </option>
            ))}
          </Select>
          <Input id="start" label="Membership start" type="date" value={form.membershipStartDate} onChange={(e) => setForm({ ...form, membershipStartDate: e.target.value })} />
          <Input id="paid" label="Amount paid (PKR)" type="number" min="0" value={form.amountPaid} onChange={(e) => setForm({ ...form, amountPaid: e.target.value })} />
          <Select id="method" label="Payment method" value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
            {paymentMethods.map((m) => (
              <option key={m} value={m}>
                {m.replace(/_/g, ' ').toUpperCase()}
              </option>
            ))}
          </Select>
          <div className="sm:col-span-2">
            <Input id="photo" label="Profile picture URL (optional)" value={form.photoUrl} onChange={(e) => setForm({ ...form, photoUrl: e.target.value })} />
          </div>
          <div className="sm:col-span-2">
            <Input
              id="portalPassword"
              label="Member portal password (optional, min 8 characters)"
              type="password"
              minLength={8}
              autoComplete="new-password"
              value={form.portalPassword}
              onChange={(e) => setForm({ ...form, portalPassword: e.target.value })}
            />
            <p className="mt-1 text-xs text-slate-500">
              Setting a password enables portal login. The member can sign in with their Member ID, email, or phone.
              With the welcome message ticked, the sign-in details are sent to them too.
              Existing members can set or reset theirs from their profile’s Portal access button.
            </p>
          </div>
          <div className="sm:col-span-2">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={form.notifyMember} onChange={(e) => setForm({ ...form, notifyMember: e.target.checked })} />
              Send a welcome message (WhatsApp and email), plus portal sign-in details if a password is set
            </label>
            <Button className="w-full" disabled={busy}>
              {busy ? 'Saving…' : 'Save member'}
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(remove)}
        title={removePayments ? 'Delete member and payment history?' : 'Delete member?'}
        body={
          removePayments
            ? `${remove?.fullName} has payment records. Deleting also removes their payments, receipts and membership history, and their amounts leave your reports. This cannot be undone. Archive instead if you want to keep the history.`
            : `This permanently deletes ${remove?.fullName} and related membership, payment, and attendance history.`
        }
        confirmLabel={removePayments ? 'Delete with payments' : 'Delete'}
        danger
        onClose={() => {
          setRemove(null);
          setRemovePayments(false);
        }}
        onConfirm={async () => {
          try {
            await api.delete(`/members/${remove._id}${removePayments ? '?includePayments=true' : ''}`);
            toast.success('Member deleted');
            setRemove(null);
            setRemovePayments(false);
            load();
          } catch (e) {
            const message = e.response?.data?.message || 'Delete failed';
            // Owners can confirm deleting a member with payment records (the server checks the role).
            if (!removePayments && e.response?.status === 409 && message.includes('Confirm deleting')) {
              setRemovePayments(true);
              return;
            }
            toast.error(message);
          }
        }}
      />
    </div>
  );
}
