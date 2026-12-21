import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Button, Card, Input } from '../components/ui.jsx';
import AuthBackLink from '../components/AuthBackLink.jsx';

export default function Login() {
  const { user, applyAuth } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [form, setForm] = useState({ email: 'owner@fitzone.demo', password: 'Demo@12345' });
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to="/app" replace />;

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const { data } = await api.post('/auth/login', form);
      applyAuth(data);
      navigate('/app');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Login failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app-themed flex min-h-screen items-center justify-center bg-slate-50 px-4 dark:bg-navy-900">
      <Card className="w-full max-w-md p-8">
        <AuthBackLink className="mb-4" />
        <h1 className="font-display text-2xl">Welcome back</h1>
        <p className="mt-1 text-sm text-slate-500">Sign in to your gym workspace.</p>
        <form className="mt-6 space-y-4" onSubmit={submit}>
          <Input
            id="email"
            label="Email"
            type="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            required
          />
          <Input
            id="password"
            label="Password"
            type="password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            required
          />
          <Button className="w-full" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>
        <p className="mt-4 text-sm text-slate-500">
          New gym?{' '}
          <Link to="/register" className="text-accent">
            Create an account
          </Link>
        </p>
        <p className="mt-3 text-xs text-slate-400">Demo: owner@fitzone.demo / Demo@12345</p>
      </Card>
    </div>
  );
}
