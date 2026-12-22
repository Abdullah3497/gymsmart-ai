import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Badge, Button, Card, Input, LoadingState, Modal, PageHeader, ReasonDialog, Select, Textarea, formatDate, pkr, statusTone } from '../components/ui.jsx';

function deliveryStatusLabel(status) {
  const labels = {
    queued: 'Pending',
    processing: 'Sending',
    sending: 'Sending',
    sent: 'Sent',
    delivered: 'Delivered',
    failed: 'Failed',
    manual_review: 'Needs review',
    approved: 'Approved',
    rejected: 'Rejected',
    draft: 'Draft',
    cancelled: 'Cancelled',
  };
  return labels[status] || status;
}

function MemberList({ title, items, onDraft }) {
  return (
    <Card className="p-5">
      <h3 className="mb-3 font-semibold">
        {title} ({items.length})
      </h3>
      {items.length === 0 ? (
        <p className="text-sm text-slate-500">None</p>
      ) : (
        <ul className="space-y-3">
          {items.map((m) => (
            <li key={m._id} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 text-sm dark:border-slate-800">
              <div>
                <Link className="font-medium text-accent" to={`/app/members/${m._id}`}>
                  {m.fullName}
                </Link>
                <p className="text-xs text-slate-500">
                  {m.currentPlan?.name} · expires {formatDate(m.membershipExpiryDate)}
                </p>
              </div>
              <div className="flex gap-2">
                <Button variant="secondary" onClick={() => onDraft(m._id, 'en')}>
                  EN
                </Button>
                <Button variant="secondary" onClick={() => onDraft(m._id, 'roman_urdu')}>
                  Roman Urdu
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function Renewals() {
  const { gym } = useAuth();
  const toast = useToast();
  const [data, setData] = useState(null);
  const [attention, setAttention] = useState([]);
  const [attentionPage, setAttentionPage] = useState(1);
  const [attentionPages, setAttentionPages] = useState(1);
  const [messages, setMessages] = useState({ outbound: { items: [] }, inbound: [] });
  const [outstanding, setOutstanding] = useState([]);
  const [operatorInputs, setOperatorInputs] = useState({});
  const [operatorBusy, setOperatorBusy] = useState('');
  const [cancelOutbox, setCancelOutbox] = useState(null);
  const [expiryBusy, setExpiryBusy] = useState(false);
  const [edits, setEdits] = useState({});
  const [approveModal, setApproveModal] = useState(null);
  const [approveForm, setApproveForm] = useState({ amountPaid: 0, method: 'cash', reviewNotes: '' });

  const paymentMethods = gym?.paymentMethods?.length
    ? gym.paymentMethods
    : ['cash', 'bank_transfer', 'jazzcash', 'easypaisa'];

  async function load(page = attentionPage) {
    const [{ data: res }, { data: attentionResult }, { data: msgData }] = await Promise.all([
      api.get('/renewals'),
      api.get(`/integrations/renewal-outbox/attention?page=${page}&limit=20`),
      api.get('/integrations/messages?limit=15'),
    ]);
    setData(res);
    setAttention(attentionResult.items);
    setAttentionPage(attentionResult.page);
    setAttentionPages(attentionResult.pages);
    setMessages(msgData);
    try {
      const { data: out } = await api.get('/payments/outstanding');
      setOutstanding(out.items || []);
    } catch {
      // Staff without payments permission won't load payment balances
    }
  }

  useEffect(() => {
    load().catch((e) => toast.error(e.response?.data?.message || 'Failed to load renewals'));
  }, []);

  async function draft(memberId, language, type = 'renewal') {
    try {
      await api.post('/renewals/generate', { memberId, language, type });
      toast.success(`${type === 'payment' ? 'Payment' : 'Renewal'} draft generated — review before sending`);
      load();
    } catch (e) {
      toast.error(e.response?.data?.message || 'Gemini is not available');
    }
  }

  function updateOperatorInput(outboxId, field, value) {
    setOperatorInputs((current) => ({
      ...current,
      [outboxId]: { ...current[outboxId], [field]: value },
    }));
  }

  async function reconcile(item, action) {
    setOperatorBusy(item._id);
    try {
      const input = operatorInputs[item._id] || {};
      await api.post(`/integrations/renewal-outbox/${item._id}/reconcile`, {
        action,
        providerMessageId: input.providerMessageId?.trim() || undefined,
        note: input.note?.trim() || undefined,
      });
      toast.success('Delivery status reconciled and recorded');
      await load();
    } catch (e) {
      toast.error(e.response?.data?.message || 'Could not reconcile delivery status');
    } finally {
      setOperatorBusy('');
    }
  }

  async function retryN8n(item) {
    setOperatorBusy(item._id);
    try {
      await api.post(`/integrations/n8n/outbox/${item._id}/retry`);
      toast.success('n8n event queued for a bounded retry');
      await load();
    } catch (e) {
      toast.error(e.response?.data?.message || 'Could not retry n8n event');
    } finally {
      setOperatorBusy('');
    }
  }

  if (!data) return <LoadingState label="Loading renewal radar…" rows={4} />;
  const canCancelOutbox = (m) => ['queued', 'failed'].includes(m.status) && !m.providerMessageId && !m.sendingAt;

  return (
    <div>
      <PageHeader
        title="Renewals"
        subtitle="Expiry is detected with database dates, not the AI. Reminder drafts are created automatically each day (3 and 7 days before expiry) and are only sent after you approve them."
        actions={
          <Button
            variant="secondary"
            disabled={expiryBusy}
            onClick={async () => {
              setExpiryBusy(true);
              try {
                const { data: result } = await api.post('/renewals/run-expiry-check');
                toast.success(
                  result.created ? `${result.created} new reminder draft(s) created for review` : 'Expiry check done — no new drafts needed'
                );
                await load();
              } catch (e) {
                toast.error(e.response?.data?.message || 'Expiry check failed');
              } finally {
                setExpiryBusy(false);
              }
            }}
          >
            {expiryBusy ? 'Checking…' : 'Run expiry check now'}
          </Button>
        }
      />
      {!data.geminiConfigured && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          GEMINI_API_KEY is not set. You can still view expiring members and renew them. Reminder generation is paused.
        </div>
      )}
      {data.messagingOnThisServer === false && (
        <div className="mb-4 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-200">
          This is the online version. Approving a reminder saves it here; WhatsApp messages are sent by the gym's own
          server (WhatsApp, n8n and Chatwoot) the next time it is running, never twice.
        </div>
      )}
      <div className="mb-6 grid gap-4 sm:grid-cols-4">
        {[
          ['Today', data.counts.expiringToday],
          ['Within 3 days', data.counts.expiring3],
          ['Within 7 days', data.counts.expiring7],
          ['Expired', data.counts.expired],
        ].map(([l, v]) => (
          <Card key={l} className="p-4">
            <p className="text-xs uppercase text-slate-500">{l}</p>
            <p className="font-display text-3xl">{v}</p>
          </Card>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <MemberList title="Expiring today" items={data.expiringToday} onDraft={draft} />
        <MemberList title="Expiring in 3 days" items={data.expiring3} onDraft={draft} />
        <MemberList title="Expiring in 7 days" items={data.expiring7} onDraft={draft} />
        <MemberList title="Already expired" items={data.expired} onDraft={draft} />
      </div>

      {data.renewalRequests?.length > 0 && (
        <Card className="mt-8 p-5">
          <h3 className="mb-3 font-semibold">
            Member Portal Renewal Requests ({data.counts?.pendingRequests || 0} pending)
          </h3>
          <div className="space-y-3">
            {data.renewalRequests.map((reqItem) => (
              <div key={reqItem._id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4 text-sm dark:border-slate-700">
                <div>
                  <p className="font-medium">
                    <Link className="text-accent" to={`/app/members/${reqItem.member?._id}`}>
                      {reqItem.member?.fullName || 'Member'}
                    </Link>{' '}
                    ({reqItem.member?.memberCode}) · {reqItem.plan?.name} ({pkr(reqItem.plan?.pricePkr)})
                  </p>
                  <p className="text-xs text-slate-500">
                    Start: {formatDate(reqItem.preferredStartDate)} · Method: {reqItem.paymentMethod}
                    {reqItem.notes ? ` · "${reqItem.notes}"` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={reqItem.status === 'approved' ? 'green' : reqItem.status === 'rejected' ? 'red' : 'amber'}>
                    {reqItem.status}
                  </Badge>
                  {reqItem.status === 'pending' && (
                    <>
                      <Button
                        onClick={() => {
                          setApproveModal(reqItem);
                          setApproveForm({
                            amountPaid: reqItem.plan?.pricePkr || 0,
                            method: reqItem.paymentMethod || paymentMethods[0] || 'cash',
                            reviewNotes: '',
                          });
                        }}
                      >
                        Approve & Renew
                      </Button>
                      <Button
                        variant="danger"
                        onClick={async () => {
                          try {
                            await api.post(`/renewals/requests/${reqItem._id}/reject`, {});
                            toast.success('Renewal request rejected');
                            load();
                          } catch (err) {
                            toast.error(err.response?.data?.message || 'Could not reject request');
                          }
                        }}
                      >
                        Reject
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {outstanding.length > 0 && (
        <Card className="mt-8 p-5">
          <h3 className="mb-3 font-semibold">Payment Reminders ({outstanding.length} unpaid balances)</h3>
          <ul className="space-y-3">
            {outstanding.slice(0, 10).map((item) => (
              <li key={item.membershipId} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 text-sm dark:border-slate-800">
                <div>
                  <Link className="font-medium text-accent" to={`/app/members/${item.member?._id}`}>
                    {item.member?.fullName}
                  </Link>
                  <p className="text-xs text-slate-500">
                    {item.plan?.name || 'Membership'} · Remaining {pkr(item.remainingBalance)}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={() => draft(item.member?._id, 'en', 'payment')}>
                    Payment EN
                  </Button>
                  <Button variant="secondary" onClick={() => draft(item.member?._id, 'roman_urdu', 'payment')}>
                    Payment Roman Urdu
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="mt-8 p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold">Delivery recovery</h3>
            <p className="mt-1 text-sm text-slate-500">
              Ambiguous WhatsApp sends are held for review and are never resent automatically.
            </p>
          </div>
          <Button variant="secondary" onClick={() => load().catch(() => toast.error('Could not refresh delivery recovery'))}>
            Refresh
          </Button>
        </div>
        {attention.length === 0 ? (
          <p className="text-sm text-slate-500">No stale sends or n8n dead-letter events need attention.</p>
        ) : (
          <div className="space-y-4">
            {attention.map((item) => {
              const isDeadLetter = item.n8nDispatchStatus === 'dead_letter';
              const isN8nRetryPending = item.n8nDispatchStatus === 'failed';
              const isAmbiguous = item.status === 'manual_review' || item.status === 'sending';
              const isFailed = item.status === 'failed';
              const input = operatorInputs[item._id] || {};
              return (
                <div key={item._id} className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">
                      {item.member?.fullName || 'Member'} · {item.member?.memberCode || item.member?._id}
                    </p>
                    <div className="flex gap-2">
                      {(isAmbiguous || isFailed) && (
                        <Badge tone={statusTone(item.status)}>{deliveryStatusLabel(item.status)}</Badge>
                      )}
                      {isDeadLetter && <Badge tone="red">n8n dead letter</Badge>}
                      {isN8nRetryPending && <Badge tone="amber">n8n retry pending</Badge>}
                    </div>
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    Outbox {item._id} · {item.lastError || item.n8nLastError || 'No error detail'}
                    {isDeadLetter && ` · n8n attempts ${item.n8nTotalDispatchAttempts ?? item.n8nDispatchAttempts}`}
                  </p>
                  <p className="mt-3 whitespace-pre-wrap text-sm">{item.messageContent}</p>
                  {item.operatorHistory?.length > 0 && (
                    <p className="mt-2 text-xs text-slate-500">
                      Latest operator action: {item.operatorHistory[item.operatorHistory.length - 1].action}
                    </p>
                  )}
                  {isAmbiguous && (
                    <>
                      <div className="mt-3 grid gap-3 sm:grid-cols-2">
                        <label className="text-xs text-slate-500">
                          Provider message ID (if available)
                          <input
                            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                            value={input.providerMessageId || ''}
                            onChange={(event) => updateOperatorInput(item._id, 'providerMessageId', event.target.value)}
                            maxLength={256}
                          />
                        </label>
                        <label className="text-xs text-slate-500">
                          Audit note (optional)
                          <input
                            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                            value={input.note || ''}
                            onChange={(event) => updateOperatorInput(item._id, 'note', event.target.value)}
                            maxLength={500}
                          />
                        </label>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button disabled={operatorBusy === item._id} onClick={() => reconcile(item, 'confirmed_sent')}>
                          Confirm sent
                        </Button>
                        <Button
                          variant="danger"
                          disabled={operatorBusy === item._id}
                          onClick={() => reconcile(item, 'confirmed_failed')}
                        >
                          Confirm not sent
                        </Button>
                        {item.status === 'sending' && (
                          <Button
                            variant="secondary"
                            disabled={operatorBusy === item._id}
                            onClick={() => reconcile(item, 'manual_review')}
                          >
                            Keep for review
                          </Button>
                        )}
                      </div>
                    </>
                  )}
                  {isDeadLetter && item.status === 'queued' && (
                    <Button
                      className="mt-3"
                      variant="secondary"
                      disabled={operatorBusy === item._id}
                      onClick={() => retryN8n(item)}
                    >
                      Retry n8n event
                    </Button>
                  )}
                  {isFailed && item.canRetry && (
                    <Button
                      className="mt-3"
                      variant="secondary"
                      disabled={operatorBusy === item._id}
                      onClick={async () => {
                        setOperatorBusy(item._id);
                        try {
                          await api.post(`/integrations/renewal-outbox/${item._id}/retry`);
                          toast.success('WhatsApp retry queued for dispatch');
                          await load();
                        } catch (e) {
                          toast.error(e.response?.data?.message || 'Could not retry WhatsApp message');
                        } finally {
                          setOperatorBusy('');
                        }
                      }}
                    >
                      Retry WhatsApp message
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {attentionPages > 1 && (
          <div className="mt-4 flex items-center justify-between">
            <Button
              variant="secondary"
              disabled={attentionPage <= 1}
              onClick={() => load(attentionPage - 1).catch(() => toast.error('Could not load delivery recovery'))}
            >
              Previous
            </Button>
            <span className="text-sm text-slate-500">
              Page {attentionPage} of {attentionPages}
            </span>
            <Button
              variant="secondary"
              disabled={attentionPage >= attentionPages}
              onClick={() => load(attentionPage + 1).catch(() => toast.error('Could not load delivery recovery'))}
            >
              Next
            </Button>
          </div>
        )}
      </Card>

      <h3 className="mb-3 mt-8 font-semibold">Follow-up history</h3>
      <div className="space-y-4">
        {data.followUps.map((f) => {
          const text = edits[f._id] ?? (f.status === 'draft' ? f.editedMessage : f.approvedMessage || f.editedMessage);
          const isDraft = f.status === 'draft';
          return (
            <Card key={f._id} className="p-5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">
                  {f.member?.fullName} · {f.type === 'payment' ? 'Payment reminder' : 'Renewal'} · {f.language === 'roman_urdu' ? 'Roman Urdu' : 'English'}
                </p>
                <Badge tone={statusTone(f.status)}>{deliveryStatusLabel(f.status)}</Badge>
              </div>
              {['failed', 'manual_review'].includes(f.status) && f.lastError && (
                <p className="mb-3 text-sm text-red-600 dark:text-red-400">
                  {f.status === 'failed' ? 'Message not sent' : 'Delivery needs review'}: {f.lastError}
                </p>
              )}
              <Textarea
                id={`fu-${f._id}`}
                value={text}
                disabled={!isDraft}
                onChange={(e) => setEdits((s) => ({ ...s, [f._id]: e.target.value }))}
              />
              <div className="mt-3 flex flex-wrap gap-2">
                {isDraft && (
                  <>
                    <Button
                      variant="secondary"
                      onClick={async () => {
                        try {
                          await api.post(`/renewals/follow-ups/${f._id}/approve`, { editedMessage: text });
                          toast.success('Approved and queued for future dispatch');
                          load();
                        } catch (e) {
                          toast.error(e.response?.data?.message || 'Could not approve message');
                        }
                      }}
                    >
                      Approve
                    </Button>
                    <Button
                      variant="danger"
                      onClick={async () => {
                        try {
                          await api.post(`/renewals/follow-ups/${f._id}/reject`);
                          toast.success('Draft rejected');
                          load();
                        } catch (e) {
                          toast.error(e.response?.data?.message || 'Could not reject message');
                        }
                      }}
                    >
                      Reject
                    </Button>
                  </>
                )}
                <Button
                  variant="secondary"
                  onClick={async () => {
                    await navigator.clipboard.writeText(text);
                    toast.success('Copied');
                  }}
                >
                  Copy message
                </Button>
                {f.status === 'queued' && (
                  <Button
                    onClick={async () => {
                      try {
                        await api.patch(`/renewals/follow-ups/${f._id}`, { status: 'sent' });
                        toast.success('Marked as manually sent');
                        load();
                      } catch (e) {
                        toast.error(e.response?.data?.message || 'Could not update message status');
                      }
                    }}
                  >
                    Mark manually sent
                  </Button>
                )}
                <SelectOutcome id={f._id} current={f.outcome} onDone={load} />
              </div>
            </Card>
          );
        })}
      </div>

      <Card className="mt-8 p-5">
        <h3 className="mb-3 font-semibold">WhatsApp & Chatwoot Communication Log</h3>
        <div className="grid gap-6 lg:grid-cols-2">
          <div>
            <h4 className="mb-2 text-xs font-semibold uppercase text-slate-500">Outbound WhatsApp Messages</h4>
            {messages.outbound?.items?.length ? (
              <ul className="space-y-2 text-sm">
                {messages.outbound.items.map((m) => (
                  <li key={m._id} className="rounded-xl border border-slate-100 p-3 dark:border-slate-800">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{m.member?.fullName || 'Member'}</span>
                      <Badge tone={statusTone(m.status)}>{deliveryStatusLabel(m.status)}</Badge>
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs text-slate-600 dark:text-slate-300">{m.messageContent}</p>
                    <p className="mt-1 text-xs text-slate-400">
                      n8n: {m.n8nDispatchStatus} · {new Date(m.createdAt).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' })}
                      {m.lastError ? ` · Error: ${m.lastError}` : ''}
                    </p>
                    {canCancelOutbox(m) && (
                      <button type="button" className="mt-1 text-xs font-medium text-red-600 hover:underline" onClick={() => setCancelOutbox(m)}>
                        Cancel (never sent)
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-500">No outbound messages queued yet.</p>
            )}
          </div>
          <div>
            <h4 className="mb-2 text-xs font-semibold uppercase text-slate-500">Inbound Customer Messages</h4>
            {messages.inbound?.length ? (
              <ul className="space-y-2 text-sm">
                {messages.inbound.map((m) => (
                  <li key={m._id} className="rounded-xl border border-slate-100 p-3 dark:border-slate-800">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{m.member?.fullName || 'Member'}</span>
                      <Badge tone={m.syncStatus === 'synced' ? 'green' : m.syncStatus === 'failed' ? 'red' : 'amber'}>
                        Chatwoot: {m.syncStatus}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{m.content}</p>
                    <p className="mt-1 text-xs text-slate-400">
                      {new Date(m.sentAt || m.createdAt).toLocaleString('en-PK')}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-500">No inbound WhatsApp messages received yet.</p>
            )}
          </div>
        </div>
      </Card>

      <Modal open={Boolean(approveModal)} title="Approve & Renew Membership" onClose={() => setApproveModal(null)}>
        {approveModal && (
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await api.post(`/renewals/requests/${approveModal._id}/approve`, {
                  amountPaid: Number(approveForm.amountPaid),
                  method: approveForm.method,
                  reviewNotes: approveForm.reviewNotes,
                });
                toast.success('Member renewal approved and activated');
                setApproveModal(null);
                await load();
              } catch (err) {
                toast.error(err.response?.data?.message || 'Could not approve renewal');
              }
            }}
          >
            <p className="text-sm text-slate-600">
              Member: <strong>{approveModal.member?.fullName}</strong> · Plan: <strong>{approveModal.plan?.name}</strong> ({pkr(approveModal.plan?.pricePkr)})
            </p>
            <Input
              id="ar-paid"
              label="Initial payment collected (PKR)"
              type="number"
              min="0"
              max={approveModal.plan?.pricePkr}
              value={approveForm.amountPaid}
              onChange={(e) => setApproveForm({ ...approveForm, amountPaid: e.target.value })}
            />
            <Select
              id="ar-meth"
              label="Payment method"
              value={approveForm.method}
              onChange={(e) => setApproveForm({ ...approveForm, method: e.target.value })}
            >
              {paymentMethods.map((m) => (
                <option key={m} value={m}>{m.replace(/_/g, ' ').toUpperCase()}</option>
              ))}
            </Select>
            <Input
              id="ar-notes"
              label="Review notes (optional)"
              value={approveForm.reviewNotes}
              onChange={(e) => setApproveForm({ ...approveForm, reviewNotes: e.target.value })}
            />
            <Button className="w-full">Confirm & Activate Renewal</Button>
          </form>
        )}
      </Modal>
      <ReasonDialog
        open={Boolean(cancelOutbox)}
        title="Cancel unsent reminder"
        body={cancelOutbox ? `${cancelOutbox.member?.fullName || 'Member'}: this reminder never reached WhatsApp. Cancelling stops any future send attempt; the record stays in history.` : ''}
        confirmLabel="Cancel reminder"
        danger
        busy={operatorBusy === cancelOutbox?._id}
        onClose={() => setCancelOutbox(null)}
        onConfirm={async ({ reason }) => {
          setOperatorBusy(cancelOutbox._id);
          try {
            await api.post(`/renewals/outbox/${cancelOutbox._id}/cancel`, { reason });
            toast.success('Reminder cancelled');
            setCancelOutbox(null);
            await load();
          } catch (e) {
            toast.error(e.response?.data?.message || 'Could not cancel the reminder');
          } finally {
            setOperatorBusy('');
          }
        }}
      />
    </div>
  );
}

function SelectOutcome({ id, current, onDone }) {
  return (
    <select
      className="rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
      value={current}
      onChange={async (e) => {
        await api.patch(`/renewals/follow-ups/${id}`, { outcome: e.target.value });
        onDone();
      }}
    >
      <option value="pending">Outcome: pending</option>
      <option value="renewed">Outcome: renewed</option>
      <option value="declined">Outcome: declined</option>
      <option value="no_response">Outcome: no response</option>
    </select>
  );
}
