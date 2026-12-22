import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, Mail, Phone, UserPlus } from 'lucide-react';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  PageHeader,
  Select,
  StatusBadge,
  Textarea,
  formatDate,
  pkr,
  statusLabel,
  gymToday,
} from '../components/ui.jsx';

const todayKey = () => gymToday();
const dayKeyOf = (d) => (d ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date(d)) : '');

export default function Inquiries() {
  const toast = useToast();
  const { gym } = useAuth();
  const [items, setItems] = useState([]);
  const [status, setStatus] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);
  const [converting, setConverting] = useState(null);
  const [plans, setPlans] = useState([]);
  const [busy, setBusy] = useState(false);
  const paymentMethods = gym?.paymentMethods?.length ? gym.paymentMethods : ['cash', 'bank_transfer', 'jazzcash', 'easypaisa'];

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data } = await api.get('/inquiries', { params: { status } });
      setItems(data);
    } catch (err) {
      setError(err.response?.data?.message || 'Could not load inquiries');
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    api.get('/plans').then((r) => setPlans(r.data.filter((p) => p.isActive))).catch(() => setPlans([]));
  }, []);

  const replace = (data) => setItems((cur) => cur.map((x) => (x._id === data._id ? { ...x, ...data, interestedPlan: x.interestedPlan } : x)));

  const today = todayKey();
  const due = items.filter((i) => !['converted', 'closed'].includes(i.status) && i.followUpDate && dayKeyOf(i.followUpDate) <= today);

  return (
    <div>
      <PageHeader
        title="Leads & inquiries"
        subtitle="People who contacted you from your public gym page. Track follow-ups and convert them into members."
        actions={
          <Select id="inq-filter" aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">All statuses</option>
            <option value="new">New</option>
            <option value="contacted">Contacted</option>
            <option value="converted">Converted</option>
            <option value="closed">Closed</option>
          </Select>
        }
      />

      {due.length > 0 && (
        <div className="mb-4 flex items-center gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          <CalendarClock size={18} aria-hidden="true" />
          {due.length} follow-up{due.length === 1 ? ' is' : 's are'} due today or overdue.
        </div>
      )}

      {loading && items.length === 0 ? (
        <LoadingState rows={3} />
      ) : error ? (
        <ErrorState message={error} onRetry={load} />
      ) : items.length === 0 ? (
        <EmptyState title="No inquiries yet" body="When visitors submit the contact form on your public gym page, they appear here." />
      ) : (
        <div className="space-y-4">
          {items.map((inq) => {
            const overdue = inq.followUpDate && !['converted', 'closed'].includes(inq.status) && dayKeyOf(inq.followUpDate) <= today;
            return (
              <Card key={inq._id} className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-semibold">{inq.name}</h3>
                      <StatusBadge status={inq.status} />
                      {inq.followUpDate && !['converted', 'closed'].includes(inq.status) && (
                        <Badge tone={overdue ? 'red' : 'slate'}>Follow up {formatDate(inq.followUpDate)}</Badge>
                      )}
                    </div>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-slate-500">
                      {inq.phone && (
                        <a href={`tel:${inq.phone}`} className="inline-flex items-center gap-1 hover:text-accent">
                          <Phone size={13} /> {inq.phone}
                        </a>
                      )}
                      {inq.email && (
                        <a href={`mailto:${inq.email}`} className="inline-flex items-center gap-1 hover:text-accent">
                          {inq.phone && <span aria-hidden="true">·</span>}
                          <Mail size={13} /> {inq.email}
                        </a>
                      )}
                      {inq.interestedPlan && <span>· Interested in {inq.interestedPlan.name}</span>}
                    </p>
                    <p className="mt-3 whitespace-pre-wrap text-sm">{inq.message}</p>
                    {inq.notes && (
                      <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        <span className="font-medium">Notes:</span> {inq.notes}
                      </p>
                    )}
                    {inq.convertedMember && (
                      <p className="mt-2 text-sm">
                        Member:{' '}
                        <Link className="font-medium text-accent hover:underline" to={`/app/members/${inq.convertedMember._id || inq.convertedMember}`}>
                          {inq.convertedMember.fullName || 'Open profile'} {inq.convertedMember.memberCode ? `(${inq.convertedMember.memberCode})` : ''}
                        </Link>
                      </p>
                    )}
                    <p className="mt-2 text-xs text-slate-400">Received {new Date(inq.createdAt).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' })}</p>
                  </div>
                  {inq.status !== 'converted' && (
                    <div className="flex flex-wrap gap-2">
                      <Button variant="secondary" onClick={() => setEditing({ ...inq, followUpDate: dayKeyOf(inq.followUpDate) })}>
                        Update
                      </Button>
                      <Button onClick={() => setConverting({ inquiry: inq, phone: inq.phone || '', planId: inq.interestedPlan?._id || plans[0]?._id || '', amountPaid: 0, method: paymentMethods[0] })}>
                        <UserPlus size={16} /> Convert to member
                      </Button>
                    </div>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Modal open={Boolean(editing)} title={editing ? `Update ${editing.name}` : ''} onClose={() => setEditing(null)}>
        {editing && (
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                const { data } = await api.patch(`/inquiries/${editing._id}`, {
                  status: editing.status,
                  followUpDate: editing.followUpDate || null,
                  notes: editing.notes || '',
                });
                replace(data);
                setEditing(null);
                toast.success('Lead updated');
              } catch (err) {
                toast.error(err.response?.data?.message || 'Could not update the lead');
              } finally {
                setBusy(false);
              }
            }}
          >
            <Select id="inq-status" label="Status" value={editing.status} onChange={(e) => setEditing({ ...editing, status: e.target.value })}>
              {['new', 'contacted', 'closed'].map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </Select>
            <Input id="inq-follow" type="date" label="Follow-up date" value={editing.followUpDate || ''} onChange={(e) => setEditing({ ...editing, followUpDate: e.target.value })} />
            <Textarea id="inq-notes" label="Notes" maxLength={1000} value={editing.notes || ''} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} />
            <Button className="w-full" disabled={busy}>
              Save
            </Button>
          </form>
        )}
      </Modal>

      <Modal open={Boolean(converting)} title="Convert to member" onClose={() => setConverting(null)}>
        {converting && (
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                const { data } = await api.post(`/inquiries/${converting.inquiry._id}/convert`, {
                  phone: converting.phone.trim(),
                  planId: converting.planId || undefined,
                  amountPaid: Number(converting.amountPaid || 0),
                  method: converting.method,
                });
                setItems((cur) => cur.map((x) => (x._id === converting.inquiry._id ? { ...x, status: 'converted', convertedMember: data.member } : x)));
                setConverting(null);
                toast.success(`${data.member.fullName} added as ${data.member.memberCode} (${statusLabel(data.member.membershipStatus)})`);
              } catch (err) {
                toast.error(err.response?.data?.message || 'Could not convert this lead');
              } finally {
                setBusy(false);
              }
            }}
          >
            <p className="text-sm text-slate-500">
              Creates a member from {converting.inquiry.name}. Each member needs their own phone number (WhatsApp messages
              are matched by it); a number already used by another member is refused.
            </p>
            <Input
              id="cv-phone"
              label="Member's phone / WhatsApp"
              type="tel"
              placeholder="0300-1234567"
              value={converting.phone}
              onChange={(e) => setConverting({ ...converting, phone: e.target.value })}
              required
            />
            <Select id="cv-plan" label="Plan" value={converting.planId} onChange={(e) => setConverting({ ...converting, planId: e.target.value })}>
              <option value="">No plan yet</option>
              {plans.map((p) => (
                <option key={p._id} value={p._id}>
                  {p.name} — {p.durationDays} days — {pkr(p.pricePkr)}
                </option>
              ))}
            </Select>
            {converting.planId && (
              <>
                <Input id="cv-paid" type="number" min="0" label="Amount paid now (PKR)" value={converting.amountPaid} onChange={(e) => setConverting({ ...converting, amountPaid: e.target.value })} />
                <Select id="cv-method" label="Method" value={converting.method} onChange={(e) => setConverting({ ...converting, method: e.target.value })}>
                  {paymentMethods.map((m) => (
                    <option key={m} value={m}>
                      {statusLabel(m)}
                    </option>
                  ))}
                </Select>
                <p className="text-xs text-slate-500">With no payment the membership waits as "Awaiting payment" until paid.</p>
              </>
            )}
            <Button className="w-full" disabled={busy}>
              Create member
            </Button>
          </form>
        )}
      </Modal>
    </div>
  );
}
