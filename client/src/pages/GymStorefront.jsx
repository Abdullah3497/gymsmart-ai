import { useEffect, useState } from 'react';
import { useFavicon } from '../hooks/useFavicon.js';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowRight,
  Award,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Dumbbell,
  Images,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  ShieldCheck,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import api from '../api/client.js';
import { Button, Input, Select, Textarea, pkr } from '../components/ui.jsx';
import PublicChatbot from '../components/PublicChatbot.jsx';

/** Gallery image paths are relative to the API base (e.g. /public/gallery/:id). */
export function galleryImageUrl(image) {
  const base = String(api.defaults.baseURL || '/api').replace(/\/$/, '');
  return `${base}${image.url}`;
}

function SectionHeading({ eyebrow, title, children }) {
  return (
    <div className="max-w-2xl">
      <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent-dark">{eyebrow}</p>
      <h2 className="mt-2 font-display text-3xl text-slate-900 md:text-4xl">{title}</h2>
      {children && <p className="mt-3 text-slate-600">{children}</p>}
    </div>
  );
}

/** Full-screen photo viewer: arrow keys / buttons to move, Escape or the close button to leave. */
function Lightbox({ images, index, onClose, onMove }) {
  useEffect(() => {
    if (index === null) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowRight') onMove(1);
      if (event.key === 'ArrowLeft') onMove(-1);
    };
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [index, onClose, onMove]);
  if (index === null) return null;
  const image = images[index];
  return (
    <div role="dialog" aria-modal="true" aria-label="Photo viewer" className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4" onClick={onClose}>
      <button type="button" aria-label="Close photo" onClick={onClose} className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20">
        <X size={22} />
      </button>
      {images.length > 1 && (
        <>
          <button type="button" aria-label="Previous photo" onClick={(e) => { e.stopPropagation(); onMove(-1); }} className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2.5 text-white hover:bg-white/20 md:left-6">
            <ChevronLeft size={26} />
          </button>
          <button type="button" aria-label="Next photo" onClick={(e) => { e.stopPropagation(); onMove(1); }} className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2.5 text-white hover:bg-white/20 md:right-6">
            <ChevronRight size={26} />
          </button>
        </>
      )}
      <figure className="flex max-h-full max-w-5xl flex-col items-center" onClick={(e) => e.stopPropagation()}>
        <img src={galleryImageUrl(image)} alt={image.caption || 'Gym photo'} className="max-h-[80vh] w-auto rounded-xl object-contain" />
        <figcaption className="mt-3 text-center text-sm text-white/80">
          {image.caption && <span className="font-medium text-white">{image.caption} · </span>}
          {index + 1} / {images.length}
        </figcaption>
      </figure>
    </div>
  );
}

