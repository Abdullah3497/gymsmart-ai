import { generateJson } from './gemini.js';

export const AUTO_REPLY_LIMITS = {
  maxReplyChars: 700,
  staleMessageMs: 10 * 60 * 1000, // never answer messages older than this (e.g. after an outage)
  quietPeriodMs: 20 * 1000, // wait until the member has stopped sending, then answer everything together
  maxRepliesPerHour: 30, // safety cap against loops and runaway cost; staff get a private note when hit
  historyMessages: 8,
};

function pktDate(value) {
  if (!value) return 'unknown';
  return new Date(value).toLocaleDateString('en-PK', {
    timeZone: 'Asia/Karachi',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function clean(value, max = 300) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Build the prompt. Only the gym's public details, its active plans, this member's own membership
 * and this member's recent conversation are included: never other members or gym finances.
 */
export function buildAutoReplyPrompt({ gym, plans, member, history, messages }) {
  const planLines = plans.length
    ? plans.map((p) => `- ${clean(p.name, 80)}: PKR ${p.pricePkr} for ${p.durationDays} days`).join('\n')
    : '- (no plans listed)';
  const historyLines = history.length
    ? history
        .map((m) => `${m.direction === 'incoming' ? (member.isLead ? 'Customer' : 'Member') : 'Gym'}: ${clean(m.content, 400)}`)
        .join('\n')
    : '(no earlier messages)';
  const firstName = clean(member.fullName, 60).split(' ')[0] || 'there';

  return `You are the WhatsApp assistant for the gym "${clean(gym.name, 100)}" in Pakistan.
Reply to the member's latest message on behalf of the gym.

Gym details (public):
- Opening hours: ${clean(gym.openingHours) || 'not provided'}
- Address: ${clean([gym.address, gym.city].filter(Boolean).join(', ')) || 'not provided'}
- Phone/WhatsApp: ${clean(gym.whatsappNumber || gym.phone) || 'not provided'}
- Payment methods: ${(gym.paymentMethods || []).join(', ') || 'not provided'}
Membership plans:
${planLines}

${member.isLead
    ? `This person is NOT a member yet: a prospective customer who messaged the gym's WhatsApp.
- Name on WhatsApp: ${firstName}
- Help them with plans, prices, timings and facilities, and invite them to visit the gym or join.
- If they want to join or pay, tell them a staff member will help them shortly (handoff true).`
    : `This member (only discuss their own details):
- First name: ${firstName}
- Membership status: ${member.membershipStatus || 'unknown'}
- Current plan: ${clean(member.currentPlan?.name, 80) || 'none'}
- Membership expires: ${pktDate(member.membershipExpiryDate)}
- Payment status: ${member.paymentStatus || 'unknown'}`}

Recent conversation (oldest first):
${historyLines}

${member.isLead ? "Customer's" : "Member's"} latest message${messages.length > 1 ? 's (sent one after another; answer them together in one reply)' : ''}:
"""${messages.map((m) => clean(m, 1000)).join('\n').slice(0, 3000)}"""

Rules:
- Reply in the same language and script the member used (English, Urdu, or Roman Urdu).
- Be brief and friendly: at most 3 short sentences, plain text, no markdown.
- Use only the facts above. Never invent prices, dates, offers, discounts or policies.
- Never mention other members, staff personal details, or the gym's revenue.
- Set "handoff" to true, and tell the member a staff member will reply soon, when: the member wants to pay,
  freeze, cancel, get a refund or a discount; makes a complaint or reports an injury; asks something the facts
  above do not answer; or asks to talk to a person.
- Do not claim that you processed a payment, renewal or any change.
- Only help with this gym (memberships, plans, timings, location, classes, training at the gym). If the message is
  unrelated to the gym, politely say you can only help with gym questions (handoff false).

Return JSON: {"reply": "<message to send>", "handoff": true|false, "reason": "<short reason when handoff>"}`;
}

/** Ask Gemini for a reply; returns { reply, handoff, reason } or null when there is nothing safe to send. */
export async function draftAutoReply(context, { generate = generateJson } = {}) {
  const result = await generate(buildAutoReplyPrompt(context));
  const reply = typeof result?.reply === 'string' ? result.reply.trim() : '';
  if (!reply) return null;
  return {
    reply: reply.slice(0, AUTO_REPLY_LIMITS.maxReplyChars),
    handoff: result.handoff === true,
    reason: typeof result.reason === 'string' ? clean(result.reason, 200) : '',
  };
}
