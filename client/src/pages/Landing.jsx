import { Link } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  Bot,
  CalendarCheck,
  Check,
  CreditCard,
  Shield,
  Users,
  Wallet,
} from 'lucide-react';
const features = [
  { icon: Users, title: 'Member records', body: 'Replace registers and spreadsheets with searchable member profiles.' },
  { icon: CalendarCheck, title: 'Attendance', body: 'Daily check-in with duplicate prevention and weekly trends.' },
  { icon: Wallet, title: 'Payments in PKR', body: 'Record cash, bank, JazzCash, and Easypaisa without a payment gateway.' },
  { icon: Bell, title: 'Renewal radar', body: 'See who expires in 7 days, 3 days, today — or already lapsed.' },
];

const aiFeatures = [
  'Personalized renewal drafts in English or Roman Urdu',
  'Owner review, edit, and approve before anything is sent',
  'Ask live questions against your gym’s verified numbers',
  'Business insights built from database metrics, not guesses',
];

const faqs = [
  {
    q: 'Do I need to connect WhatsApp?',
    a: 'No. The MVP generates messages for you to copy. WhatsApp and email automation are planned later.',
  },
  {
    q: 'Can staff see my revenue?',
    a: 'Only if you grant payments or reports permission. Owners control staff access.',
  },
  {
    q: 'Is this only for Pakistan?',
    a: 'It is designed for independent Pakistani gyms: PKR, JazzCash, Easypaisa, and Roman Urdu reminders.',
  },
  {
    q: 'What if I do not have a Gemini API key?',
    a: 'Member, attendance, payment, and expiry tools still work. AI screens show a configuration message.',
  },
];

