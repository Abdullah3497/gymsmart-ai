import { useCallback, useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Banknote, Download, Landmark, Plus, Receipt, ShoppingBag, Smartphone, TrendingUp, Wallet } from 'lucide-react';
import api, { downloadCsv } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  PageHeader,
  ReasonDialog,
  Select,
  StatCard,
  formatDate,
  pkr,
  statusLabel,
} from '../components/ui.jsx';

function karachiKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(date);
}

function presetRange(preset) {
  const today = karachiKey();
  const [y, m] = today.split('-').map(Number);
  if (preset === 'today') return { from: today, to: today };
  if (preset === 'last-month') {
    const first = new Date(Date.UTC(m === 1 ? y - 1 : y, m === 1 ? 11 : m - 2, 1));
    const last = new Date(Date.UTC(y, m - 1, 0));
    return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
  }
  if (preset === 'last-30') {
    const start = new Date(`${today}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - 29);
    return { from: start.toISOString().slice(0, 10), to: today };
  }
  return { from: `${today.slice(0, 7)}-01`, to: today };
}

const CATEGORY_LABELS = {
  rent: 'Rent',
  salaries: 'Salaries',
  electricity: 'Electricity & utilities',
  maintenance: 'Maintenance',
  equipment: 'Equipment',
  marketing: 'Marketing',
  supplies: 'Supplies',
  other: 'Other',
};

export default function Reports() {
  const { can, user } = useAuth();
  const toast = useToast();
  const isOwner = user.role === 'owner';
  const [preset, setPreset] = useState('month');
  const [range, setRange] = useState(presetRange('month'));
  const [data, setData] = useState(null);
  const [expenses, setExpenses] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [expenseOpen, setExpenseOpen] = useState(false);
  const [voiding, setVoiding] = useState(null);
  const [busy, setBusy] = useState(false);

  const query = `from=${range.from}&to=${range.to}`;
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [summary, list] = await Promise.all([
        api.get(`/reports/finance?${query}`),
        can('payments') ? api.get(`/expenses?${query}`) : Promise.resolve({ data: null }),
      ]);
      setData(summary.data);
      setExpenses(list.data);
    } catch (e) {
      setError(e.response?.data?.message || 'Could not load the finance report');
    } finally {
      setLoading(false);
    }
  }, [query, can]);

  useEffect(() => {
    load();
  }, [load]);

  const download = async (path, name) => {
    try {
      await downloadCsv(path, name);
    } catch (e) {
      toast.error(e.response?.status === 403 ? 'You do not have permission for this export' : 'Export failed');
    }
  };

  const saveExpense = async (event) => {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget).entries());
    setBusy(true);
    try {
      await api.post('/expenses', { ...form, amountPkr: Number(form.amountPkr) });
      toast.success('Expense recorded');
      setExpenseOpen(false);
      load();
    } catch (e) {
      toast.error(e.response?.data?.message || 'Could not save the expense');
    } finally {
      setBusy(false);
    }
  };

  const voidExpense = async ({ reason }) => {
    setBusy(true);
    try {
      await api.post(`/expenses/${voiding._id}/void`, { reason });
      toast.success('Expense voided (kept in history)');
      setVoiding(null);
      load();
    } catch (e) {
      toast.error(e.response?.data?.message || 'Could not void the expense');
    } finally {
      setBusy(false);
    }
  };

  const groups = data?.byGroup || {};
  return (
    <div>
      <PageHeader
        title="Finance & Reports"
        subtitle="Collections, POS sales, expenses and exports — calculated from your records."
        actions={
          <div className="flex flex-wrap items-end gap-2">
            <Select
              id="range-preset"
              aria-label="Period"
              value={preset}
              onChange={(e) => {
                setPreset(e.target.value);
                if (e.target.value !== 'custom') setRange(presetRange(e.target.value));
              }}
            >
              <option value="today">Today</option>
              <option value="month">This month</option>
              <option value="last-month">Last month</option>
              <option value="last-30">Last 30 days</option>
              <option value="custom">Custom range</option>
            </Select>
            {preset === 'custom' && (
              <>
                <Input id="from" type="date" aria-label="From" value={range.from} max={range.to} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
                <Input id="to" type="date" aria-label="To" value={range.to} min={range.from} max={karachiKey()} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
              </>
            )}
          </div>
        }
      />

      {loading && !data && <LoadingState rows={4} />}
      {error && <ErrorState message={error} onRetry={load} />}

      {data && !error && (
        <div className={`space-y-6 transition-opacity ${loading ? 'opacity-60' : ''}`}>
          <p className="text-xs text-slate-500">
            {formatDate(`${data.from}T12:00:00+05:00`)} – {formatDate(`${data.to}T12:00:00+05:00`)} · Pakistan time
          </p>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="Membership collections" value={pkr(data.membership.collected)} hint={`${data.membership.count} payment${data.membership.count === 1 ? '' : 's'}`} icon={Wallet} tone="teal" />
            <StatCard label="POS sales" value={pkr(data.pos.revenue)} hint={`${data.pos.count} sale${data.pos.count === 1 ? '' : 's'} · kept separate`} icon={ShoppingBag} tone="violet" />
            <StatCard label="Expenses" value={pkr(data.expenses.total)} hint={`${data.expenses.count} entr${data.expenses.count === 1 ? 'y' : 'ies'}`} icon={Receipt} tone="amber" />
            <StatCard label="Net (revenue − expenses)" value={pkr(data.net)} hint={`Revenue ${pkr(data.revenue)}`} icon={TrendingUp} tone={data.net < 0 ? 'red' : 'blue'} />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="p-5 lg:col-span-2">
              <h2 className="font-display text-lg text-slate-900 dark:text-white">Daily collections</h2>
              <div className="mt-4 h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.daily.map((d) => ({ ...d, label: d.date.slice(5) }))}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.25)" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} width={60} />
                    <Tooltip formatter={(v) => pkr(v)} contentStyle={{ borderRadius: 12 }} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar dataKey="membership" name="Membership" stackId="r" fill="#0f9d8a" radius={[0, 0, 0, 0]} />
                    <Bar dataKey="pos" name="POS" stackId="r" fill="#8b5cf6" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>
            <Card className="p-5">
              <h2 className="font-display text-lg text-slate-900 dark:text-white">How you were paid</h2>
              <ul className="mt-4 space-y-3 text-sm">
                {[
                  ['Cash', groups.cash, Banknote],
                  ['Bank transfer', groups.bank, Landmark],
                  ['Digital wallets (JazzCash, Easypaisa)', groups.digital, Smartphone],
                  ['Other', groups.other, Wallet],
                ].map(([label, value, Icon]) => (
                  <li key={label} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                      <Icon size={16} aria-hidden="true" /> {label}
                    </span>
                    <span className="whitespace-nowrap font-medium text-slate-900 dark:text-white">{pkr(value || 0)}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-5 space-y-2 border-t border-slate-100 pt-4 text-sm dark:border-slate-800">
                <div className="flex justify-between">
                  <span className="text-slate-500">Outstanding balances</span>
                  <span className="font-medium text-amber-700 dark:text-amber-300">{pkr(data.outstanding.total)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Refunds in period</span>
                  <span className="font-medium">{pkr(data.refunds.total)}</span>
                </div>
              </div>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="p-5 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-lg text-slate-900 dark:text-white">Expenses</h2>
                {can('payments') && (
                  <Button type="button" onClick={() => setExpenseOpen(true)}>
                    <Plus size={16} /> Add expense
                  </Button>
                )}
              </div>
              {!can('payments') && <p className="mt-3 text-sm text-slate-500">Expense details need payments permission.</p>}
              {expenses && expenses.items.length === 0 && (
                <div className="mt-4">
                  <EmptyState title="No expenses in this period" body="Record rent, salaries, bills and purchases to see your real profit." />
                </div>
              )}
              {expenses && expenses.items.length > 0 && (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="py-2 pr-3">Date</th>
                        <th className="py-2 pr-3">Category</th>
                        <th className="py-2 pr-3">Description</th>
                        <th className="py-2 pr-3 text-right">Amount</th>
                        <th className="py-2" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {expenses.items.map((e) => (
                        <tr key={e._id} className={e.voidedAt ? 'text-slate-400 line-through' : ''}>
                          <td className="py-2 pr-3 whitespace-nowrap">{formatDate(e.spentAt)}</td>
                          <td className="py-2 pr-3">{CATEGORY_LABELS[e.category] || e.category}</td>
                          <td className="py-2 pr-3">
                            {e.description || '—'}
                            {e.voidedAt && <span className="ml-2 no-underline"><Badge>Voided: {e.voidReason}</Badge></span>}
                          </td>
                          <td className="py-2 pr-3 text-right font-medium">{pkr(e.amountPkr)}</td>
                          <td className="py-2 text-right">
                            {isOwner && !e.voidedAt && (
                              <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => setVoiding(e)}>
                                Void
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
              <h2 className="font-display text-lg text-slate-900 dark:text-white">By category</h2>
              <ul className="mt-4 space-y-2 text-sm">
                {Object.entries(data.expenses.byCategory)
                  .filter(([, v]) => v > 0)
                  .sort((a, b) => b[1] - a[1])
                  .map(([k, v]) => (
                    <li key={k} className="flex justify-between">
                      <span className="text-slate-600 dark:text-slate-300">{CATEGORY_LABELS[k] || k}</span>
                      <span className="font-medium">{pkr(v)}</span>
                    </li>
                  ))}
                {data.expenses.total === 0 && <li className="text-slate-500">No expenses recorded.</li>}
              </ul>
            </Card>
          </div>

          <Card className="p-5">
            <h2 className="font-display text-lg text-slate-900 dark:text-white">Exports (CSV, opens in Excel)</h2>
            <p className="mt-1 text-sm text-slate-500">Finance, payments and attendance use the period above. Members exports everyone.</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="secondary" type="button" onClick={() => download(`/exports/finance.csv?${query}`, `finance-${range.from}-to-${range.to}.csv`)}>
                <Download size={16} /> Finance summary
              </Button>
              {can('payments') && (
                <Button variant="secondary" type="button" onClick={() => download(`/exports/payments.csv?${query}`, `payments-${range.from}-to-${range.to}.csv`)}>
                  <Download size={16} /> Payments
                </Button>
              )}
              {can('attendance') && (
                <Button variant="secondary" type="button" onClick={() => download(`/exports/attendance.csv?${query}`, `attendance-${range.from}-to-${range.to}.csv`)}>
                  <Download size={16} /> Attendance
                </Button>
              )}
              {can('members') && (
                <Button variant="secondary" type="button" onClick={() => download('/exports/members.csv', `members-${karachiKey()}.csv`)}>
                  <Download size={16} /> Members
                </Button>
              )}
            </div>
            <ul className="mt-4 list-disc space-y-1 pl-5 text-xs text-slate-500">
              {data.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      <Modal open={expenseOpen} title="Add expense" onClose={() => setExpenseOpen(false)}>
        <form onSubmit={saveExpense} className="space-y-4">
          <Select id="exp-category" name="category" label="Category" required defaultValue="rent">
            {(expenses?.categories || Object.keys(CATEGORY_LABELS)).map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c] || c}
              </option>
            ))}
          </Select>
          <Input id="exp-amount" name="amountPkr" type="number" min="1" step="1" max="100000000" label="Amount (PKR)" required />
          <Input id="exp-date" name="spentAt" type="date" label="Date" max={karachiKey()} defaultValue={karachiKey()} required />
          <Select id="exp-method" name="method" label="Paid by" defaultValue="cash">
            {['cash', 'bank_transfer', 'jazzcash', 'easypaisa'].map((m) => (
              <option key={m} value={m}>
                {statusLabel(m)}
              </option>
            ))}
          </Select>
          <Input id="exp-desc" name="description" label="Description (optional)" maxLength={300} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setExpenseOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              Save expense
            </Button>
          </div>
        </form>
      </Modal>

      <ReasonDialog
        open={Boolean(voiding)}
        title="Void expense"
        body={voiding ? `${CATEGORY_LABELS[voiding.category] || voiding.category} · ${pkr(voiding.amountPkr)}. The entry stays in history, marked voided.` : ''}
        confirmLabel="Void expense"
        danger
        busy={busy}
        onClose={() => setVoiding(null)}
        onConfirm={voidExpense}
      />
    </div>
  );
}