function TrainerPhoto({ trainer }) {
  const [broken, setBroken] = useState(false);
  if (trainer.photoUrl && !broken) {
    return <img src={trainer.photoUrl} alt={trainer.name} onError={() => setBroken(true)} className="h-full w-full object-cover transition duration-500 group-hover:scale-105" />;
  }
  return (
    <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-teal-100 via-teal-50 to-slate-100">
      <span className="font-display text-5xl text-teal-800/70">
        {trainer.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()}
      </span>
    </div>
  );
}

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
  const [viewer, setViewer] = useState(null);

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

  const { gym, plans, trainers = [], gallery = [] } = data;
  const whatsappUrl = gym.whatsappDigits
    ? `https://wa.me/${gym.whatsappDigits}?text=${encodeURIComponent(
        `Assalam-o-Alaikum ${gym.name}, I would like to know more about membership plans.`
      )}`
    : null;
  const portalUrl = `/portal/login?gym=${encodeURIComponent(gym.slug)}`;
  const hero = gallery[0] || null;
  const moveViewer = (step) => setViewer((cur) => (cur === null ? cur : (cur + step + gallery.length) % gallery.length));
  const sections = [
    gallery.length > 0 && ['gallery', 'Gallery'],
    ['plans', 'Plans'],
    trainers.length > 0 && ['trainers', 'Trainers'],
    (gym.facilities?.length > 0 || gym.services?.length > 0) && ['facilities', 'Facilities'],
    ['contact', 'Contact'],
  ].filter(Boolean);
  const infoItems = [
    gym.address && {
      icon: MapPin,
      label: 'Location',
      value: `${gym.address}${gym.city ? `, ${gym.city}` : ''}`,
      extra: {
        label: 'Get directions',
        href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${gym.name}, ${gym.address}${gym.city ? `, ${gym.city}` : ''}`)}`,
      },
    },
    gym.openingHours && { icon: Clock, label: 'Opening hours', value: gym.openingHours },
    gym.phone && { icon: Phone, label: 'Phone', value: gym.phone, href: `tel:${gym.phone.replace(/[^\d+]/g, '')}` },
    gym.email && { icon: Mail, label: 'Email', value: gym.email, href: `mailto:${gym.email}` },
  ].filter(Boolean);

  // Grid shapes that fill their rows for any number of items (Tailwind needs full class names).
  const INFO_COLS = ['', 'lg:grid-cols-1', 'lg:grid-cols-2', 'lg:grid-cols-3', 'lg:grid-cols-4'];
  const GALLERY_COLS = { 1: 'md:grid-cols-1', 2: 'md:grid-cols-2', 3: 'md:grid-cols-3', 4: 'md:grid-cols-4' };
  const bigFirst = gallery.length >= 5 && (gallery.length - 1) % 4 === 0;
  const galleryCols =
    gallery.length <= 4 ? GALLERY_COLS[gallery.length] || 'md:grid-cols-4' : gallery.length % 3 === 0 && !bigFirst ? 'md:grid-cols-3' : 'md:grid-cols-4';

  const ctas = (dark) => (
    <div className="mt-8 flex flex-wrap gap-3">
      <a href="#contact" className="inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-teal-900/20 transition hover:bg-accent-dark">
        Join or request info <ArrowRight size={16} />
      </a>
      {whatsappUrl && (
        <a href={whatsappUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-3 text-sm font-semibold text-white transition hover:bg-emerald-700">
          <MessageCircle size={18} /> WhatsApp us
        </a>
      )}
      <Link
        to={portalUrl}
        className={`inline-flex items-center gap-2 rounded-xl border px-5 py-3 text-sm font-semibold transition ${
          dark ? 'border-white/40 bg-white/10 text-white backdrop-blur hover:bg-white/20' : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
        }`}
      >
        <UserCheck size={18} /> Member portal
      </Link>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#f6f4ef] text-slate-900">
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-[#f6f4ef]/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3.5">
          <a href="#top" className="flex min-w-0 items-center gap-3">
            {gym.logoUrl ? (
              <img src={gym.logoUrl} alt="" className="h-10 w-10 shrink-0 rounded-xl object-cover" />
            ) : (
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-navy-800 text-sm font-bold text-white">
                {gym.name.slice(0, 2).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <p className="truncate font-semibold leading-tight">{gym.name}</p>
              {gym.city && <p className="text-xs text-slate-500">{gym.city}</p>}
            </div>
          </a>
          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-700 md:flex">
            {sections.map(([id, label]) => (
              <a key={id} href={`#${id}`} className="hover:text-accent-dark">{label}</a>
            ))}
          </nav>
          <div className="flex shrink-0 items-center gap-2">
            <Link to={portalUrl} className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium hover:bg-slate-50">
              Member Login
            </Link>
            <Link to="/login" className="hidden rounded-xl bg-navy-800 px-3.5 py-2 text-sm font-medium text-white sm:inline-flex">
              Staff Login
            </Link>
          </div>
        </div>
        <nav aria-label="Page sections" className="mx-auto flex max-w-6xl gap-2 overflow-x-auto px-4 pb-3 text-sm md:hidden">
          {sections.map(([id, label]) => (
            <a key={id} href={`#${id}`} className="shrink-0 rounded-full border border-slate-300 bg-white/70 px-3 py-1.5 font-medium text-slate-700">{label}</a>
          ))}
          <Link to="/login" className="shrink-0 rounded-full border border-slate-300 bg-white/70 px-3 py-1.5 font-medium text-slate-700 sm:hidden">Staff Login</Link>
        </nav>
      </header>

      <main id="top">
        {hero ? (
          <section className="relative isolate overflow-hidden">
            <img src={galleryImageUrl(hero)} alt="" className="absolute inset-0 -z-10 h-full w-full object-cover" />
            <div className="absolute inset-0 -z-10 bg-gradient-to-r from-navy-900/90 via-navy-900/70 to-navy-900/30" />
            <div className="mx-auto max-w-6xl px-4 py-20 md:py-28">
              <div className="max-w-2xl text-white">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold backdrop-blur">
                  <Dumbbell size={14} /> {gym.city || 'Pakistan'} fitness community
                </span>
                <h1 className="mt-4 font-display text-4xl leading-tight md:text-6xl">{gym.name}</h1>
                <p className="mt-3 text-lg font-medium text-teal-200">{gym.tagline || 'Memberships, trainers and gym information.'}</p>
                {gym.description && <p className="mt-4 max-w-xl leading-relaxed text-white/80">{gym.description}</p>}
                {ctas(true)}
              </div>
            </div>
          </section>
        ) : (
          <section className="relative overflow-hidden">
            <div className="pointer-events-none absolute -right-32 -top-32 h-96 w-96 rounded-full bg-teal-200/40 blur-3xl" />
            <div className="pointer-events-none absolute -bottom-40 -left-20 h-80 w-80 rounded-full bg-amber-100/60 blur-3xl" />
            <div className="relative mx-auto max-w-6xl px-4 py-16 md:py-24">
              <div className="max-w-3xl">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-teal-100 px-3 py-1 text-xs font-semibold text-teal-900">
                  <Dumbbell size={14} /> {gym.city || 'Pakistan'} fitness community
                </span>
                <h1 className="mt-4 font-display text-4xl leading-tight text-slate-900 md:text-6xl">{gym.name}</h1>
                <p className="mt-3 text-lg font-medium text-accent-dark">{gym.tagline || 'Memberships, trainers and gym information.'}</p>
                {gym.description && <p className="mt-4 max-w-2xl leading-relaxed text-slate-600">{gym.description}</p>}
                {ctas(false)}
              </div>
            </div>
          </section>
        )}

        {infoItems.length > 0 && (
          <section aria-label="Club information" className="relative z-10 mx-auto -mt-8 max-w-6xl px-4">
            <dl className={`grid gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200 shadow-card sm:grid-cols-2 ${INFO_COLS[infoItems.length]}`}>
              {infoItems.map(({ icon: Icon, label, value, href, extra }) => (
                <div key={label} className="flex items-start gap-3 bg-white p-5 sm:[&:nth-child(odd):last-child]:col-span-2 lg:[&:nth-child(odd):last-child]:col-span-1">
                  <span className="rounded-xl bg-teal-50 p-2 text-accent"><Icon size={18} aria-hidden="true" /></span>
                  <div className="min-w-0">
                    <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
                    <dd className="mt-0.5 break-words text-sm font-medium text-slate-800">
                      {href ? <a href={href} className="hover:text-accent-dark">{value}</a> : value}
                    </dd>
                    {extra && (
                      <a
                        href={extra.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-accent hover:text-accent-dark"
                      >
                        {extra.label} <ArrowRight size={12} aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </dl>
          </section>
        )}

        {gallery.length > 0 && (
          <section id="gallery" className="scroll-mt-32 mx-auto max-w-6xl px-4 py-16">
            <SectionHeading eyebrow="Gallery" title={`Inside ${gym.name}`}>
              A look at the space before you visit.
            </SectionHeading>
            <div className={`mt-8 grid gap-3 ${gallery.length === 1 ? 'auto-rows-[260px] grid-cols-1 md:auto-rows-[420px]' : `auto-rows-[160px] grid-cols-2 md:auto-rows-[220px] ${galleryCols}`}`}>
              {gallery.map((image, index) => (
                <button
                  key={image._id}
                  type="button"
                  onClick={() => setViewer(index)}
                  aria-label={`Open photo${image.caption ? `: ${image.caption}` : ` ${index + 1}`}`}
                  className={`group relative overflow-hidden rounded-2xl bg-slate-200 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent/40 ${
                    index === 0 && bigFirst ? 'col-span-2 row-span-2' : ''
                  }`}
                >
                  <img src={galleryImageUrl(image)} alt={image.caption || `${gym.name} photo ${index + 1}`} loading="lazy" className="h-full w-full object-cover transition duration-500 group-hover:scale-105" />
                  {image.caption && (
                    <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-3 pb-2.5 pt-8 text-left text-sm font-medium text-white">
                      {image.caption}
                    </span>
                  )}
                </button>
              ))}
            </div>
            {gallery.length > 1 && (
              <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500"><Images size={14} /> Tap a photo to view it full size.</p>
            )}
          </section>
        )}

        <section id="plans" className="scroll-mt-32 bg-white py-16">
          <div className="mx-auto max-w-6xl px-4">
            <SectionHeading eyebrow="Membership plans" title="Transparent pricing in PKR" />
            {plans.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">Contact reception for current membership packages.</p>
            ) : (
              <div className="mt-8 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                {plans.map((plan, idx) => {
                  const featured = plans.length > 1 && idx === 1;
                  return (
                    <div
                      key={plan._id}
                      className={`relative flex flex-col justify-between rounded-3xl border p-6 transition hover:-translate-y-1 hover:shadow-xl ${
                        featured ? 'border-navy-800 bg-navy-800 text-white shadow-xl' : 'border-slate-200 bg-slate-50/70'
                      }`}
                    >
                      {featured && (
                        <span className="absolute -top-3 left-6 rounded-full bg-accent px-3 py-1 text-xs font-semibold text-white">Popular</span>
                      )}
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-lg font-semibold">{plan.name}</h3>
                          <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${featured ? 'bg-white/15 text-teal-100' : 'bg-teal-100 text-teal-900'}`}>
                            {plan.durationDays} days
                          </span>
                        </div>
                        <p className="mt-4 font-display text-4xl">{pkr(plan.pricePkr)}</p>
                        {plan.description && <p className={`mt-2 text-sm ${featured ? 'text-slate-300' : 'text-slate-600'}`}>{plan.description}</p>}
                        {plan.benefits?.length > 0 && (
                          <ul className="mt-5 space-y-2 text-sm">
                            {plan.benefits.map((b) => (
                              <li key={b} className="flex items-start gap-2">
                                <Check size={16} className={`mt-0.5 shrink-0 ${featured ? 'text-accent-light' : 'text-accent'}`} />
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
                          featured ? 'bg-accent text-white hover:bg-accent-dark' : 'bg-navy-800 text-white hover:bg-slate-800'
                        }`}
                      >
                        Inquire about {plan.name}
                      </a>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {trainers.length > 0 && (
          <section id="trainers" className="scroll-mt-32 mx-auto max-w-6xl px-4 py-16">
            <SectionHeading eyebrow="Our trainers" title="Train with our coaches">
              Ask reception about personal training with any of our coaches.
            </SectionHeading>
            <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {trainers.map((t) => (
                <article key={t._id} className="group overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-card transition hover:-translate-y-1 hover:shadow-xl">
                  <div className="relative aspect-[4/3] overflow-hidden">
                    <TrainerPhoto trainer={t} />
                    {t.experienceYears > 0 && (
                      <span className="absolute left-3 top-3 inline-flex items-center gap-1 rounded-full bg-white/90 px-2.5 py-1 text-xs font-semibold text-slate-800 backdrop-blur">
                        <Award size={13} className="text-accent" /> {t.experienceYears} yr{t.experienceYears === 1 ? '' : 's'} experience
                      </span>
                    )}
                  </div>
                  <div className="p-5">
                    <h3 className="text-lg font-semibold text-slate-900">{t.name}</h3>
                    {t.specialization && <p className="text-sm font-medium text-accent-dark">{t.specialization}</p>}
                    {t.qualifications && <p className="mt-3 text-sm text-slate-600">{t.qualifications}</p>}
                    {t.bio && <p className="mt-2 text-sm leading-relaxed text-slate-500">{t.bio}</p>}
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        {(gym.facilities?.length > 0 || gym.services?.length > 0) && (
          <section id="facilities" className={`scroll-mt-32 py-16 ${trainers.length > 0 ? 'bg-white' : ''}`}>
            <div className="mx-auto grid max-w-6xl gap-10 px-4 lg:grid-cols-2">
              {gym.facilities?.length > 0 && (
                <div>
                  <SectionHeading eyebrow="Facilities" title="Built for daily training" />
                  <div className="mt-6 grid gap-3 sm:grid-cols-2">
                    {gym.facilities.map((facility) => (
                      <div key={facility} className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-[#f6f4ef]/50 p-4">
                        <ShieldCheck size={18} className="shrink-0 text-accent" />
                        <span className="text-sm font-medium">{facility}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {gym.services?.length > 0 && (
                <div>
                  <SectionHeading eyebrow="Services" title="Programs & support" />
                  <div className="mt-6 space-y-3">
                    {gym.services.map((svc) => (
                      <div key={svc.title} className="rounded-2xl border border-slate-200 bg-[#f6f4ef]/50 p-5">
                        <h3 className="flex items-center gap-2 font-semibold text-slate-900">
                          <Sparkles size={16} className="text-accent" /> {svc.title}
                        </h3>
                        {svc.description && <p className="mt-1 text-sm text-slate-600">{svc.description}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        <section id="contact" className="scroll-mt-32 py-16">
          <div className="mx-auto grid max-w-6xl gap-10 px-4 md:grid-cols-2">
            <div>
              <SectionHeading eyebrow="Get in touch" title="Book a visit or ask a question">
                Leave your details and our team will reach out with membership options and timings.
              </SectionHeading>
              <div className="mt-6 space-y-3 rounded-2xl border border-slate-200 bg-white p-5 text-sm">
                <p><strong>Gym:</strong> {gym.name}</p>
                {gym.address && <p><strong>Address:</strong> {gym.address}{gym.city ? `, ${gym.city}` : ''}</p>}
                {gym.phone && <p><strong>Phone:</strong> {gym.phone}</p>}
                {gym.openingHours && <p><strong>Hours:</strong> {gym.openingHours}</p>}
                {whatsappUrl && (
                  <a href={whatsappUrl} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
                    <MessageCircle size={16} /> Message on WhatsApp
                  </a>
                )}
              </div>
            </div>

            <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-card">
              {submitted ? (
                <div className="rounded-xl bg-emerald-50 p-6 text-emerald-900">
                  <h3 className="font-display text-xl">Inquiry sent!</h3>
                  <p className="mt-2 text-sm">Thank you for contacting {gym.name}. Our reception team will follow up with you shortly.</p>
                  <Button className="mt-4" variant="secondary" onClick={() => setSubmitted(false)}>Send another inquiry</Button>
                </div>
              ) : (
                <form className="space-y-4" onSubmit={handleSubmit}>
                  <h3 className="font-display text-xl">Contact & inquiry form</h3>
                  {submitError && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{submitError}</p>}
                  <Input id="inq-name" label="Full name" value={inquiry.name} onChange={(e) => setInquiry({ ...inquiry, name: e.target.value })} required />
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Input id="inq-email" label="Email" type="email" autoComplete="email" placeholder="you@example.com" value={inquiry.email} onChange={(e) => setInquiry({ ...inquiry, email: e.target.value })} required />
                    <Input id="inq-phone" label="Phone / WhatsApp (optional)" type="tel" autoComplete="tel" placeholder="0300-1234567" value={inquiry.phone} onChange={(e) => setInquiry({ ...inquiry, phone: e.target.value })} />
                  </div>
                  {plans.length > 0 && (
                    <Select id="inq-plan" label="Interested plan (optional)" value={inquiry.interestedPlan} onChange={(e) => setInquiry({ ...inquiry, interestedPlan: e.target.value })}>
                      <option value="">General inquiry</option>
                      {plans.map((p) => (
                        <option key={p._id} value={p._id}>{p.name} — {pkr(p.pricePkr)} ({p.durationDays} days)</option>
                      ))}
                    </Select>
                  )}
                  <Textarea id="inq-msg" label="Message" placeholder="Preferred timing, fitness goals, or questions…" value={inquiry.message} onChange={(e) => setInquiry({ ...inquiry, message: e.target.value })} required />
                  <Button className="w-full" disabled={submitting}>{submitting ? 'Sending inquiry…' : 'Submit inquiry'}</Button>
                </form>
              )}
            </div>
          </div>
        </section>
      </main>

      <footer className="bg-navy-900 text-slate-300">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-8 text-xs sm:flex-row sm:items-center sm:justify-between">
          <p>© {new Date().getFullYear()} {gym.name}. Powered by GymSmart AI.</p>
          <div className="flex gap-4">
            <Link to="/gyms" className="hover:text-white">All Gyms</Link>
            <Link to={portalUrl} className="hover:text-white">Member Portal</Link>
            <Link to="/login" className="hover:text-white">Staff Login</Link>
          </div>
        </div>
      </footer>
      <Lightbox images={gallery} index={viewer} onClose={() => setViewer(null)} onMove={moveViewer} />
      <PublicChatbot gymSlug={gym.slug} gymName={gym.name} />
    </div>
  );
}
