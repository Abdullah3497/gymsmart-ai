import nodemailer from 'nodemailer';

// Outgoing email (SMTP), configured only through environment variables:
// SMTP_HOST, SMTP_PORT (default 587; 465 uses TLS from the start), SMTP_USER, SMTP_PASS,
// SMTP_FROM (default SMTP_USER). Email features stay off until all of host, user and password are set.

let transportFactory = null;
let cached = null;

/** Tests swap in a fake transport; pass null to go back to SMTP. */
export function setMailTransportFactory(factory) {
  transportFactory = factory;
  cached = null;
}

function config() {
  const host = String(process.env.SMTP_HOST || '').trim();
  const user = String(process.env.SMTP_USER || '').trim();
  const pass = String(process.env.SMTP_PASS || '');
  const port = Number.parseInt(process.env.SMTP_PORT || '587', 10);
  const from = String(process.env.SMTP_FROM || user).trim();
  return { host, user, pass, port: Number.isFinite(port) && port > 0 ? port : 587, from };
}

export function isMailConfigured() {
  if (transportFactory) return true;
  const { host, user, pass } = config();
  return Boolean(host && user && pass);
}

function transport() {
  if (cached) return cached;
  if (transportFactory) {
    cached = transportFactory();
    return cached;
  }
  const { host, user, pass, port } = config();
  cached = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    auth: { user, pass },
    disableFileAccess: true,
    disableUrlAccess: true,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });
  return cached;
}

/** A plain, single address with no header-breaking characters, or ''. */
export function cleanEmailAddress(value) {
  const email = String(value || '').trim();
  if (email.length > 160 || !/^[^\s@<>()[\],;:"\\]+@[^\s@<>()[\],;:"\\]+\.[^\s@<>()[\],;:"\\]+$/.test(email)) return '';
  return email;
}

/** Send one email. Throws on failure; callers decide whether that matters. */
export async function sendMail({ to, subject, text, html, replyTo, fromName }) {
  if (!isMailConfigured()) throw new Error('smtp_not_configured');
  const { from } = config();
  const address = transportFactory ? 'gymsmart@test.invalid' : from;
  const name = String(fromName || 'GymSmart').replace(/["\r\n<>]/g, '').slice(0, 80);
  return transport().sendMail({
    from: { name, address },
    to,
    subject: String(subject).replace(/[\r\n]+/g, ' ').slice(0, 200),
    text,
    html,
    ...(replyTo ? { replyTo } : {}),
  });
}
