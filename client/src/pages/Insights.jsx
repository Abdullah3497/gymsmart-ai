import { useEffect, useState } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import api from '../api/client.js';
import { Card, PageHeader, pkr } from '../components/ui.jsx';

export default function Insights() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get('/ai/insights')
      .then((r) => setData(r.data))
      .catch((e) => setError(e.response?.data?.message || 'Failed to load insights'));
  }, []);

  if (error) return <p className="text-red-600">{error}</p>;
  if (!data) return <p>Calculating verified metrics…</p>;

  const f = data.facts;
  return (
    <div>
      <PageHeader title="Business insights" subtitle="Numbers are computed on the server. Gemini only comments on those numbers." />
      <div className="grid gap-4 md:grid-cols-4">
        {[
          ['Members', f.totalMembers],
          ['Active', f.active],
          ['Expired', f.expired],
          ['Expiring (7d)', f.expiringSoon],
          ['Month revenue', pkr(f.thisMonthRevenuePkr)],
          ['Outstanding', pkr(f.outstandingPkr)],
          ['Renewal rate', `${f.renewalRatePercent}%`],
          ['Open follow-ups', f.openFollowUps],
        ].map(([l, v]) => (
          <Card key={l} className="p-4">
            <p className="text-xs uppercase text-slate-500">{l}</p>
            <p className="font-display text-2xl">{v}</p>
            <p className="text-[10px] text-slate-400">Factual</p>
          </Card>
        ))}
      </div>
      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <h3 className="mb-3 text-sm font-semibold">Revenue trend</h3>
          <div className="h-56">
            <ResponsiveContainer>
              <AreaChart data={data.revenueTrend}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="month" />
                <YAxis />
                <Tooltip />
                <Area dataKey="revenue" stroke="#0f9d8a" fill="#ccfbf1" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card className="p-5">
          <h3 className="mb-3 text-sm font-semibold">Attendance trend</h3>
          <div className="h-56">
            <ResponsiveContainer>
              <AreaChart data={data.attendanceTrend}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="date" hide />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Area dataKey="count" stroke="#0c1a2e" fill="#e2e8f0" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>
      <Card className="mt-6 p-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-accent">AI-generated recommendations</p>
        {data.geminiError && <p className="mt-2 text-sm text-amber-700">{data.geminiError}</p>}
        {data.recommendations?.summary && <p className="mt-3 text-slate-700 dark:text-slate-200">{data.recommendations.summary}</p>}
        <ul className="mt-4 list-disc space-y-2 pl-5 text-sm">
          {(data.recommendations?.recommendations || []).map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
