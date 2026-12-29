import { Mail, MessageCircle } from 'lucide-react';
import { Badge } from './ui.jsx';

const KIND_LABELS = {
  inquiry_ack: 'Automatic answer',
  inquiry_reply: 'Staff reply',
  welcome: 'Welcome message',
  payment_receipt: 'Payment receipt',
  renewal_confirmation: 'Renewal confirmation',
  renewal_request_approved: 'Renewal request approved',
  renewal_request_rejected: 'Renewal request declined',
  inquiry_customer_reply: 'Email reply',
  miss_you: 'We miss you',
  portal_access: 'Portal sign-in details',
  owner_daily_report: 'Daily report',
  owner_low_stock: 'Low-stock alert',
};

const STATUS_TONES = { sent: 'green', received: 'teal', queued: 'amber', sending: 'amber', failed: 'red', skipped: 'slate' };
const STATUS_LABELS = {
  sent: 'Sent',
  received: 'Received',
  queued: 'Waiting for gym computer',
  sending: 'Sending',
  failed: 'Failed',
  skipped: 'Not sent',
};

function authorLabel(m) {
  if (m.direction === 'incoming') return 'Customer';
  if (m.author === 'ai') return 'AI';
  if (m.author === 'staff') return m.createdBy?.name || 'Staff';
  return 'Automatic';
}

/** Messages sent to / received from a member or inquiry visitor, oldest first. */
export default function MessageHistory({ messages, empty = 'No messages yet.' }) {
  if (!messages?.length) return <p className="text-sm text-slate-500">{empty}</p>;
  return (
    <ul className="space-y-3">
      {messages.map((m) => {
        const incoming = m.direction === 'incoming';
        const Icon = m.channel === 'email' ? Mail : MessageCircle;
        return (
          <li
            key={m._id}
            className={`rounded-xl border px-3 py-2 text-sm ${
              incoming
                ? 'mr-8 border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900'
                : 'ml-8 border-teal-100 bg-teal-50/60 dark:border-teal-900 dark:bg-teal-950/40'
            }`}
          >
            <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <Icon size={13} aria-label={m.channel === 'email' ? 'Email' : 'WhatsApp'} />
              <span className="font-medium text-slate-700 dark:text-slate-200">{authorLabel(m)}</span>
              <span>· {KIND_LABELS[m.kind] || m.kind}</span>
              <span>· {new Date(m.createdAt).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' })}</span>
              {m.status && <Badge tone={STATUS_TONES[m.status] || 'slate'}>{STATUS_LABELS[m.status] || m.status}</Badge>}
            </div>
            <p className="whitespace-pre-wrap">{m.text}</p>
            {m.status === 'failed' && m.lastError && <p className="mt-1 text-xs text-red-600">Reason: {m.lastError}</p>}
          </li>
        );
      })}
    </ul>
  );
}
