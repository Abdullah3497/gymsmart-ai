import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Button, Card, Input } from '../components/ui.jsx';
import AuthBackLink from '../components/AuthBackLink.jsx';

export default function Register() {
  const { user, applyAuth } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [form, setForm] = useState({
    gymName: '',
    ownerName: '',
    email: '',
    password: '',
    phone: '',
    city: '',
    address: '',
  });
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to="/app" replace />;

  function set(k, v) {
    setForm((f) => ({ ...f, [k]: v }));
  }

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const { data } = await api.post('/auth/register', form);
      applyAuth(data);
      navigate('/app');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Registration failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app-themed flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10 dark:bg-navy-900">
      <Card className="w-full max-w-xl p-8">
        <AuthBackLink className="mb-4" />
        <h1 className="font-display text-2xl">Register your gym</h1>
        <p className="mt-1 text-sm text-slate-500">Creates an owner account and an isolated gym workspace.</p>
        <form className="mt-6 grid gap-4 sm:grid-cols-2" onSubmit={submit}>
          <Input id="gymName" label="Gym name" value={form.gymName} onChange={(e) => set('gymName', e.target.value)} required />
          <Input id="city" label="City" value={form.city} onChange={(e) => set('city', e.target.value)} />
          <Input id="ownerName" label="Your name" value={form.ownerName} onChange={(e) => set('ownerName', e.target.value)} required />
          <Input id="phone" label="Phone" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
          <Input
            id="email"
            label="Email"
            type="email"
            className="sm:col-span-2"
            value={form.email}
            onChange={(e) => set('email', e.target.value)}
            required
          />
          <div className="sm:col-span-2">
            <Input
              id="address"
              label="Address"
              value={form.address}
              onChange={(e) => set('address', e.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <Input
              id="password"
              label="Password (min 8 characters)"
              type="password"
              value={form.password}
              onChange={(e) => set('password', e.target.value)}
              required
              minLength={8}
            />
          </div>
          <div className="sm:col-span-2">
            <Button className="w-full" disabled={busy}>
              {busy ? 'Creating workspace…' : 'Create gym'}
            </Button>
          </div>
        </form>
        <p className="mt-4 text-sm text-slate-500">
          Already registered?{' '}
          <Link className="text-accent" to="/login">
            Log in
          </Link>
        </p>
      </Card>
    </div>
  );
}
