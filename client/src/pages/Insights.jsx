import { useCallback, useEffect, useState } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertCircle, Calculator, CalendarX, Clock, RefreshCcw, Sparkles, TrendingUp, UserCheck, Users, Wallet } from 'lucide-react';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { Card, ErrorState, LoadingState, PageHeader, StatCard, formatDate, pkr } from '../components/ui.jsx';

function MemberList({ title, icon: Icon, rows, empty, render, tone = 'text-slate-500' }) {
  return (
    <Card className="p-5">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <Icon size={16} className={tone} aria-hidden="true" /> {title}
      </h3>
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">{empty}</p>
      ) : (
        <ul className="mt-3 divide-y divide-slate-100 text-sm dark:divide-slate-800">
          {rows.map((r) => (
            <li key={`${r.code}-${r.name}`} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 truncate">
                {r.name} <span className="text-xs text-slate-400">{r.code}</span>
              </span>
              <span className="shrink-0 text-xs text-slate-500">{render(r)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function Insights() {
  const { can } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    setError('');
    api
      .get('/ai/insights')
      .then((r) => setData(r.data))
      .catch((e) => setError(e.response?.data?.message || 'Failed to load insights'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <LoadingState label="Calculating metrics…" rows={4} />;

  const f = data.facts;
  const r = data.retention || { counts: {}, inactive14: [], inactive7: [], expiring: [], lapsed: [], unpaid: [], actions: [] };
  return (
    <div>
      <PageHeader
        title="Business insights"
        subtitle="Every number here is calculated from your records. Only the last section is written by AI."
        actions={
          <button type="button" onClick={load} disabled={loading} className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-accent disabled:opacity-50">
            <RefreshCcw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Active members" value={f.active} hint={`${f.totalMembers} total (not archived)`} icon={UserCheck} tone="teal" />
        <StatCard label="Expiring in 7 days" value={f.expiringSoon} hint={`${f.expired} expired · ${f.awaitingPayment ?? 0} awaiting payment`} icon={CalendarX} tone="amber" />
        <StatCard label="Inactive 14+ days" value={f.inactive14PlusDays ?? 0} hint={`${f.inactive7To13Days ?? 0} more absent 7–13 days`} icon={Clock} tone="red" />
        <StatCard label="Renewal rate (month)" value={`${f.renewalRatePercent}%`} hint={`${f.renewedThisMonth} renewed vs ${f.expired} expired`} icon={TrendingUp} tone="blue" />
        {can('payments') || can('reports') ? (
          <>
            <StatCard label="Collected this month" value={pkr(f.thisMonthRevenuePkr)} icon={Wallet} tone="violet" />
            <StatCard label="Outstanding" value={pkr(f.outstandingPkr)} hint={`${f.pendingPaymentCount} membership(s)`} icon={AlertCircle} tone="amber" />
          </>
        ) : null}
        <StatCard label="Lapsed in last 30 days" value={f.lapsedLast30Days ?? 0} hint="Win-back candidates" icon={Users} tone="slate" />
        <StatCard label="Reminder drafts to review" value={f.reminderDrafts ?? 0} hint="Approve them in Renewals" icon={Sparkles} tone="teal" to="/app/renewals" />
      </div>

      <Card className="mt-6 border-teal-200 p-6 dark:border-teal-900/60">
        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-teal-700 dark:text-teal-300">
          <Calculator size={14} /> Suggested next steps · calculated from your data (not AI)
        </p>
        {r.actions.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">Nothing needs attention right now.</p>
        ) : (
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm">
            {r.actions.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        )}
      </Card>

      <div className="mt-6 grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <MemberList title="Not visited for 14+ days" icon={Clock} tone="text-red-500" rows={r.inactive14} empty="Every active member visited in the last two weeks." render={(m) => `${m.daysSinceVisit} days${m.lastCheckIn ? '' : ' (never visited)'}`} />
        <MemberList title="Absent 7–13 days" icon={Clock} tone="text-amber-500" rows={r.inactive7} empty="No one in this range." render={(m) => `${m.daysSinceVisit} days`} />
        <MemberList title="Expiring within 7 days" icon={CalendarX} tone="text-amber-500" rows={r.expiring} empty="No memberships expire this week." render={(m) => formatDate(m.expiry)} />
        <MemberList title="Lapsed in the last 30 days" icon={Users} rows={r.lapsed} empty="No recent lapses." render={(m) => `expired ${formatDate(m.expired)}`} />
        {r.unpaid.length > 0 || can('payments') ? (
          <MemberList title="Largest unpaid balances" icon={Wallet} tone="text-violet-500" rows={r.unpaid} empty="No outstanding balances." render={(m) => pkr(m.outstanding)} />
        ) : null}
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <h3 className="mb-3 text-sm font-semibold">Revenue trend (collected per month)</h3>
          <div className="h-56">
            <ResponsiveContainer>
              <AreaChart data={data.revenueTrend}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.25)" />
                <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} width={60} />
                <Tooltip formatter={(v) => pkr(v)} contentStyle={{ borderRadius: 12 }} />
                <Area dataKey="revenue" name="Revenue" stroke="#0f9d8a" fill="#0f9d8a" fillOpacity={0.15} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card className="p-5">
          <h3 className="mb-3 text-sm font-semibold">Check-ins (last 14 days)</h3>
          <div className="h-56">
            <ResponsiveContainer>
              <AreaChart data={data.attendanceTrend.map((d) => ({ ...d, label: d.date.slice(5) }))}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.25)" />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#94a3b8' }} width={30} />
                <Tooltip contentStyle={{ borderRadius: 12 }} />
                <Area dataKey="count" name="Check-ins" stroke="#6366f1" fill="#6366f1" fillOpacity={0.15} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>

      <Card className="mt-6 border-violet-200 p-6 dark:border-violet-900/60">
        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-300">
          <Sparkles size={14} /> AI recommendations (Gemini) · based only on the numbers above
        </p>
        {data.geminiError && <p className="mt-2 text-sm text-amber-700 dark:text-amber-300">{data.geminiError}</p>}
        {data.recommendations?.summary && <p className="mt-3 text-slate-700 dark:text-slate-200">{data.recommendations.summary}</p>}
        <ul className="mt-4 list-disc space-y-2 pl-5 text-sm">
          {(data.recommendations?.recommendations || []).map((rec) => (
            <li key={rec}>{rec}</li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-slate-400">AI suggestions can be wrong. Check them against the calculated figures before acting.</p>
      </Card>
    </div>
  );
}
