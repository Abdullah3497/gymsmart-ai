import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Clock, MapPin, Search, ArrowRight } from 'lucide-react';
import api from '../api/client.js';

export default function PublicGyms() {
  const [gyms, setGyms] = useState([]);
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get('/public/gyms')
      .then(({ data }) => setGyms(data))
      .catch((err) => setError(err.response?.data?.message || 'Could not load gyms'))
      .finally(() => setLoading(false));
  }, []);

  const filtered = gyms.filter((g) => {
    const term = q.trim().toLowerCase();
    if (!term) return true;
    return (
      g.name.toLowerCase().includes(term) ||
      (g.city || '').toLowerCase().includes(term) ||
      (g.address || '').toLowerCase().includes(term)
    );
  });

  return (
    <div className="min-h-screen bg-[#f6f4ef] text-slate-900">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-4 py-5">
        <Link to="/" className="flex items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-navy-800 text-sm font-bold text-white">
            GS
          </div>
          <span className="font-semibold">GymSmart AI</span>
        </Link>
        <div className="flex items-center gap-2">
          <Link to="/portal/login" className="rounded-xl border border-slate-300 px-3.5 py-2 text-sm font-medium hover:bg-white">
            Member Portal
          </Link>
          <Link to="/login" className="rounded-xl bg-navy-800 px-3.5 py-2 text-sm font-medium text-white">
            Staff Login
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-10">
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent-dark">Gym Directory</p>
            <h1 className="mt-2 font-display text-3xl md:text-4xl">Find a Gym Powered by GymSmart</h1>
            <p className="mt-2 text-sm text-slate-600">
              Browse membership plans, facilities, timings, and direct WhatsApp contacts.
            </p>
          </div>
          <label className="relative block w-full md:w-72">
            <Search size={16} className="absolute left-3.5 top-3.5 text-slate-400" />
            <input
              type="text"
              placeholder="Search by gym or city…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-4 text-sm outline-none focus:ring-2 focus:ring-accent/30"
            />
          </label>
        </div>

        {loading ? (
          <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-48 animate-pulse rounded-2xl bg-white/70 p-6" />
            ))}
          </div>
        ) : error ? (
          <div className="mt-8 rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">{error}</div>
        ) : filtered.length === 0 ? (
          <div className="mt-8 rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center">
            <p className="font-medium">No matching gyms found</p>
            <p className="mt-1 text-sm text-slate-500">Try clearing your search filter or register a new gym workspace.</p>
          </div>
        ) : (
          <div className="mt-8 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
            {filtered.map((gym) => (
              <Link
                key={gym._id}
                to={`/gym/${gym.slug}`}
                className="group flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 shadow-card transition hover:-translate-y-0.5 hover:border-accent"
              >
                <div>
                  <div className="flex items-center gap-3">
                    {gym.logoUrl ? (
                      <img src={gym.logoUrl} alt={gym.name} className="h-12 w-12 rounded-xl object-cover" />
                    ) : (
                      <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-navy-800 font-bold text-white">
                        {gym.name.slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div>
                      <h2 className="font-display text-xl text-slate-900 group-hover:text-accent-dark">{gym.name}</h2>
                      {gym.city && (
                        <p className="flex items-center gap-1 text-xs text-slate-500">
                          <MapPin size={12} /> {gym.city}
                        </p>
                      )}
                    </div>
                  </div>
                  {gym.tagline && <p className="mt-4 text-sm text-slate-600">{gym.tagline}</p>}
                  {gym.openingHours && (
                    <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500">
                      <Clock size={12} /> {gym.openingHours}
                    </p>
                  )}
                </div>
                <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-4 text-sm font-medium text-accent-dark">
                  <span>View plans & contact</span>
                  <ArrowRight size={16} />
                </div>
              </Link>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
