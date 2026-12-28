import { useEffect, useState } from 'react';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Button, Card, Input, PageHeader, Select, Textarea } from '../components/ui.jsx';
import GalleryManager from '../components/GalleryManager.jsx';

export default function Settings() {
  const { user, gym, setGym, setUser } = useAuth();
  const { theme, setTheme } = useTheme();
  const toast = useToast();
  const [gymForm, setGymForm] = useState({
    name: gym?.name || '',
    slug: gym?.slug || '',
    tagline: gym?.tagline || '',
    description: gym?.description || '',
    phone: gym?.phone || '',
    whatsappNumber: gym?.whatsappNumber || '',
    email: gym?.email || '',
    city: gym?.city || '',
    address: gym?.address || '',
    openingHours: gym?.openingHours || '',
    logoUrl: gym?.logoUrl || '',
    publicEnabled: gym?.publicEnabled !== false,
    facilitiesText: (gym?.facilities || []).join('\n'),
    paymentMethodsText: (gym?.paymentMethods || ['cash', 'bank_transfer', 'jazzcash', 'easypaisa']).join(', '),
    subscriptionPlan: gym?.subscriptionPlan || 'starter',
  });
  const [profile, setProfile] = useState({ name: user.name, email: user.email });
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [prefs, setPrefs] = useState(gym?.notificationPrefs || {});
  const [auto, setAuto] = useState({ missYou: true, missYouAfterDays: 5, dailyReport: true, dailyReportHour: 21, ...(gym?.automations || {}) });
  async function saveAutomations(next) {
    const previous = auto;
    setAuto(next);
    try {
      const { data } = await api.patch('/settings/gym', { automations: next });
      setGym(data);
      setAuto({ ...next, ...(data.automations || {}) });
      toast.success('Automation saved');
    } catch (error) {
      setAuto(previous);
      toast.error(error.response?.data?.message || 'Could not save the automation');
    }
  }
  const [alertNumber, setAlertNumber] = useState(gym?.inquiryAlertWhatsapp || '');
  const [savingAlert, setSavingAlert] = useState(false);
  const [alertEmail, setAlertEmail] = useState(gym?.inquiryAlertEmail || '');
  const [savingEmail, setSavingEmail] = useState(false);
  const [emailConfigured, setEmailConfigured] = useState(null);

  useEffect(() => {
    if (user.role !== 'owner') return;
    api
      .get('/settings/inquiry-alerts')
      .then(({ data }) => setEmailConfigured(Boolean(data.emailConfigured)))
      .catch(() => setEmailConfigured(null));
  }, [user.role]);
  const [chatwoot, setChatwoot] = useState({
    baseUrl: '',
    accountId: '',
    inboxId: '',
    apiToken: '',
    aiApiToken: '',
    webhookSecret: '',
    configured: false,
  });

  useEffect(() => {
    if (user.role !== 'owner') return;
    api
      .get('/settings/integrations/chatwoot')
      .then(({ data }) => setChatwoot((current) => ({ ...current, ...data })))
      .catch((error) =>
        toast.error(error.response?.data?.message || 'Could not load Chatwoot configuration')
      );
  }, [user.role]);

  return (
    <div className="space-y-6">
      <PageHeader title="Settings" subtitle="Gym profile, account, and preferences" />

      {user.role === 'owner' && (
        <Card className="p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-semibold">Gym profile, Storefront & Payment Methods</h2>
              <p className="text-xs text-slate-500">
                Public storefront URL:{' '}
                {gym?.slug ? (
                  <a href={`/gym/${gym.slug}`} target="_blank" rel="noreferrer" className="text-accent underline">
                    /gym/{gym.slug}
                  </a>
                ) : (
                  'Set a slug below'
                )}
              </p>
            </div>
          </div>
          <form
            className="mt-4 grid gap-3 md:grid-cols-2"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const payload = {
                  name: gymForm.name,
                  slug: gymForm.slug,
                  tagline: gymForm.tagline,
                  description: gymForm.description,
                  phone: gymForm.phone,
                  whatsappNumber: gymForm.whatsappNumber,
                  email: gymForm.email,
                  city: gymForm.city,
                  address: gymForm.address,
                  openingHours: gymForm.openingHours,
                  logoUrl: gymForm.logoUrl,
                  publicEnabled: gymForm.publicEnabled,
                  facilities: gymForm.facilitiesText
                    .split('\n')
                    .map((s) => s.trim())
                    .filter(Boolean),
                  paymentMethods: gymForm.paymentMethodsText
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean),
                  subscriptionPlan: gymForm.subscriptionPlan,
                };
                const { data } = await api.patch('/settings/gym', payload);
                setGym(data);
                toast.success('Gym updated');
              } catch (err) {
                toast.error(err.response?.data?.message || 'Update failed');
              }
            }}
          >
            <Input id="gn" label="Gym name" value={gymForm.name} onChange={(e) => setGymForm({ ...gymForm, name: e.target.value })} />
            <Input id="gs" label="Storefront URL slug" value={gymForm.slug} onChange={(e) => setGymForm({ ...gymForm, slug: e.target.value })} />
            <Input id="gc" label="City" value={gymForm.city} onChange={(e) => setGymForm({ ...gymForm, city: e.target.value })} />
            <Input id="gp" label="Phone" value={gymForm.phone} onChange={(e) => setGymForm({ ...gymForm, phone: e.target.value })} />
            <Input id="gw" label="WhatsApp contact number" value={gymForm.whatsappNumber} onChange={(e) => setGymForm({ ...gymForm, whatsappNumber: e.target.value })} />
            <Input id="ge" label="Public contact email (shown on your gym page; optional)" type="email" value={gymForm.email} onChange={(e) => setGymForm({ ...gymForm, email: e.target.value })} />
            <Input id="gh" label="Opening hours" value={gymForm.openingHours} onChange={(e) => setGymForm({ ...gymForm, openingHours: e.target.value })} />
            <Input id="glogo" label="Logo URL (optional)" value={gymForm.logoUrl} onChange={(e) => setGymForm({ ...gymForm, logoUrl: e.target.value })} />
            <div className="md:col-span-2">
              <Input id="ga" label="Address" value={gymForm.address} onChange={(e) => setGymForm({ ...gymForm, address: e.target.value })} />
            </div>
            <div className="md:col-span-2">
              <Input id="gt" label="Public storefront tagline" value={gymForm.tagline} onChange={(e) => setGymForm({ ...gymForm, tagline: e.target.value })} />
            </div>
            <div className="md:col-span-2">
              <Textarea id="gd" label="About your gym" value={gymForm.description} onChange={(e) => setGymForm({ ...gymForm, description: e.target.value })} />
            </div>
            <Textarea
              id="gf"
              label="Facilities (one per line)"
              value={gymForm.facilitiesText}
              onChange={(e) => setGymForm({ ...gymForm, facilitiesText: e.target.value })}
            />
            <div className="space-y-3">
              <Input
                id="gpm"
                label="Payment methods (comma-separated, e.g. cash, bank_transfer, jazzcash, easypaisa, card)"
                value={gymForm.paymentMethodsText}
                onChange={(e) => setGymForm({ ...gymForm, paymentMethodsText: e.target.value })}
              />
              <Select
                id="sub"
                label="Displayed subscription (illustrative)"
                value={gymForm.subscriptionPlan}
                onChange={(e) => setGymForm({ ...gymForm, subscriptionPlan: e.target.value })}
              >
                <option value="starter">Starter — PKR 1,500/mo</option>
                <option value="pro">Pro — PKR 3,000/mo</option>
              </Select>
              <label className="flex items-center gap-2 pt-2 text-sm">
                <input
                  type="checkbox"
                  checked={gymForm.publicEnabled}
                  onChange={(e) => setGymForm({ ...gymForm, publicEnabled: e.target.checked })}
                />
                Publish public gym storefront
              </label>
            </div>
            <div className="md:col-span-2">
              <Button>Save gym & storefront</Button>
            </div>
          </form>
        </Card>
      )}

      {user.role === 'owner' && gym && (
        <GalleryManager publicUrl={`/gym/${gym.slug}`} publicEnabled={gym.publicEnabled !== false} />
      )}

      <Card className="p-6">
        <h2 className="font-semibold">Your profile</h2>
        <form
          className="mt-4 space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const { data } = await api.patch('/settings/profile', profile);
            setUser(data);
            toast.success('Profile updated');
          }}
        >
          <Input id="un" label="Name" value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} />
          <Input id="ue" label="Email" type="email" value={profile.email} onChange={(e) => setProfile({ ...profile, email: e.target.value })} />
          <Button>Save profile</Button>
        </form>
      </Card>

      <Card className="p-6">
        <h2 className="font-semibold">Password</h2>
        <form
          className="mt-4 space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const { data } = await api.post('/settings/password', pw);
              // Other sessions are signed out; keep this one with the fresh token.
              if (data?.token) localStorage.setItem('gs_token', data.token);
              toast.success('Password changed. Other devices have been signed out.');
              setPw({ currentPassword: '', newPassword: '' });
            } catch (err) {
              toast.error(err.response?.data?.message || 'Could not change password');
            }
          }}
        >
          <Input id="cp" label="Current password" type="password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} />
          <Input id="np" label="New password" type="password" minLength={8} value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} />
          <Button>Update password</Button>
        </form>
      </Card>

      {user.role === 'owner' && (
        <Card className="p-6">
          <h2 className="font-semibold">Chatwoot connection</h2>
          <p className="mt-1 text-sm text-slate-500">
            Each gym must use its own Chatwoot account and inbox. Credentials are encrypted on the
            server and are never returned to the browser.
          </p>
          <p className="mt-2 text-sm">
            Status: <strong>{chatwoot.configured ? 'Configured' : 'Not configured'}</strong>
          </p>
          <form
            className="mt-4 grid gap-3 md:grid-cols-2"
            onSubmit={async (event) => {
              event.preventDefault();
              try {
                const { data } = await api.patch('/settings/integrations/chatwoot', chatwoot);
                setChatwoot((current) => ({
                  ...current,
                  ...data,
                  apiToken: '',
                  aiApiToken: '',
                  webhookSecret: '',
                }));
                toast.success('Chatwoot settings saved');
              } catch (error) {
                toast.error(error.response?.data?.message || 'Chatwoot settings could not be saved');
              }
            }}
          >
            <Input
              id="cw-url"
              label="Chatwoot URL"
              type="url"
              value={chatwoot.baseUrl}
              onChange={(event) => setChatwoot({ ...chatwoot, baseUrl: event.target.value })}
              required
            />
            <Input
              id="cw-account"
              label="Dedicated account ID"
              value={chatwoot.accountId}
              onChange={(event) => setChatwoot({ ...chatwoot, accountId: event.target.value })}
              required
            />
            <Input
              id="cw-inbox"
              label="WhatsApp inbox ID"
              value={chatwoot.inboxId}
              onChange={(event) => setChatwoot({ ...chatwoot, inboxId: event.target.value })}
              required
            />
            <Input
              id="cw-token"
              label={`API token${chatwoot.apiTokenConfigured ? ' (leave blank to keep current)' : ''}`}
              type="password"
              autoComplete="new-password"
              value={chatwoot.apiToken}
              onChange={(event) => setChatwoot({ ...chatwoot, apiToken: event.target.value })}
              required={!chatwoot.apiTokenConfigured}
            />
            <Input
              id="cw-webhook-secret"
              label={`Webhook secret (copy from Chatwoot webhook settings)${chatwoot.webhookSecretConfigured ? ' (leave blank to keep current)' : ''}`}
              type="password"
              autoComplete="new-password"
              value={chatwoot.webhookSecret}
              onChange={(event) => setChatwoot({ ...chatwoot, webhookSecret: event.target.value })}
              required={!chatwoot.webhookSecretConfigured}
            />
            <Input
              id="cw-ai-token"
              label={`AI agent API token (optional: AI replies show under this agent's name)${chatwoot.aiApiTokenConfigured ? ' (leave blank to keep current)' : ''}`}
              type="password"
              autoComplete="new-password"
              value={chatwoot.aiApiToken}
              onChange={(event) => setChatwoot({ ...chatwoot, aiApiToken: event.target.value })}
            />
            <div className="md:col-span-2">
              <Button>Save Chatwoot connection</Button>
            </div>
          </form>
        </Card>
      )}

      {user.role === 'owner' && (
        <Card className="p-6">
          <h2 className="font-semibold">WhatsApp replies</h2>
          <p className="mt-1 text-sm text-slate-500">
            Replies your staff type in a member's Chatwoot conversation are sent to that member on WhatsApp.
            Private notes stay internal. If a reply cannot be delivered, a private note appears in the conversation.
          </p>
          <label className="mt-4 flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={Boolean(gym?.whatsappAutoReply)}
              onChange={async (e) => {
                try {
                  const { data } = await api.patch('/settings/gym', { whatsappAutoReply: e.target.checked });
                  setGym(data);
                  toast.success(data.whatsappAutoReply ? 'AI auto-reply turned on' : 'AI auto-reply turned off');
                } catch (error) {
                  toast.error(error.response?.data?.message || 'Could not update AI auto-reply');
                }
              }}
            />
            <span>
              <span className="font-medium">AI auto-reply</span>
              <span className="block text-slate-500">
                Gemini answers members' gym questions on WhatsApp using your gym details, plans and that member's own
                membership, and hands payments, complaints and refunds to staff with a private note. Quick back-to-back
                messages get one reply. In Chatwoot, the conversation's assignee decides who answers: assigned to the AI
                agent, the AI replies; assigned to a person, only that person replies. Replying yourself takes the
                conversation over; assign it back to the AI agent (or Resolve it) to hand it back.
              </span>
            </span>
          </label>
        </Card>
      )}

      {user.role === 'owner' && (
        <Card className="p-6">
          <h2 className="font-semibold">Membership & check-in policies</h2>
          <div className="mt-3 space-y-3 text-sm">
            {[
              {
                key: 'allowPartialActivation',
                label: 'Activate memberships on partial payment',
                help: 'On: any payment activates the membership and the balance stays outstanding. Off: only full payment activates it. With no payment a membership always waits as "Awaiting payment" (unless you mark it complimentary or on credit).',
                value: gym?.allowPartialActivation !== false,
              },
              {
                key: 'staffCanOverrideCheckIn',
                label: 'Staff can override check-in for inactive members',
                help: 'Expired, unpaid, frozen or not-yet-started members are blocked at check-in. The owner can always let someone in with a reason; turn this on to let staff do the same (the reason is logged).',
                value: Boolean(gym?.staffCanOverrideCheckIn),
              },
            ].map((item) => (
              <label key={item.key} className="flex items-start gap-3">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={item.value}
                  onChange={async (e) => {
                    try {
                      const { data } = await api.patch('/settings/gym', { [item.key]: e.target.checked });
                      setGym(data);
                      toast.success('Policy updated');
                    } catch (error) {
                      toast.error(error.response?.data?.message || 'Could not update the policy');
                    }
                  }}
                />
                <span>
                  <span className="font-medium">{item.label}</span>
                  <span className="block text-slate-500">{item.help}</span>
                </span>
              </label>
            ))}
          </div>
        </Card>
      )}

      {user.role === 'owner' && (
        <Card className="p-6">
          <h2 className="font-semibold">Notification preferences</h2>
          <p className="mt-1 text-sm text-slate-500">In-app alerts (the bell at the top). The expiry check runs automatically once a day.</p>
          <div className="mt-3 space-y-3 text-sm">
            {[
              { key: 'expiryAlerts', label: 'Membership expiry alerts', help: 'Members expiring within 7 days, and memberships that expired yesterday.', fallback: true },
              { key: 'paymentAlerts', label: 'Payment alerts', help: 'Outstanding balances, voids and refunds.', fallback: true },
              { key: 'attendanceDigest', label: 'Daily attendance summary', help: "Yesterday's check-in count each morning.", fallback: false },
              { key: 'inquiryAlerts', label: 'New inquiries', help: 'Each inquiry sent from your public page contact form.', fallback: true },
            ].map(({ key: k, label, help, fallback }) => (
              <label key={k} className="flex items-start gap-3">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={prefs[k] === undefined ? fallback : Boolean(prefs[k])}
                  onChange={async (e) => {
                    const previous = prefs;
                    const next = { ...prefs, [k]: e.target.checked };
                    setPrefs(next);
                    try {
                      const { data } = await api.patch('/settings/gym', { notificationPrefs: next });
                      setGym(data);
                      toast.success('Notification preference saved');
                    } catch (error) {
                      setPrefs(previous);
                      toast.error(error.response?.data?.message || 'Could not save the preference');
                    }
                  }}
                />
                <span>
                  <span className="font-medium">{label}</span>
                  <span className="block text-slate-500">{help}</span>
                </span>
              </label>
            ))}
          </div>

          <form
            className="mt-6 border-t border-slate-100 pt-5 dark:border-slate-800"
            onSubmit={async (e) => {
              e.preventDefault();
              setSavingEmail(true);
              try {
                const { data } = await api.patch('/settings/gym', { inquiryAlertEmail: alertEmail.trim() });
                setGym(data);
                setAlertEmail(data.inquiryAlertEmail || '');
                toast.success(data.inquiryAlertEmail ? 'Inquiry email alerts turned on' : 'Inquiry email alerts turned off');
              } catch (error) {
                toast.error(error.response?.data?.message || 'Could not save the alert email');
              } finally {
                setSavingEmail(false);
              }
            }}
          >
            <h3 className="text-sm font-semibold">Email alert for new inquiries</h3>
            <p className="mt-1 text-sm text-slate-500">
              Each new public-page inquiry is emailed to this address. When the visitor left an email, just press Reply to
              answer them. Leave empty to turn it off. At most 20 a day.
            </p>
            {emailConfigured === false && (
              <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
                Email sending is not set up on the server yet, so no emails go out. Add the SMTP settings to the server's
                .env file (see .env.example) and restart the API.
              </p>
            )}
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <div className="w-full max-w-xs">
                <Input
                  id="inquiry-alert-email"
                  label="Alert email"
                  type="email"
                  placeholder={user.email}
                  value={alertEmail}
                  onChange={(e) => setAlertEmail(e.target.value)}
                />
              </div>
              <Button type="submit" disabled={savingEmail || alertEmail.trim().toLowerCase() === (gym?.inquiryAlertEmail || '')}>
                {savingEmail ? 'Saving…' : 'Save email'}
              </Button>
            </div>
          </form>

          <form
            className="mt-6 border-t border-slate-100 pt-5 dark:border-slate-800"
            onSubmit={async (e) => {
              e.preventDefault();
              setSavingAlert(true);
              try {
                const { data } = await api.patch('/settings/gym', { inquiryAlertWhatsapp: alertNumber.trim() });
                setGym(data);
                setAlertNumber(data.inquiryAlertWhatsapp || '');
                toast.success(data.inquiryAlertWhatsapp ? 'Inquiry WhatsApp alerts turned on' : 'Inquiry WhatsApp alerts turned off');
              } catch (error) {
                toast.error(error.response?.data?.message || 'Could not save the alert number');
              } finally {
                setSavingAlert(false);
              }
            }}
          >
            <h3 className="text-sm font-semibold">WhatsApp alert for new inquiries</h3>
            <p className="mt-1 text-sm text-slate-500">
              Each new public-page inquiry is also sent as a WhatsApp message to this number, from your gym's connected
              WhatsApp. Use your personal or manager's number, not the gym's own WhatsApp number: messages to yourself
              don't ring. Leave empty to turn it off. At most 20 alerts a day; every inquiry still appears here and in the bell.
            </p>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <div className="w-full max-w-xs">
                <Input
                  id="inquiry-alert-number"
                  label="Alert number"
                  inputMode="tel"
                  placeholder="0300-1234567"
                  value={alertNumber}
                  onChange={(e) => setAlertNumber(e.target.value)}
                />
              </div>
              <Button type="submit" disabled={savingAlert || alertNumber.trim() === (gym?.inquiryAlertWhatsapp || '')}>
                {savingAlert ? 'Saving…' : 'Save number'}
              </Button>
            </div>
          </form>
        </Card>
      )}

      {user.role === 'owner' && (
        <Card className="p-6">
          <h2 className="font-semibold">Automations</h2>
          <p className="mt-1 text-sm text-slate-500">
            Run by the gym computer (keep GymSmart and WhatsApp running there). Members are welcomed, sent receipts and
            renewal confirmations, and inquiries are answered automatically as well.
          </p>
          <div className="mt-4 space-y-5 text-sm">
            <div className="flex items-start gap-3">
              <input
                id="auto-miss-you"
                type="checkbox"
                className="mt-1"
                checked={Boolean(auto.missYou)}
                onChange={(e) => saveAutomations({ ...auto, missYou: e.target.checked })}
              />
              <div>
                <label htmlFor="auto-miss-you" className="font-medium">
                  “We miss you” message
                </label>
                <p className="text-slate-500">
                  A member who has not checked in for this many days in a row gets a friendly WhatsApp and email at once
                  (one per absence). Only members added from now on, not older records.
                </p>
                <div className="mt-2 w-40">
                  <Input
                    id="auto-miss-you-days"
                    label="Days absent"
                    type="number"
                    min={2}
                    max={30}
                    value={auto.missYouAfterDays}
                    onChange={(e) => setAuto({ ...auto, missYouAfterDays: e.target.value })}
                    onBlur={() => {
                      const days = Number(auto.missYouAfterDays);
                      if (days !== gym?.automations?.missYouAfterDays) saveAutomations({ ...auto, missYouAfterDays: days });
                    }}
                  />
                </div>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <input
                id="auto-daily-report"
                type="checkbox"
                className="mt-1"
                checked={Boolean(auto.dailyReport)}
                onChange={(e) => saveAutomations({ ...auto, dailyReport: e.target.checked })}
              />
              <div>
                <label htmlFor="auto-daily-report" className="font-medium">
                  Daily report to the owner
                </label>
                <p className="text-slate-500">
                  Every evening: check-ins, new members, renewals, money collected, shop sales, inquiries, outstanding
                  balances, expiring memberships, absent members and low stock. Sent by email to the alert email above (or
                  your login email) and by WhatsApp to the alert number above (or the gym’s connected WhatsApp).
                </p>
                <div className="mt-2 w-40">
                  <Input
                    id="auto-report-hour"
                    label="Send at (hour, 0–23)"
                    type="number"
                    min={0}
                    max={23}
                    value={auto.dailyReportHour}
                    onChange={(e) => setAuto({ ...auto, dailyReportHour: e.target.value })}
                    onBlur={() => {
                      const hour = Number(auto.dailyReportHour);
                      if (hour !== gym?.automations?.dailyReportHour) saveAutomations({ ...auto, dailyReportHour: hour });
                    }}
                  />
                </div>
              </div>
            </div>
          </div>
        </Card>
      )}

      <Card className="p-6">
        <h2 className="font-semibold">Theme</h2>
        <div className="mt-3 flex gap-2">
          <Button variant={theme === 'light' ? 'primary' : 'secondary'} onClick={() => setTheme('light')}>
            Light
          </Button>
          <Button variant={theme === 'dark' ? 'primary' : 'secondary'} onClick={() => setTheme('dark')}>
            Dark
          </Button>
        </div>
      </Card>

      <Card className="p-6">
        <h2 className="font-semibold">Subscription</h2>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
          Current display plan: <strong className="capitalize">{gym?.subscriptionPlan}</strong>. Pricing is illustrative
          and not billed in this MVP.
        </p>
      </Card>
    </div>
  );
}
