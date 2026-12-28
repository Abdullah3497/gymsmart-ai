import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { CustomerMessage, GymInquiry } from '../models/index.js';
import { backgroundWorkersEnabled } from '../config/env.js';
import { notify } from './notifications.js';

/**
 * Reads inquiry visitors' email replies from the gym's mailbox (the account GymSmart sends from)
 * and adds them to the inquiry's conversation, so staff see "I want to join" inside GymSmart.
 *
 * Privacy: only messages FROM the address of an open inquiry we emailed, received after our
 * email, are fetched. Nothing else in the mailbox is read, and messages are not marked as read.
 * Runs on the gym computer (a background worker); off when mail is not configured or
 * EMAIL_REPLIES=false.
 */

const WORKER_INTERVAL_MS = 60 * 1000;
const LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ADDRESSES = 50;
const MAX_PER_ADDRESS = 10;

let workerTimer = null;
let cycleRunning = false;
let clientFactory = (options) => new ImapFlow(options);

function logEvent(level, event, details = {}) {
  if (process.env.NODE_ENV === 'test') return;
  console[level === 'error' ? 'error' : 'log'](JSON.stringify({ level, event, ...details, at: new Date().toISOString() }));
}

/** Tests replace the IMAP client. */
export function setImapClientFactory(factory) {
  clientFactory = factory || ((options) => new ImapFlow(options));
}

export function imapConfig(env = process.env) {
  if (String(env.EMAIL_REPLIES || '').toLowerCase() === 'false') return null;
  const user = String(env.IMAP_USER || env.SMTP_USER || '').trim();
  const pass = String(env.IMAP_PASS || env.SMTP_PASS || '');
  const smtpHost = String(env.SMTP_HOST || '').trim().toLowerCase();
  const host = String(env.IMAP_HOST || (smtpHost === 'smtp.gmail.com' ? 'imap.gmail.com' : '')).trim();
  if (!user || !pass || !host) return null;
  return { host, port: Number.parseInt(env.IMAP_PORT || '993', 10), secure: true, auth: { user, pass }, logger: false };
}

/** The new part of an email reply: drops quoted text ("On … wrote:", "> …") and signatures. */
export function cleanReplyText(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const kept = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    const next = (lines[i + 1] || '').trim();
    // Gmail/Outlook quote headers, sometimes wrapped over two lines.
    if (/^On .+wrote:$/i.test(trimmed) || (/^On /i.test(trimmed) && /wrote:$/i.test(next))) break;
    if (/^-{2,}\s*Original Message/i.test(trimmed) || /^From:\s/i.test(trimmed) || trimmed === '--') break;
    if (trimmed.startsWith('>')) continue;
    kept.push(lines[i]);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
}

/** Inquiries we emailed (not closed), one per visitor address (the latest inquiry), with when we first emailed. */
async function inquiriesAwaitingReplies(now) {
  const sent = await CustomerMessage.aggregate([
    {
      $match: {
        channel: 'email',
        direction: { $ne: 'incoming' },
        status: 'sent',
        inquiry: { $ne: null },
        sentAt: { $gte: new Date(now.getTime() - LOOKBACK_MS) },
      },
    },
    { $group: { _id: '$inquiry', firstSentAt: { $min: '$sentAt' } } },
  ]);
  if (!sent.length) return [];
  const firstSent = new Map(sent.map((s) => [String(s._id), s.firstSentAt]));
  const inquiries = await GymInquiry.find({
    _id: { $in: sent.map((s) => s._id) },
    // Converted too: a reply that arrives around conversion still belongs in the history.
    status: { $in: ['new', 'contacted', 'converted'] },
    email: { $ne: '' },
  })
    .select('gym name email createdAt')
    .sort({ createdAt: -1 })
    .lean();
  const byEmail = new Map();
  for (const inquiry of inquiries) {
    const email = inquiry.email.toLowerCase();
    if (!byEmail.has(email)) byEmail.set(email, { inquiry, since: firstSent.get(String(inquiry._id)) });
  }
  return [...byEmail.entries()].slice(0, MAX_ADDRESSES).map(([email, value]) => ({ email, ...value }));
}