export default function Landing() {
  return (
    <div className="min-h-screen bg-[#f6f4ef] text-slate-900">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-4 py-5">
        <div className="flex items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-navy-800 text-sm font-bold text-white">
            GS
          </div>
          <span className="font-semibold">GymSmart AI</span>
        </div>
        <nav className="hidden items-center gap-6 text-sm md:flex">
          <a href="#features">Product</a>
          <a href="#pricing">Pricing</a>
          <a href="#faq">FAQ</a>
          <Link to="/gyms">Gym Storefronts</Link>
          <Link to="/portal/login">Member Portal</Link>
        </nav>
        <div className="flex gap-2">
          <Link to="/portal/login" className="hidden rounded-xl border border-slate-300 px-3 py-2 text-sm font-medium sm:inline-flex">
            Member Portal
          </Link>
          <Link to="/login" className="rounded-xl px-4 py-2 text-sm font-medium">
            Log in
          </Link>
          <Link to="/register" className="rounded-xl bg-navy-800 px-4 py-2 text-sm font-medium text-white">
            Start free
          </Link>
        </div>
      </header>
      <nav aria-label="Site sections" className="mx-auto flex max-w-6xl gap-2 overflow-x-auto px-4 pb-3 text-sm md:hidden">
        <a href="#features" className="shrink-0 rounded-full border border-slate-300 bg-white/70 px-3 py-1.5 font-medium text-slate-700">Product</a>
        <a href="#pricing" className="shrink-0 rounded-full border border-slate-300 bg-white/70 px-3 py-1.5 font-medium text-slate-700">Pricing</a>
        <a href="#faq" className="shrink-0 rounded-full border border-slate-300 bg-white/70 px-3 py-1.5 font-medium text-slate-700">FAQ</a>
        <Link to="/gyms" className="shrink-0 rounded-full border border-slate-300 bg-white/70 px-3 py-1.5 font-medium text-slate-700">Gym Storefronts</Link>
        <Link to="/portal/login" className="shrink-0 rounded-full border border-slate-300 bg-white/70 px-3 py-1.5 font-medium text-slate-700">Member Portal</Link>
      </nav>

      <section className="mx-auto grid max-w-6xl items-center gap-12 px-4 py-12 md:grid-cols-2 md:py-20">
        <div>
          <p className="text-sm font-medium uppercase tracking-[0.2em] text-accent-dark">For independent gyms</p>
          <h1 className="mt-3 font-display text-4xl leading-tight md:text-5xl">
            Manage smarter.
            <br />
            Retain better.
          </h1>
          <p className="mt-5 max-w-md text-lg text-slate-600">
            GymSmart AI brings members, attendance, plans, payments, and renewals into one place — built for small gyms
            still running on paper or Excel.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link to="/register" className="rounded-xl bg-accent px-5 py-3 text-sm font-semibold text-white">
              Create your gym workspace
            </Link>
            <Link to="/gyms" className="rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold">
              Explore public storefronts
            </Link>
            <Link to="/login" className="rounded-xl border border-slate-300 px-5 py-3 text-sm font-semibold">
              Staff / Owner login
            </Link>
          </div>
        </div>
        <div className="rounded-3xl border border-slate-200 bg-white p-4 shadow-card">
          <div className="rounded-2xl bg-navy-800 p-4 text-white">
            <p className="text-xs uppercase tracking-widest text-teal-200">Dashboard preview</p>
            <p className="mt-2 font-display text-3xl">PKR 86,500</p>
            <p className="text-sm text-slate-300">Collected this month · live from MongoDB</p>
            <div className="mt-6 grid grid-cols-3 gap-2 text-center text-xs">
              {['142 members', '18 expiring', '31 in today'].map((s) => (
                <div key={s} className="rounded-xl bg-white/10 px-2 py-3">
                  {s}
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="bg-white py-16">
        <div className="mx-auto max-w-6xl px-4">
          <h2 className="font-display text-3xl">The problem is not effort. It is fragmentation.</h2>
          <p className="mt-3 max-w-2xl text-slate-600">
            Attendance on a register, dues in Excel, reminders from memory. Members lapse quietly. GymSmart AI keeps
            operations and retention in one authenticated workspace, isolated per gym.
          </p>
        </div>
      </section>

      <section id="features" className="mx-auto max-w-6xl px-4 py-16">
        <h2 className="font-display text-3xl">Core operations</h2>
        <div className="mt-8 grid gap-4 md:grid-cols-2">
          {features.map((f) => (
            <div key={f.title} className="rounded-2xl border border-slate-200 bg-white p-6">
              <f.icon className="text-accent" />
              <h3 className="mt-3 font-semibold">{f.title}</h3>
              <p className="mt-1 text-sm text-slate-600">{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="bg-navy-800 py-16 text-white">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 md:grid-cols-2">
          <div>
            <h2 className="font-display text-3xl">AI that drafts. You decide.</h2>
            <p className="mt-3 text-slate-300">
              Expiry is calculated on the server. Gemini only writes reminders and explains verified statistics. Nothing
              is sent without owner approval.
            </p>
          </div>
          <ul className="space-y-3">
            {aiFeatures.map((item) => (
              <li key={item} className="flex gap-3 text-sm text-slate-100">
                <Bot className="mt-0.5 shrink-0 text-accent-light" size={18} />
                {item}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-16">
        <h2 className="font-display text-3xl">How it works</h2>
        <div className="mt-8 grid gap-4 md:grid-cols-4">
          {['Register your gym', 'Add plans & members', 'Track visits & dues', 'Renew with AI drafts'].map((step, i) => (
            <div key={step} className="rounded-2xl bg-white p-5 shadow-card">
              <p className="text-sm text-accent">0{i + 1}</p>
              <p className="mt-2 font-medium">{step}</p>
            </div>
          ))}
        </div>
      </section>

      <section id="pricing" className="bg-white py-16">
        <div className="mx-auto max-w-6xl px-4">
          <h2 className="font-display text-3xl">Simple PKR pricing</h2>
          <p className="mt-2 text-sm text-slate-500">Illustrative. No payment processing in this MVP.</p>
          <div className="mt-8 grid gap-6 md:grid-cols-2">
            <div className="rounded-2xl border border-slate-200 p-8">
              <h3 className="text-lg font-semibold">Starter</h3>
              <p className="mt-2 font-display text-4xl">PKR 1,500</p>
              <p className="text-sm text-slate-500">per month</p>
              <ul className="mt-6 space-y-2 text-sm">
                {['Member management', 'Attendance tracking', 'Membership plans', 'Payment records', 'Renewal alerts'].map(
                  (x) => (
                    <li key={x} className="flex gap-2">
                      <Check size={16} className="text-accent" /> {x}
                    </li>
                  )
                )}
              </ul>
            </div>
            <div className="rounded-2xl bg-navy-800 p-8 text-white">
              <h3 className="text-lg font-semibold">Pro</h3>
              <p className="mt-2 font-display text-4xl">PKR 3,000</p>
              <p className="text-sm text-slate-300">per month</p>
              <ul className="mt-6 space-y-2 text-sm">
                {[
                  'Everything in Starter',
                  'AI Gym Assistant',
                  'AI renewal follow-ups',
                  'AI Business Insights',
                  'Multiple staff accounts',
                ].map((x) => (
                  <li key={x} className="flex gap-2">
                    <Check size={16} className="text-accent-light" /> {x}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </section>

      <section id="faq" className="mx-auto max-w-6xl px-4 py-16">
        <h2 className="font-display text-3xl">Frequently asked questions</h2>
        <div className="mt-8 space-y-4">
          {faqs.map((f) => (
            <details key={f.q} className="rounded-2xl bg-white p-5 shadow-card">
              <summary className="cursor-pointer font-medium">{f.q}</summary>
              <p className="mt-2 text-sm text-slate-600">{f.a}</p>
            </details>
          ))}
        </div>
      </section>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-10 text-sm text-slate-500 md:flex-row md:justify-between">
          <p>GymSmart AI · university Web Technologies project styled as commercial SaaS.</p>
          <div className="flex gap-4">
            <span className="inline-flex items-center gap-1">
              <Shield size={14} /> JWT + bcrypt
            </span>
            <span className="inline-flex items-center gap-1">
              <CreditCard size={14} /> PKR records
            </span>
            <span className="inline-flex items-center gap-1">
              <BarChart3 size={14} /> Live stats
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}
