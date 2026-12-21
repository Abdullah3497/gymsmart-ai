import { Member } from '../models/index.js';
import { AppError } from './AppError.js';

/**
 * Canonical digits for comparing member phone numbers, so "0342-1234567", "+92 342 1234567"
 * and "923421234567" are treated as the same number. Pakistani local formats are expanded to
 * the 92 country code; other numbers are compared by their digits. Returns '' when too short.
 */
export function phoneKey(value) {
  if (typeof value !== 'string') return '';
  let digits = value.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = `92${digits.slice(1)}`;
  if (digits.length === 10 && digits.startsWith('3')) digits = `92${digits}`;
  return digits.length >= 7 ? digits : '';
}

/** Members of one gym whose phone is the same number as `phone` (any formatting). */
export async function findMembersWithPhone(gymId, phone, { excludeMemberId } = {}) {
  const key = phoneKey(phone);
  if (!key) return [];
  // Narrow by the last 7 digits (allowing separators), then compare canonical keys exactly.
  const tail = key.slice(-7).split('').join('\\D*');
  const filter = { gym: gymId, phone: { $regex: new RegExp(`${tail}\\D*$`) } };
  if (excludeMemberId) filter._id = { $ne: excludeMemberId };
  const candidates = await Member.find(filter).select('_id memberCode phone').limit(200);
  return candidates.filter((member) => phoneKey(member.phone) === key);
}

/**
 * Each member of a gym must have a unique phone number: WhatsApp replies are matched to a member
 * by number, and a shared number makes the sender ambiguous. Throws 409 when the number is taken.
 * `revealCode` is false for member-facing endpoints so members cannot probe other members' numbers.
 */
export async function assertPhoneAvailable(gymId, phone, { excludeMemberId, revealCode = true } = {}) {
  const [existing] = await findMembersWithPhone(gymId, phone, { excludeMemberId });
  if (!existing) return;
  throw new AppError(
    revealCode
      ? `This phone number is already used by member ${existing.memberCode}`
      : 'This phone number is already used by another member',
    409
  );
}
