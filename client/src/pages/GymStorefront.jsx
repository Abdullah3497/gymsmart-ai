import { useEffect, useState } from 'react';
import { useFavicon } from '../hooks/useFavicon.js';
import { Link, useParams } from 'react-router-dom';
import {
  Check,
  Clock,
  Dumbbell,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import api from '../api/client.js';
import { Button, Input, Select, Textarea, pkr } from '../components/ui.jsx';
import PublicChatbot from '../components/PublicChatbot.jsx';

export default function GymStorefront() {
  const { slug } = useParams();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  useFavicon(data?.gym?.logoUrl);
  const [error, setError] = useState('');
  const [inquiry, setInquiry] = useState({
    name: '',
    phone: '',
    email: '',
    interestedPlan: '',
    message: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState('');

  useEffect(() => {
    setLoading(true);
    setError('');
    api
      .get(`/public/gyms/${encodeURIComponent(slug)}`)
      .then(({ data: res }) => {
        setData(res);
      })
      .catch((err) => setError(err.response?.data?.message || 'Gym storefront could not be found'))
      .finally(() => setLoading(false));
  }, [slug]);

  async function handleSubmit(e) {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError('');
    try {
      await api.post(`/public/gyms/${encodeURIComponent(slug)}/inquiries`, {
        ...inquiry,
        interestedPlan: inquiry.interestedPlan || undefined,
      });
      setSubmitted(true);
      setInquiry({ name: '', phone: '', email: '', interestedPlan: '', message: '' });
    } catch (err) {
      setSubmitError(err.response?.data?.message || 'Could not submit your inquiry');
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f6f4ef] text-slate-600">
        Loading gym storefront…
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#f6f4ef] px-4 text-center">
        <h1 className="font-display text-3xl text-slate-900">Storefront unavailable</h1>
        <p className="mt-2 text-sm text-slate-600">{error || 'This gym page could not be loaded.'}</p>
        <div className="mt-6 flex gap-3">
          <Link to="/gyms" className="rounded-xl bg-navy-800 px-4 py-2.5 text-sm font-medium text-white">
            Browse all gyms
          </Link>
          <Link to="/" className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-medium">
            Go home
          </Link>
        </div>
      </div>
    );
  }

  const { gym, plans, trainers = [] } = data;
  const whatsappUrl = gym.whatsappDigits
    ? `https://wa.me/${gym.whatsappDigits}?text=${encodeURIComponent(
        `Assalam-o-Alaikum ${gym.name}, I would like to know more about membership plans.`
      )}`
    : null;

  return (
    <div className="min-h-screen bg-[#f6f4ef] text-slate-900">
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-[#f6f4ef]/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4">
          <div className="flex items-center gap-3">
            {gym.logoUrl ? (
              <img src={gym.logoUrl} alt={gym.name} className="h-10 w-10 rounded-xl object-cover" />
            ) : (
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-navy-800 text-sm font-bold text-white">
                {gym.name.slice(0, 2).toUpperCase()}
              </div>
            )}
            <div>
              <p className="font-semibold leading-tight">{gym.name}</p>
              {gym.city && <p className="text-xs text-slate-500">{gym.city}</p>}
            </div>
          </div>

          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-700 md:flex">
            <a href="#plans" className="hover:text-accent-dark">Plans</a>
            {trainers.length > 0 && <a href="#trainers" className="hover:text-accent-dark">Trainers</a>}
            <a href="#facilities" className="hover:text-accent-dark">Facilities</a>
            <a href="#contact" className="hover:text-accent-dark">Contact</a>
          </nav>

          <div className="flex items-center gap-2">
            <Link
              to={`/portal/login?gym=${encodeURIComponent(gym.slug)}`}
              className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium hover:bg-slate-50"
            >
              Member Login
            </Link>
            <Link
              to="/login"
              className="hidden rounded-xl bg-navy-800 px-3.5 py-2 text-sm font-medium text-white sm:inline-flex"
            >
              Staff Login
            </Link>
          </div>
        </div>
        <nav aria-label="Page sections" className="mx-auto flex max-w-6xl gap-2 overflow-x-auto px-4 pb-3 text-sm md:hidden">
          <a href="#plans" className="shrink-0 rounded-full border border-slate-300 bg-white/70 px-3 py-1.5 font-medium text-slate-700">Plans</a>
          {trainers.length > 0 && (
            <a href="#trainers" className="shrink-0 rounded-full border border-slate-300 bg-white/70 px-3 py-1.5 font-medium text-slate-700">Trainers</a>
          )}
          <a href="#facilities" className="shrink-0 rounded-full border border-slate-300 bg-white/70 px-3 py-1.5 font-medium text-slate-700">Facilities</a>
          <a href="#contact" className="shrink-0 rounded-full border border-slate-300 bg-white/70 px-3 py-1.5 font-medium text-slate-700">Contact</a>
          <Link to="/login" className="shrink-0 rounded-full border border-slate-300 bg-white/70 px-3 py-1.5 font-medium text-slate-700 sm:hidden">Staff Login</Link>
        </nav>
      </header>

      <section className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-12 md:grid-cols-12 md:py-20">
        <div className="md:col-span-7">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-teal-100 px-3 py-1 text-xs font-semibold text-teal-900">
            <Dumbbell size={14} /> {gym.city || 'Pakistan'} Fitness Community
          </span>
          <h1 className="mt-4 font-display text-4xl leading-tight text-slate-900 md:text-5xl">
            {gym.name}
          </h1>
          <p className="mt-3 text-lg font-medium text-accent-dark">
            {gym.tagline || 'Explore memberships and gym information.'}
          </p>
          {gym.description && (
            <p className="mt-4 max-w-2xl text-base leading-relaxed text-slate-600">{gym.description}</p>
          )}
          <div className="mt-8 flex flex-wrap gap-3">
            <a
              href="#contact"
              className="inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-3 text-sm font-semibold text-white hover:bg-accent-dark"
            >
              Join or Request Info
            </a>
            {whatsappUrl && (
              <a
                href={whatsappUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-xl border border-emerald-600 bg-emerald-600 px-5 py-3 text-sm font-semibold text-white hover:bg-emerald-700"
              >
                <MessageCircle size={18} /> WhatsApp Us
              </a>
            )}
            <Link
              to={`/portal/login?gym=${encodeURIComponent(gym.slug)}`}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-50"
            >
              <UserCheck size={18} /> Existing Member Portal
            </Link>
          </div>
        </div>

        <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-card md:col-span-5">
          <h2 className="font-display text-xl text-slate-900">Club Information</h2>
          <dl className="mt-4 space-y-4 text-sm">
            {gym.address && (
              <div className="flex items-start gap-3">
                <MapPin size={18} className="mt-0.5 shrink-0 text-accent" />
                <div>
                  <dt className="font-medium text-slate-800">Location</dt>
                  <dd className="text-slate-600">{gym.address}{gym.city ? `, ${gym.city}` : ''}</dd>
                </div>
              </div>
            )}
            {gym.openingHours && (
              <div className="flex items-start gap-3">
                <Clock size={18} className="mt-0.5 shrink-0 text-accent" />
                <div>
                  <dt className="font-medium text-slate-800">Opening Hours</dt>
                  <dd className="text-slate-600">{gym.openingHours}</dd>
                </div>
              </div>
            )}
            {gym.phone && (
              <div className="flex items-start gap-3">
                <Phone size={18} className="mt-0.5 shrink-0 text-accent" />
                <div>
                  <dt className="font-medium text-slate-800">Phone</dt>
                  <dd className="text-slate-600">{gym.phone}</dd>
                </div>
              </div>
            )}
            {gym.email && (
              <div className="flex items-start gap-3">
                <Mail size={18} className="mt-0.5 shrink-0 text-accent" />
                <div>
                  <dt className="font-medium text-slate-800">Email</dt>
                  <dd className="text-slate-600">{gym.email}</dd>
                </div>
              </div>
            )}
          </dl>
        </div>
      </section>

      <section id="plans" className="scroll-mt-32 bg-white py-16">
        <div className="mx-auto max-w-6xl px-4">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent-dark">Membership Plans</p>
          <h2 className="mt-2 font-display text-3xl text-slate-900">Transparent Pricing in PKR</h2>
          {plans.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">Contact reception for current membership packages.</p>
          ) : (
            <div className="mt-8 grid gap-6 md:grid-cols-3">
              {plans.map((plan, idx) => (
                <div
                  key={plan._id}
                  className={`flex flex-col justify-between rounded-2xl border p-6 ${
                    idx === 1 ? 'border-navy-800 bg-navy-800 text-white' : 'border-slate-200 bg-slate-50/70'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <h3 className="text-lg font-semibold">{plan.name}</h3>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          idx === 1 ? 'bg-white/15 text-teal-100' : 'bg-teal-100 text-teal-900'
                        }`}
                      >
                        {plan.durationDays} days
                      </span>
                    </div>
                    <p className="mt-3 font-display text-3xl">{pkr(plan.pricePkr)}</p>
                    {plan.description && (
                      <p className={`mt-2 text-sm ${idx === 1 ? 'text-slate-300' : 'text-slate-600'}`}>
                        {plan.description}
                      </p>
                    )}
                    {plan.benefits?.length > 0 && (
                      <ul className="mt-5 space-y-2 text-sm">
                        {plan.benefits.map((b) => (
                          <li key={b} className="flex items-start gap-2">
                            <Check size={16} className={`mt-0.5 shrink-0 ${idx === 1 ? 'text-accent-light' : 'text-accent'}`} />
                            <span>{b}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <a
                    href="#contact"
                    onClick={() => setInquiry((cur) => ({ ...cur, interestedPlan: plan._id }))}
                    className={`mt-6 inline-flex items-center justify-center rounded-xl px-4 py-2.5 text-sm font-semibold transition ${
                      idx === 1
                        ? 'bg-accent text-white hover:bg-accent-dark'
                        : 'bg-navy-800 text-white hover:bg-slate-800'
                    }`}
                  >
                    Inquire about {plan.name}
                  </a>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {trainers.length > 0 && (
        <section id="trainers" className="scroll-mt-32 mx-auto max-w-6xl px-4 py-16">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent-dark">Our Trainers</p>
          <h2 className="mt-2 font-display text-3xl text-slate-900">Train With Our Coaches</h2>
          <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {trainers.map((t) => (
              <article key={t._id} className="rounded-2xl border border-slate-200 bg-white p-6">
                <div className="flex items-center gap-4">
                  {t.photoUrl ? (
                    <img src={t.photoUrl} alt={t.name} className="h-16 w-16 shrink-0 rounded-full object-cover" />
                  ) : (
                    <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-teal-100 text-teal-900">
                      <Dumbbell size={24} aria-hidden="true" />
                    </span>
                  )}
                  <div>
                    <h3 className="text-lg font-semibold text-slate-900">{t.name}</h3>
                    {t.specialization && <p className="text-sm text-accent-dark">{t.specialization}</p>}
                    {t.experienceYears > 0 && (
                      <p className="text-xs text-slate-500">{t.experienceYears} year{t.experienceYears === 1 ? '' : 's'} experience</p>
                    )}
                  </div>
                </div>
                {t.qualifications && <p className="mt-4 text-sm text-slate-600">{t.qualifications}</p>}
                {t.bio && <p className="mt-2 text-sm text-slate-500">{t.bio}</p>}
              </article>
            ))}
          </div>
        </section>
      )}

      <section id="facilities" className="scroll-mt-32 mx-auto max-w-6xl px-4 py-16">
        <div className="grid gap-10 lg:grid-cols-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent-dark">Facilities</p>
            <h2 className="mt-2 font-display text-3xl text-slate-900">Built for Daily Training</h2>
            <div className="mt-6 grid gap-3 sm:grid-cols-2">
              {gym.facilities?.length ? gym.facilities.map((facility) => (
                <div key={facility} className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4">
                  <ShieldCheck size={18} className="shrink-0 text-accent" />
                  <span className="text-sm font-medium">{facility}</span>
                </div>
              )) : (
                <p className="text-sm text-slate-500 sm:col-span-2">Facility details have not been published.</p>
              )}
            </div>
          </div>

          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent-dark">Services</p>
            <h2 className="mt-2 font-display text-3xl text-slate-900">Programs & Support</h2>
            <div className="mt-6 space-y-3">
              {gym.services?.length ? gym.services.map((svc) => (
                <div key={svc.title} className="rounded-2xl border border-slate-200 bg-white p-5">
                  <h3 className="flex items-center gap-2 font-semibold text-slate-900">
                    <Sparkles size={16} className="text-accent" /> {svc.title}
                  </h3>
                  {svc.description && <p className="mt-1 text-sm text-slate-600">{svc.description}</p>}
                </div>
              )) : (
                <p className="text-sm text-slate-500">Additional services have not been published.</p>
              )}
            </div>
          </div>
        </div>
      </section>

      <section id="contact" className="scroll-mt-32 bg-white py-16">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 md:grid-cols-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent-dark">Get in touch</p>
            <h2 className="mt-2 font-display text-3xl text-slate-900">Book a Visit or Ask a Question</h2>
            <p className="mt-3 text-sm text-slate-600">
              Leave your details and our gym team will reach out with membership options and timings.
            </p>
            <div className="mt-6 space-y-3 rounded-2xl bg-slate-50 p-5 text-sm">
              <p><strong>Gym:</strong> {gym.name}</p>
              {gym.address && <p><strong>Address:</strong> {gym.address}{gym.city ? `, ${gym.city}` : ''}</p>}
              {gym.phone && <p><strong>Phone:</strong> {gym.phone}</p>}
              {gym.openingHours && <p><strong>Hours:</strong> {gym.openingHours}</p>}
              {whatsappUrl && (
                <a
                  href={whatsappUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
                >
                  <MessageCircle size={16} /> Message on WhatsApp
                </a>
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-[#f6f4ef]/60 p-6">
            {submitted ? (
              <div className="rounded-xl bg-emerald-50 p-6 text-emerald-900">
                <h3 className="font-display text-xl">Inquiry sent!</h3>
                <p className="mt-2 text-sm">
                  Thank you for contacting {gym.name}. Our reception team will follow up with you shortly.
                </p>
                <Button className="mt-4" variant="secondary" onClick={() => setSubmitted(false)}>
                  Send another inquiry
                </Button>
              </div>
            ) : (
              <form className="space-y-4" onSubmit={handleSubmit}>
                <h3 className="font-display text-xl">Contact & Inquiry Form</h3>
                {submitError && (
                  <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{submitError}</p>
                )}
                <Input
                  id="inq-name"
                  label="Full name"
                  value={inquiry.name}
                  onChange={(e) => setInquiry({ ...inquiry, name: e.target.value })}
                  required
                />
                <div className="grid gap-3 sm:grid-cols-2">
                  <Input
                    id="inq-phone"
                    label="Phone / WhatsApp"
                    placeholder="0300-1234567"
                    value={inquiry.phone}
                    onChange={(e) => setInquiry({ ...inquiry, phone: e.target.value })}
                    required
                  />
                  <Input
                    id="inq-email"
                    label="Email (optional)"
                    type="email"
                    value={inquiry.email}
                    onChange={(e) => setInquiry({ ...inquiry, email: e.target.value })}
                  />
                </div>
                {plans.length > 0 && (
                  <Select
                    id="inq-plan"
                    label="Interested plan (optional)"
                    value={inquiry.interestedPlan}
                    onChange={(e) => setInquiry({ ...inquiry, interestedPlan: e.target.value })}
                  >
                    <option value="">General inquiry</option>
                    {plans.map((p) => (
                      <option key={p._id} value={p._id}>
                        {p.name} — {pkr(p.pricePkr)} ({p.durationDays} days)
                      </option>
                    ))}
                  </Select>
                )}
                <Textarea
                  id="inq-msg"
                  label="Message"
                  placeholder="Preferred timing, fitness goals, or questions…"
                  value={inquiry.message}
                  onChange={(e) => setInquiry({ ...inquiry, message: e.target.value })}
                  required
                />
                <Button className="w-full" disabled={submitting}>
                  {submitting ? 'Sending inquiry…' : 'Submit inquiry'}
                </Button>
              </form>
            )}
          </div>
        </div>
      </section>

      <footer className="border-t border-slate-200 bg-[#f6f4ef]">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-8 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between">
          <p>© {new Date().getFullYear()} {gym.name}. Powered by GymSmart AI.</p>
          <div className="flex gap-4">
            <Link to="/gyms" className="hover:text-slate-800">All Gyms</Link>
            <Link to={`/portal/login?gym=${encodeURIComponent(gym.slug)}`} className="hover:text-slate-800">Member Portal</Link>
            <Link to="/login" className="hover:text-slate-800">Staff Login</Link>
          </div>
        </div>
      </footer>
      <PublicChatbot gymSlug={gym.slug} gymName={gym.name} />
    </div>
  );
}
