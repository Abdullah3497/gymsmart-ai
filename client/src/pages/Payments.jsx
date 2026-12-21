import { useEffect, useState } from 'react';
import { AlertCircle, Printer, RotateCcw, Wallet, XCircle } from 'lucide-react';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import {
  Button,
  Card,
  EmptyState,
  Input,
  LoadingState,
  Modal,
  PageHeader,
  ReasonDialog,
  Select,
  StatCard,
  StatusBadge,
  formatDate,
  pkr,
  statusLabel,
} from '../components/ui.jsx';

const paymentState = (p) => (p.voidedAt ? (p.voidType === 'refund' ? 'refunded' : 'voided') : p.status);
const membershipBalance = (p) =>
  p.membership && typeof p.membership.paidTotalMinor === 'number'
    ? Math.max(0, (p.membership.pricePkr || 0) - p.membership.paidTotalMinor / 100)
    : null;

const createIdempotencyKey = () =>
  globalThis.crypto?.randomUUID?.() || `payment-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export default function Payments() {
  const { gym, user } = useAuth();
  const isOwner = user?.role === 'owner';
  const [loaded, setLoaded] = useState(false);
  const [voidTarget, setVoidTarget] = useState(null);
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
    setLoaded(true);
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
          <StatCard label="Collected this month" value={pkr(report.collected)} hint="Voided and refunded payments excluded" icon={Wallet} tone="teal" />
          <StatCard label="Outstanding" value={pkr(outstanding.total)} hint={`${outstanding.items.length} membership(s) owe money`} icon={AlertCircle} tone="amber" />
          <Card className="p-5 text-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">By method (this month)</p>
            <ul className="mt-2 space-y-1">
              {Object.entries(report.byMethod || {}).map(([k, v]) => (
                <li key={k} className="flex justify-between">
                  <span className="text-slate-600 dark:text-slate-300">{statusLabel(k)}</span>
                  <span className="font-medium">{pkr(v)}</span>
                </li>
              ))}
              {Object.keys(report.byMethod || {}).length === 0 && <li className="text-slate-500">No payments yet.</li>}
            </ul>
          </Card>
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <div className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800" role="tablist" aria-label="Payment status">
          {['all', 'paid', 'partial', 'pending', 'voided'].map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => { setTab(t); setPage(1); }}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium capitalize transition ${
                tab === t ? 'bg-white text-slate-900 shadow dark:bg-slate-900 dark:text-white' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
              }`}
            >
              {t === 'voided' ? 'Voided / refunded' : t}
            </button>
          ))}
        </div>
        <Input
          id="pq"
          aria-label="Search payments"
          placeholder="Search member…"
          value={q}
          onChange={(e) => {
            setPage(1);
            setQ(e.target.value);
          }}
        />
      </div>
      {!loaded && <LoadingState rows={5} />}
      {loaded && list.items.length === 0 && (
        <EmptyState title="No payments found" body={q ? 'Try a different search.' : 'Payments you record appear here with a receipt number.'} />
      )}
      {loaded && list.items.length > 0 && (
      <Card className="overflow-x-auto">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800">
            <tr>
              <th className="px-4 py-3">Receipt</th>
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
              <tr key={p._id} className={`border-t border-slate-100 dark:border-slate-800 ${p.voidedAt ? 'text-slate-400' : ''}`}>
                <td className="whitespace-nowrap px-4 py-3 font-mono text-xs">{p.receiptNo || '—'}</td>
                <td className="px-4 py-3">
                  {p.member?.fullName}
                  {p.voidedAt && <span className="block text-xs">{statusLabel(p.voidType)}: {p.voidReason}</span>}
                </td>
                <td>{p.plan?.name || '—'}</td>
                <td>{pkr(p.amountDue)}</td>
                <td className={p.voidedAt ? 'line-through' : ''}>{pkr(p.amountPaid)}</td>
                <td>{statusLabel(p.method)}</td>
                <td>
                  <StatusBadge status={paymentState(p)} />
                </td>
                <td className="whitespace-nowrap">{formatDate(p.paidAt)}</td>
                <td className="whitespace-nowrap px-2 py-2">
                  <div className="flex justify-end gap-1">
                    <Button variant="secondary" className="px-3 py-1.5" onClick={() => setReceipt(p)} aria-label={`Receipt ${p.receiptNo || ''}`}>
                      <Printer size={13} /> Receipt
                    </Button>
                    {isOwner && !p.voidedAt && (
                      <>
                        <Button variant="ghost" className="px-2 py-1.5" title="Void (entered by mistake)" aria-label="Void payment" onClick={() => setVoidTarget({ payment: p, type: 'void' })}>
                          <XCircle size={15} />
                        </Button>
                        <Button variant="ghost" className="px-2 py-1.5" title="Refund money to member" aria-label="Refund payment" onClick={() => setVoidTarget({ payment: p, type: 'refund' })}>
                          <RotateCcw size={15} />
                        </Button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      )}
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
                {item.member?.fullName} · {item.plan?.name || 'Membership'} · {statusLabel(item.membershipStatus)} · outstanding {pkr(item.remainingBalance)}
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
                {statusLabel(m)}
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

      <Modal open={Boolean(receipt)} title="Payment receipt" onClose={() => setReceipt(null)}>
        {receipt && (
          <div className="space-y-4 text-sm">
            <div className="print-area rounded-xl border border-slate-200 p-5 dark:border-slate-700">
              <div className="flex items-start justify-between gap-4 border-b border-dashed border-slate-300 pb-4">
                <div className="flex items-center gap-3">
                  {gym?.logoUrl && <img src={gym.logoUrl} alt="" className="h-12 w-12 rounded-lg object-cover" />}
                  <div>
                    <p className="font-display text-lg">{gym?.name || 'GymSmart AI'}</p>
                    {(gym?.address || gym?.city) && <p className="text-xs text-slate-500">{[gym?.address, gym?.city].filter(Boolean).join(', ')}</p>}
                    {gym?.phone && <p className="text-xs text-slate-500">{gym.phone}</p>}
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-xs uppercase tracking-wide text-slate-500">Receipt</p>
                  <p className="font-mono font-semibold">{receipt.receiptNo || '—'}</p>
                  <p className="text-xs text-slate-500">{formatDate(receipt.paidAt)}</p>
                </div>
              </div>
              {receipt.voidedAt && (
                <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-center text-sm font-semibold uppercase tracking-wide text-red-700">
                  {receipt.voidType === 'refund' ? 'Refunded' : 'Void'} — {receipt.voidReason}
                </p>
              )}
              <dl className="mt-4 space-y-1.5">
                <div className="flex justify-between"><dt className="text-slate-500">Member</dt><dd className="font-medium">{receipt.member?.fullName} ({receipt.member?.memberCode})</dd></div>
                <div className="flex justify-between"><dt className="text-slate-500">Plan</dt><dd>{receipt.plan?.name || 'Membership'}</dd></div>
                {receipt.membership?.startDate && (
                  <div className="flex justify-between"><dt className="text-slate-500">Period</dt><dd>{formatDate(receipt.membership.startDate)} – {formatDate(receipt.membership.endDate)}</dd></div>
                )}
                <div className="flex justify-between"><dt className="text-slate-500">Membership fee</dt><dd>{pkr(receipt.amountDue)}</dd></div>
                {receipt.membership?.discountPkr > 0 && (
                  <div className="flex justify-between"><dt className="text-slate-500">Discount applied</dt><dd>{pkr(receipt.membership.discountPkr)}</dd></div>
                )}
                <div className="flex justify-between border-t border-slate-100 pt-1.5 text-base dark:border-slate-800"><dt>Amount paid</dt><dd className="font-bold">{pkr(receipt.amountPaid)}</dd></div>
                <div className="flex justify-between"><dt className="text-slate-500">Method</dt><dd>{statusLabel(receipt.method)}</dd></div>
                {membershipBalance(receipt) !== null && (
                  <div className="flex justify-between"><dt className="text-slate-500">Balance remaining (as of today)</dt><dd className="font-medium">{pkr(membershipBalance(receipt))}</dd></div>
                )}
                {receipt.recordedBy?.name && (
                  <div className="flex justify-between"><dt className="text-slate-500">Received by</dt><dd>{receipt.recordedBy.name}</dd></div>
                )}
                {receipt.notes && <p className="pt-2 text-xs text-slate-500">Notes: {receipt.notes}</p>}
              </dl>
              <p className="mt-5 text-center text-xs text-slate-400">Thank you! Computer-generated receipt — no signature required.</p>
            </div>
            <div className="flex justify-end gap-2 print:hidden">
              <Button variant="secondary" onClick={() => setReceipt(null)}>Close</Button>
              <Button onClick={() => window.print()}><Printer size={14} /> Print</Button>
            </div>
          </div>
        )}
      </Modal>

      <ReasonDialog
        open={Boolean(voidTarget)}
        title={voidTarget?.type === 'refund' ? 'Refund payment' : 'Void payment'}
        body={
          voidTarget
            ? `${voidTarget.payment.receiptNo || ''} · ${voidTarget.payment.member?.fullName} · ${pkr(voidTarget.payment.amountPaid)}. ` +
              (voidTarget.type === 'refund'
                ? 'Use this when money was returned to the member.'
                : 'Use this when the payment was entered by mistake.') +
              ' The record is kept and excluded from revenue; the membership may go back to "Awaiting payment".'
            : ''
        }
        confirmLabel={voidTarget?.type === 'refund' ? 'Record refund' : 'Void payment'}
        danger
        busy={busy}
        onClose={() => setVoidTarget(null)}
        onConfirm={async ({ reason, refundMethod }) => {
          setBusy(true);
          try {
            await api.post(`/payments/${voidTarget.payment._id}/${voidTarget.type}`, { reason, refundMethod });
            toast.success(voidTarget.type === 'refund' ? 'Refund recorded' : 'Payment voided');
            setVoidTarget(null);
            await load();
          } catch (err) {
            toast.error(err.response?.data?.message || 'Could not update the payment');
          } finally {
            setBusy(false);
          }
        }}
      >
        {voidTarget?.type === 'refund' && (
          <Select id="refund-method" name="refundMethod" label="Refunded via" defaultValue={voidTarget.payment.method}>
            {paymentMethods.map((m) => (
              <option key={m} value={m}>
                {statusLabel(m)}
              </option>
            ))}
          </Select>
        )}
      </ReasonDialog>
    </div>
  );
}