async function saveReply({ inquiry, email, messageId, text, receivedAt }) {
  try {
    await CustomerMessage.create({
      gym: inquiry.gym,
      inquiry: inquiry._id,
      kind: 'inquiry_customer_reply',
      channel: 'email',
      direction: 'incoming',
      recipient: email,
      text: text || '(The email had no text.)',
      author: 'customer',
      status: 'received',
      sentAt: receivedAt,
      providerMessageId: String(messageId).slice(0, 256),
      dedupeKey: `email_in:${inquiry._id}:${messageId}`.slice(0, 512),
    });
  } catch (error) {
    if (error?.code === 11000) return false; // already saved
    throw error;
  }
  await GymInquiry.updateOne(
    { _id: inquiry._id, $or: [{ lastCustomerReplyAt: null }, { lastCustomerReplyAt: { $lt: receivedAt } }] },
    { $set: { lastCustomerReplyAt: receivedAt } }
  );
  await notify({
    gymId: inquiry.gym,
    type: 'inquiry',
    title: `${inquiry.name} replied to your email`,
    body: (text || '').slice(0, 300),
    link: '/inquiries',
    permission: 'members',
    dedupeKey: `inquiry_email_reply:${inquiry._id}:${messageId}`.slice(0, 512),
  });
  return true;
}

/** One pass over the mailbox. Returns how many new replies were saved. */
export async function checkEmailReplies({ now = new Date(), env = process.env } = {}) {
  const config = imapConfig(env);
  if (!config || cycleRunning) return { saved: 0, checked: 0 };
  cycleRunning = true;
  let client;
  let saved = 0;
  try {
    // The gym's own address is never a visitor: mail from it is GymSmart's own alerts and answers.
    const own = new Set(
      [env.SMTP_USER, env.SMTP_FROM, env.IMAP_USER, env.INQUIRY_ALERT_EMAIL]
        .map((a) => String(a || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const targets = (await inquiriesAwaitingReplies(now)).filter((t) => !own.has(t.email));
    if (!targets.length) return { saved: 0, checked: 0 };
    client = clientFactory(config);
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      for (const { email, inquiry, since } of targets) {
        const sinceDay = new Date(since.getTime() - 24 * 60 * 60 * 1000); // IMAP SINCE is by day
        const uids = (await client.search({ from: email, since: sinceDay }, { uid: true })) || [];
        if (!uids.length) continue;
        const recent = uids.slice(-MAX_PER_ADDRESS);
        // `source` is fetched with BODY.PEEK, so messages stay unread in the mailbox.
        for await (const message of client.fetch(recent, { uid: true, source: true, internalDate: true, envelope: true }, { uid: true })) {
          const from = (message.envelope?.from || []).map((a) => String(a.address || '').toLowerCase());
          if (!from.includes(email)) continue; // IMAP FROM search matches substrings
          const receivedAt = message.internalDate ? new Date(message.internalDate) : now;
          if (receivedAt <= since) continue; // older than our email
          const parsed = await simpleParser(message.source);
          const messageId = parsed.messageId || `uid:${message.uid}`;
          if (await saveReply({ inquiry, email, messageId, text: cleanReplyText(parsed.text), receivedAt })) saved += 1;
        }
      }
    } finally {
      lock.release();
    }
    if (saved) logEvent('info', 'inquiry_email_replies_saved', { saved });
    return { saved, checked: targets.length };
  } catch (error) {
    logEvent('error', 'inquiry_email_replies_failed', { errorCode: error?.code || error?.message || 'imap_error' });
    return { saved, checked: 0, error: true };
  } finally {
    cycleRunning = false;
    if (client) await client.logout().catch(() => {});
  }
}

export function startEmailReplyWorker() {
  if (workerTimer || !backgroundWorkersEnabled() || !imapConfig()) return;
  const run = () => checkEmailReplies().catch(() => {});
  setTimeout(run, 5000).unref();
  workerTimer = setInterval(run, WORKER_INTERVAL_MS);
  workerTimer.unref();
}
