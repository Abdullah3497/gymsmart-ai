import { Gym, User } from '../models/index.js';
import { gymDateKey } from '../utils/dates.js';
import { notifyCustomer } from './customerMessages.js';
import { notify } from './notifications.js';

/**
 * Low-stock alert: when a sale or stock change takes a product from above its low-stock level to
 * at or below it, or sells it out, the owner and shop staff get a bell notification and the owner an email.
 * No WhatsApp. Never throws.
 */
export async function alertIfLowStock({ gymId, product, before }) {
  try {
    const after = Number(product.stockQty);
    const threshold = Number(product.lowStockThreshold ?? 5);
    const out = after <= 0;
    const crossedLow = Number(before) > threshold && after <= threshold;
    const soldOut = Number(before) > 0 && out;
    if (!product.isActive || !(crossedLow || soldOut)) return null;
    const title = out ? `Out of stock: ${product.name}` : `Low stock: ${product.name} (${after} left)`;
    const body = out
      ? `${product.name} has sold out. Restock it in the Shop.`
      : `${product.name} is down to ${after} (low-stock level ${threshold}). Restock it soon.`;
    const key = `low_stock:${product._id}:${gymDateKey()}:${out ? 'out' : 'low'}`;
    await notify({ gymId, type: 'system', permission: 'pos', title, body, link: '/app/pos', dedupeKey: key });
    const gym = await Gym.findById(gymId).select('name inquiryAlertEmail').lean();
    const email =
      gym?.inquiryAlertEmail || (await User.findOne({ gym: gymId, role: 'owner' }).select('email').lean())?.email || '';
    await notifyCustomer({
      gymId,
      kind: 'owner_low_stock',
      email,
      subject: `${title} – ${gym?.name || 'your gym'}`,
      text: `${body}\n\nSent automatically by GymSmart.`,
      channels: ['email'],
      dedupeKey: key,
    });
    return out ? 'out' : 'low';
  } catch {
    return null;
  }
}
