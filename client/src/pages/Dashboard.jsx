import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import api from '../api/client.js';
import {
  Badge,
  Button,
  Card,
  PageHeader,
  Skeleton,
  formatDate,
  pkr,
  StatusBadge,
} from '../components/ui.jsx';
import { useAuth } from '../context/AuthContext.jsx';

const COLORS = ['#0f9d8a', '#c2410c', '#64748b'];

export default function Dashboard() {
  const { can } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get('/dashboard')
      .then((r) => setData(r.data))
      .catch((e) => setError(e.response?.data?.message || 'Could not load dashboard'));
  }, []);

  if (error) return <p className="text-red-600">{error}</p>;
  if (!data) {
    return (
      <div className="grid gap-4 md:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-28" />
        ))}
      </div>
    );
  }

  const s = data.stats;
  const cards = [
    { label: 'Total members', value: s.totalMembers },
    { label: 'Active memberships', value: s.activeMemberships },
    { label: 'Expired', value: s.expiredMemberships },
    { label: 'Expiring soon', value: s.expiringSoon },
    { label: "Today's attendance", value: s.todaysAttendance },
    { label: 'Monthly collected', value: pkr(s.monthlyCollected), hide: !data.canFinance },
    { label: 'Pending payments', value: pkr(s.pendingOutstanding), hide: !data.canFinance },
    { label: 'Open follow-ups', value: s.followUpsNeeded },
  ].filter((c) => !c.hide);

  return (
    <div>
      <PageHeader
        title="Overview"
        subtitle="Live figures from your gym database"
        actions={
          <div className="flex flex-wrap gap-2">
            {can('members') && (
              <Link to="/app/members">
                <Button>Add member</Button>
              </Link>
            )}
            {can('attendance') && (
              <Link to="/app/attendance">
                <Button variant="secondary">Check in</Button>
              </Link>
            )}
          </div>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((c) => (
          <Card key={c.label} className="p-5">
            <p className="text-xs uppercase tracking-wide text-slate-500">{c.label}</p>
            <p className="mt-2 font-display text-2xl text-slate-900 dark:text-white">{c.value}</p>
          </Card>
        ))}
      </div>

      {data.trainerStats && (
        <Card className="mt-4 p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Trainers</h3>
            <Link to="/app/trainers" className="text-sm text-accent hover:underline">Open trainers</Link>
          </div>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
            {[
              ['Active trainers', `${data.trainerStats.activeTrainers} of ${data.trainerStats.totalTrainers}`],
              ['Members with a trainer', data.trainerStats.membersWithTrainer],
              ["Today's sessions", data.trainerStats.todaySessions.total - data.trainerStats.todaySessions.cancelled],
              ['Completed today', data.trainerStats.todaySessions.completed],
              ['Missed / cancelled today', `${data.trainerStats.todaySessions.missed} / ${data.trainerStats.todaySessions.cancelled}`],
              ['Trainers checked in', data.trainerStats.checkedInToday],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs uppercase tracking-wide text-slate-500">{label}</dt>
                <dd className="mt-1 font-display text-xl text-slate-900 dark:text-white">{value}</dd>
              </div>
            ))}
          </dl>
        </Card>
      )}

      <div className="mt-6 grid gap-4 xl:grid-cols-3">
        {data.canFinance && (
          <Card className="p-5 xl:col-span-2">
            <h3 className="mb-4 text-sm font-semibold">Monthly revenue (PKR)</h3>
            <div className="h-64">
              <ResponsiveContainer>
                <AreaChart data={data.revenueChart}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="month" />
                  <YAxis />
                  <Tooltip />
                  <Area type="monotone" dataKey="revenue" stroke="#0f9d8a" fill="#99f6e4" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </Card>
        )}
        <Card className="p-5">
          <h3 className="mb-4 text-sm font-semibold">Membership status</h3>
          <div className="h-64">
            <ResponsiveContainer>
              <PieChart>
                <Pie data={data.membershipDistribution} dataKey="value" nameKey="name" innerRadius={50} outerRadius={80}>
                  {data.membershipDistribution.map((_, i) => (
                    <Cell key={i} fill={COLORS[i % COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card className="p-5 xl:col-span-2">
          <h3 className="mb-4 text-sm font-semibold">Weekly attendance</h3>
          <div className="h-64">
            <ResponsiveContainer>
              <BarChart data={data.attendanceChart}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="day" />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="count" fill="#0f9d8a" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card className="p-5">
          <h3 className="mb-4 text-sm font-semibold">Recent registrations</h3>
          <ul className="space-y-3 text-sm">
            {data.recentMembers.map((m) => (
              <li key={m._id} className="flex justify-between">
                <span>{m.fullName}</span>
                <StatusBadge status={m.membershipStatus} />
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card className="overflow-hidden">
          <div className="border-b border-slate-100 px-5 py-3 text-sm font-semibold dark:border-slate-800">
            Upcoming renewals
          </div>
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="px-5 py-2">Member</th>
                <th>Plan</th>
                <th>Expiry</th>
              </tr>
            </thead>
            <tbody>
              {data.upcomingRenewals.map((m) => (
                <tr key={m._id} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="px-5 py-2">{m.fullName}</td>
                  <td>{m.currentPlan?.name || '—'}</td>
                  <td>{formatDate(m.membershipExpiryDate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card className="p-5">
          <h3 className="mb-4 text-sm font-semibold">Recent activity</h3>
          <ul className="space-y-3 text-sm">
            {data.recentActivity.map((a) => (
              <li key={a._id}>
                <p className="font-medium">{a.action}</p>
                <p className="text-xs text-slate-500">
                  {a.user?.name || 'System'} · {formatDate(a.createdAt)}
                </p>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
