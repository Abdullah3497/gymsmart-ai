import { Product, Trainer } from '../models/index.js';

/**
 * Public gym facts the AI may use when answering members and visitors, beyond plans and hours:
 * trainers shown on the public page (name, specialty, experience, hours — never phone or email)
 * and active shop products (name, category, price, in stock or not — never cost or stock counts).
 */

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function clean(value, max = 200) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export async function loadGymExtras(gymId) {
  const [trainers, products] = await Promise.all([
    Trainer.find({ gym: gymId, status: 'active', showOnPublicPage: true })
      .select('name specialization experienceYears availability')
      .sort({ name: 1 })
      .limit(15)
      .lean(),
    Product.find({ gym: gymId, isActive: true })
      .select('name category pricePkr stockQty')
      .sort({ category: 1, name: 1 })
      .limit(40)
      .lean(),
  ]);
  return { trainers, products };
}

function trainerLine(t) {
  const about = [clean(t.specialization, 80), t.experienceYears ? `${t.experienceYears} years experience` : '']
    .filter(Boolean)
    .join(', ');
  const hours = (t.availability || [])
    .slice()
    .sort((a, b) => a.day - b.day)
    .map((a) => `${DAYS[a.day] || '?'} ${clean(a.start, 5)}-${clean(a.end, 5)}`)
    .join(', ');
  return `- ${clean(t.name, 60)}${about ? ` (${about})` : ''}${hours ? `; available ${hours}` : ''}`;
}

function productLine(p) {
  return `- ${clean(p.name, 80)} (${p.category}): PKR ${Number(p.pricePkr || 0).toLocaleString('en-PK')}, ${p.stockQty > 0 ? 'in stock' : 'out of stock'}`;
}

/** Prompt lines for facilities, services, trainers and shop products. */
export function extraFactsText({ gym = {}, trainers = [], products = [] }) {
  const services = (gym.services || []).map((s) => clean(s.title, 60) + (s.description ? ` (${clean(s.description, 120)})` : ''));
  return [
    `- Facilities: ${(gym.facilities || []).map((f) => clean(f, 60)).join(', ') || 'not provided'}`,
    `- Services: ${services.join('; ') || 'not provided'}`,
    'Trainers:',
    trainers.length ? trainers.map(trainerLine).join('\n') : '- (no trainers listed)',
    'Products sold at the gym (supplements, drinks, accessories):',
    products.length ? products.map(productLine).join('\n') : '- (no products listed)',
  ].join('\n');
}
