import { useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Badge, Button, Card, Input, Modal, PageHeader, Select, formatDate, pkr, statusTone } from '../components/ui.jsx';

const createIdempotencyKey = () =>
  globalThis.crypto?.randomUUID?.() || `payment-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export default function Payments() {
  const { gym } = useAuth();
  const toast = useToast();
  const [tab, setTab] = useState('all');
  const [list, setList] = useState({ items: [], pages: 1, page: 1 });
  const [outstanding, setOutstanding] = useState({ items: [], total: 0 });
  const [report, setReport] = useState(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const paymentMethods = gym?.paymentMethods?.length
    ? gym.paymentMethods
    : ['cash', 'bank_transfer', 'jazzcash', 'easypaisa'];
  const [form, setForm] = useState({
    membershipId: '',
    amountPaid: '',
    method: paymentMethods[0] || 'cash',
    paidAt: new Date().toISOString().slice(0, 10),
    notes: '',
    idempotencyKey: createIdempotencyKey(),
  });

  async function load() {
    const [{ data }, { data: out }, { data: month }] = await Promise.all([
      api.get('/payments', { params: { status: tab === 'all' ? 'all' : tab, q, page } }),
      api.get('/payments/outstanding'),
      api.get('/payments/monthly-report'),
    ]);
    setList(data);
    setOutstanding(out);
    setReport(month);
  }

  useEffect(() => {
    load().catch((e) => toast.error(e.response?.data?.message || 'Failed to load payments'));
  }, [tab, q, page]);

  return (
    <div>
      <PageHeader
        title="Payments"
        subtitle="Installment ledger · manual PKR records"
        actions={
          <Button
            onClick={() => {
              setForm({
                membershipId: '',
                amountPaid: '',
                method: 'cash',
                paidAt: new Date().toISOString().slice(0, 10),
                notes: '',
                idempotencyKey: createIdempotencyKey(),
              });
              setOpen(true);
            }}
          >
            Record payment
          </Button>
        }
      />
      {report && (
        <div className="mb-4 grid gap-4 md:grid-cols-3">
          <Card className="p-5">
            <p className="text-xs uppercase text-slate-500">This month collected</p>
            <p className="font-display text-2xl">{pkr(report.collected)}</p>
          </Card>
          <Card className="p-5">
            <p className="text-xs uppercase text-slate-500">Outstanding</p>
            <p className="font-display text-2xl">{pkr(outstanding.total)}</p>
          </Card>
          <Card className="p-5 text-sm">
            {Object.entries(report.byMethod || {}).map(([k, v]) => (
              <p key={k}>
                {k}: {pkr(v)}
              </p>
            ))}
          </Card>
        </div>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        {['all', 'paid', 'partial', 'pending'].map((t) => (
          <Button key={t} variant={tab === t ? 'primary' : 'secondary'} onClick={() => { setTab(t); setPage(1); }}>
            {t}
          </Button>
        ))}
        <Input
          id="pq"
          label="Search"
          value={q}
          onChange={(e) => {
            setPage(1);
            setQ(e.target.value);
          }}
        />
      </div>
      <Card className="overflow-x-auto">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800">
            <tr>
              <th className="px-4 py-3">Member</th>
              <th>Plan</th>
              <th>Due</th>
              <th>Paid</th>
              <th>Method</th>
              <th>Status</th>
              <th>Date</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.items.map((p) => (
              <tr key={p._id} className="border-t border-slate-100 dark:border-slate-800">
                <td className="px-4 py-3">{p.member?.fullName}</td>
                <td>{p.plan?.name || '—'}</td>
                <td>{pkr(p.amountDue)}</td>
                <td>{pkr(p.amountPaid)}</td>
                <td className="capitalize">{p.method.replace(/_/g, ' ')}</td>
                <td>
                  <Badge tone={statusTone(p.status)}>{p.status}</Badge>
                </td>
                <td>{new Date(p.paidAt).toLocaleDateString('en-PK')}</td>
                <td className="px-2">
                  <Button variant="secondary" onClick={() => setReceipt(p)}>
                    <Printer size={13} /> Receipt
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <div className="mt-3 flex items-center justify-between text-sm">
        <span>
          Page {list.page || page} of {list.pages || 1}
        </span>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            disabled={(list.page || page) <= 1}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
          >
            Previous
          </Button>
          <Button
            variant="secondary"
            disabled={(list.page || page) >= (list.pages || 1)}
            onClick={() => setPage((current) => current + 1)}
          >
            Next
          </Button>
        </div>
      </div>
      <Modal open={open} title="Record payment" onClose={() => setOpen(false)}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            setBusy(true);
            try {
              const { data } = await api.post('/payments', {
                ...form,
                amountPaid: Number(form.amountPaid),
              });
              toast.success(data.duplicate ? 'Duplicate payment prevented — existing receipt returned' : 'Payment saved');
              setOpen(false);
              await load();
            } catch (err) {
              toast.error(err.response?.data?.message || 'Could not save payment');
            } finally {
              setBusy(false);
            }
          }}
        >
          <Select
            id="membership"
            label="Membership with outstanding balance"
            value={form.membershipId}
            onChange={(e) => setForm({ ...form, membershipId: e.target.value, amountPaid: '' })}
            required
          >
            <option value="">Select membership</option>
            {outstanding.items.map((item) => (
              <option key={item.membershipId} value={item.membershipId}>
                {item.member?.fullName} · {item.plan?.name || 'Membership'} · outstanding {pkr(item.remainingBalance)}
              </option>
            ))}
          </Select>
          {form.membershipId && (
            <p className="text-sm text-slate-500">
              Remaining balance:{' '}
              {pkr(outstanding.items.find((item) => item.membershipId === form.membershipId)?.remainingBalance || 0)}
            </p>
          )}
          <Input
            id="ap"
            label="Installment amount (PKR)"
            type="number"
            min="0.01"
            step="0.01"
            max={outstanding.items.find((item) => item.membershipId === form.membershipId)?.remainingBalance}
            value={form.amountPaid}
            onChange={(e) => setForm({ ...form, amountPaid: e.target.value })}
            required
          />
          <Select id="meth" label="Method" value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
            {paymentMethods.map((m) => (
              <option key={m} value={m}>
                {m.replace(/_/g, ' ').toUpperCase()}
              </option>
            ))}
          </Select>
          <Input id="pdt" label="Payment date" type="date" value={form.paidAt} onChange={(e) => setForm({ ...form, paidAt: e.target.value })} />
          <Input id="notes" label="Notes (optional)" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          <Button className="w-full" disabled={busy || !form.membershipId || !form.amountPaid}>
            {busy ? 'Saving…' : 'Save payment'}
          </Button>
        </form>
      </Modal>

      <Modal open={Boolean(receipt)} title="Payment Receipt" onClose={() => setReceipt(null)}>
        {receipt && (
          <div className="space-y-3 text-sm">
            <div className="border-b border-dashed border-slate-300 pb-3 text-center">
              <p className="font-display text-lg">{gym?.name || 'GymSmart AI'}</p>
              <p className="text-xs text-slate-500">Official Fee Receipt · {formatDate(receipt.paidAt)}</p>
            </div>
            <div className="space-y-1.5">
              <div className="flex justify-between"><span className="text-slate-500">Member</span><span className="font-medium">{receipt.member?.fullName} ({receipt.member?.memberCode})</span></div>
              <div className="flex justify-between"><span className="text-slate-500">Plan</span><span>{receipt.plan?.name || 'Membership'}</span></div>
              <div className="flex justify-between"><span className="text-slate-500">Total Fee</span><span>{pkr(receipt.amountDue)}</span></div>
              <div className="flex justify-between"><span className="text-slate-500">Installment Paid</span><span className="font-bold">{pkr(receipt.amountPaid)}</span></div>
              <div className="flex justify-between"><span className="text-slate-500">Method</span><span className="capitalize">{receipt.method.replace(/_/g, ' ')}</span></div>
              <div className="flex justify-between"><span className="text-slate-500">Status</span><Badge tone={statusTone(receipt.status)}>{receipt.status}</Badge></div>
              {receipt.notes && <p className="pt-2 text-xs text-slate-500">Notes: {receipt.notes}</p>}
            </div>
            <div className="flex justify-end gap-2 pt-2 print:hidden">
              <Button variant="secondary" onClick={() => setReceipt(null)}>Close</Button>
              <Button onClick={() => window.print()}><Printer size={14} /> Print</Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
