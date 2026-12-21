import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import api from '../api/client.js';
import portalApi from '../api/portalClient.js';
import { useToast } from '../context/ToastContext.jsx';
import { Button, Card, Input, Select } from '../components/ui.jsx';
import AuthBackLink from '../components/AuthBackLink.jsx';

export default function PortalLogin() {
  const toast = useToast();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [gyms, setGyms] = useState([]);
  const [form, setForm] = useState({
    gymSlug: searchParams.get('gym') || '',
    identifier: '',
    password: '',
  });
  const [busy, setBusy] = useState(false);

  const alreadySignedIn = Boolean(localStorage.getItem('gs_portal_token'));

  useEffect(() => {
    if (alreadySignedIn) return;
    api
      .get('/public/gyms')
      .then(({ data }) => {
        setGyms(data);
        if (!searchParams.get('gym') && data.length && !data.some((g) => g.slug === form.gymSlug)) {
          setForm((cur) => ({ ...cur, gymSlug: data[0].slug }));
        }
      })
      .catch(() => {});
  }, []);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const { data } = await portalApi.post('/portal/login', form);
      localStorage.setItem('gs_portal_token', data.token);
      toast.success(`Welcome back, ${data.member.fullName}`);
      navigate('/portal');
    } catch (err) {
      const status = err.response?.status;
      const serverMessage = err.response?.data?.message;
      if (status === 401) {
        toast.error('Invalid member credentials. Check the selected gym, Member ID/email/phone, and portal password.');
      } else if (status === 403) {
        toast.error(serverMessage || 'Member portal access is disabled. Ask the gym owner or reception to enable it.');
      } else if (status === 404) {
        toast.error('Gym not found. Select the correct gym or enter a valid gym slug.');
      } else {
        toast.error(serverMessage || 'Could not sign in to member portal');
      }
    } finally {
      setBusy(false);
    }
  }

  // Redirect only after every hook has run, so the hook count never changes between renders.
  if (alreadySignedIn) {
    return <Navigate to="/portal" replace />;
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f6f4ef] px-4 py-10">
      <Card className="w-full max-w-md p-8">
        <AuthBackLink className="mb-4" />
        <div className="mb-6 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-navy-800 text-sm font-bold text-white">
              GS
            </div>
            <span className="font-semibold">GymSmart Member</span>
          </Link>
          <Link to="/gyms" className="text-xs font-medium text-accent-dark hover:underline">
            Browse gyms
          </Link>
        </div>

        <h1 className="font-display text-2xl text-slate-900">Member Portal Login</h1>
        <p className="mt-1 text-sm text-slate-500">
          View your membership expiry, attendance, payments, and submit renewal requests.
        </p>

        <form className="mt-6 space-y-4" onSubmit={submit}>
          {gyms.length > 0 ? (
            <Select
              id="portal-gym"
              label="Your gym"
              value={form.gymSlug}
              onChange={(e) => setForm({ ...form, gymSlug: e.target.value })}
              required
            >
              {gyms.map((g) => (
                <option key={g._id} value={g.slug}>
                  {g.name}{g.city ? ` (${g.city})` : ''}
                </option>
              ))}
            </Select>
          ) : (
            <Input
              id="portal-gym-slug"
              label="Gym code / slug"
              value={form.gymSlug}
              onChange={(e) => setForm({ ...form, gymSlug: e.target.value })}
              required
            />
          )}

          <Input
            id="portal-id"
            label="Member ID, email, or phone"
            placeholder="e.g. GS-0001 or 0301-1111111"
            value={form.identifier}
            onChange={(e) => setForm({ ...form, identifier: e.target.value })}
            required
          />
          <Input
            id="portal-pw"
            label="Portal password"
            type="password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            required
          />

          <Button className="w-full" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in to Member Portal'}
          </Button>
        </form>

        <div className="mt-5 space-y-2 border-t border-slate-100 pt-4 text-xs text-slate-500">
          <p>
            Gym owner or staff?{' '}
            <Link to="/login" className="font-medium text-accent-dark hover:underline">
              Sign in to workspace
            </Link>
          </p>
        </div>
      </Card>
    </div>
  );
}
