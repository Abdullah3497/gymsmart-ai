import './config/env.js';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectDb } from './config/db.js';
import {
  Gym,
  User,
  MembershipPlan,
  Member,
  Membership,
  Attendance,
  Payment,
  FollowUp,
  OutboundMessage,
  ActivityLog,
  AIConversation,
  GymInquiry,
  RenewalRequest,
  Product,
  PosSale,
  OWNER_PERMISSIONS,
} from './models/index.js';
import { addGymDays, gymDateKey, startOfGymDay } from './utils/dates.js';
import { slugify } from './services/gymSlug.js';

const DEMO_PASSWORD = 'Demo@12345';

async function reset() {
  // Clears every GymSmart collection, including integration mappings and webhook receipts,
  // so no orphaned Chatwoot/WAHA records survive a demo reset.
  await Promise.all(Object.values(mongoose.models).map((model) => model.deleteMany({})));
}

export function seedTargetProblem(uri, { env = process.env, argv = process.argv } = {}) {
  if (env.NODE_ENV === 'production') {
    return 'Seeding is disabled when NODE_ENV=production because it deletes all data.';
  }
  let host = '';
  try {
    host = new URL(uri.replace(/^mongodb(\+srv)?:/, 'http:')).hostname;
  } catch {
    return 'MONGODB_URI could not be parsed.';
  }
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host);
  if (!local && !argv.includes('--allow-remote-reset')) {
    return (
      `Refusing to wipe the non-local database at "${host}". ` +
      'The seed deletes ALL gyms, users, members and payments. ' +
      'If this is a disposable demo database, re-run with: npm run seed -- --allow-remote-reset'
    );
  }
  return null;
}

async function seedGym({
  gymName,
  city,
  tagline,
  description,
  facilities,
  services,
  owner,
  staff,
  memberSeed,
  products = [],
}) {
  const gym = await Gym.create({
    name: gymName,
    slug: slugify(gymName),
    tagline: tagline || `Strength, conditioning, and guided fitness in ${city}`,
    description:
      description ||
      `${gymName} is an independent community gym in ${city} offering modern free weights, cardio zones, and dedicated coaching.`,
    phone: '0300-0000000',
    whatsappNumber: '0300-0000000',
    email: owner.email,
    city,
    address: `Main Boulevard, ${city}, Pakistan`,
    openingHours: 'Mon–Sat 6:00 AM – 11:00 PM · Sun 4:00 PM – 9:00 PM',
    facilities: facilities || [
      'Olympic Weightlifting & Squat Racks',
      'Commercial Cardio Zone',
      'Air-Conditioned Training Floor',
      'Dedicated Locker & Shower Rooms',
    ],
    services: services || [
      { title: 'Strength & Hypertrophy', description: 'Structured free-weight and machine coaching.' },
      { title: 'Fat Loss & Conditioning', description: 'Guided HIIT and metabolic training plans.' },
      { title: 'Personal Training', description: 'One-on-one form checks and nutrition guidance.' },
    ],
    publicEnabled: true,
    subscriptionPlan: 'pro',
    memberSeq: 0,
    posSeq: 0,
  });

  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const ownerUser = await User.create({
    gym: gym._id,
    name: owner.name,
    email: owner.email,
    passwordHash: hash,
    role: 'owner',
    permissions: OWNER_PERMISSIONS,
  });

  let staffUser = null;
  if (staff) {
    staffUser = await User.create({
      gym: gym._id,
      name: staff.name,
      email: staff.email,
      passwordHash: hash,
      role: 'staff',
      permissions: {
        members: true,
        attendance: true,
        payments: false,
        plans: false,
        renewals: true,
        pos: true,
        reports: false,
        ai: false,
        staff: false,
        settings: false,
      },
    });
  }

  const plans = await MembershipPlan.insertMany([
    {
      gym: gym._id,
      name: 'Monthly',
      durationDays: 30,
      pricePkr: 4000,
      description: 'Full gym access for 30 days',
      benefits: ['Unlimited gym floor access', 'Cardio & weight training', 'Trainer floor support'],
      isActive: true,
    },
    {
      gym: gym._id,
      name: 'Quarterly',
      durationDays: 90,
      pricePkr: 10500,
      description: 'Three months with locker access',
      benefits: ['Everything in Monthly', 'Dedicated locker access', 'Monthly fitness check-in'],
      isActive: true,
    },
    {
      gym: gym._id,
      name: 'Annual',
      durationDays: 365,
      pricePkr: 36000,
      description: 'Year-round membership',
      benefits: ['Everything in Quarterly', 'Best value (25% savings)', 'Priority coaching sessions'],
      isActive: true,
    },
  ]);

  const today = startOfGymDay();
  const createdMembers = [];

  for (const m of memberSeed) {
    gym.memberSeq += 1;
    const code = `GS-${String(gym.memberSeq).padStart(4, '0')}`;
    const plan = plans[m.planIndex];
    const start = addGymDays(today, m.startOffset);
    const end = addGymDays(start, plan.durationDays);
    const status = end < today ? 'expired' : 'active';
    const paymentStatus = m.paymentStatus;
    const paid =
      paymentStatus === 'paid' ? plan.pricePkr : paymentStatus === 'partial' ? Math.round(plan.pricePkr * 0.5) : 0;

    const member = await Member.create({
      gym: gym._id,
      memberCode: code,
      fullName: m.fullName,
      phone: m.phone,
      email: m.email,
      joiningDate: addGymDays(today, m.joinOffset),
      currentPlan: plan._id,
      membershipStatus: status,
      paymentStatus,
      membershipStartDate: start,
      membershipExpiryDate: end,
      portalEnabled: Boolean(m.portalEnabled),
      portalPasswordHash: m.portalEnabled ? hash : '',
    });

    const membership = await Membership.create({
      gym: gym._id,
      member: member._id,
      plan: plan._id,
      startDate: start,
      endDate: end,
      pricePkr: plan.pricePkr,
      paidTotalMinor: Math.round(paid * 100),
      paymentLedgerInitialized: true,
      status,
    });
    member.currentMembership = membership._id;
    await member.save();

    if (paid > 0) {
      await Payment.create({
        gym: gym._id,
        member: member._id,
        membership: membership._id,
        plan: plan._id,
        amountDue: plan.pricePkr,
        amountPaid: paid,
        method: m.method,
        status: paymentStatus,
        paidAt: start,
      });
    }

    if (m.attendToday) {
      await Attendance.create({
        gym: gym._id,
        member: member._id,
        checkInAt: new Date(),
        dateKey: gymDateKey(),
      });
    }

    createdMembers.push(member);
  }

  if (products.length) {
    await Product.insertMany(products.map((p) => ({ ...p, gym: gym._id })));
  }

  await gym.save();

  for (let i = 1; i <= 6; i += 1) {
    const d = addGymDays(today, -i);
    const sample = createdMembers.slice(0, 3 + (i % 3));
    for (const member of sample) {
      try {
        await Attendance.create({
          gym: gym._id,
          member: member._id,
          checkInAt: d,
          dateKey: gymDateKey(d),
        });
      } catch {
        /* unique skip */
      }
    }
  }

  await ActivityLog.create({
    gym: gym._id,
    user: ownerUser._id,
    action: 'Seeded demo gym',
    entityType: 'Gym',
    entityId: String(gym._id),
  });

  return { gym, ownerUser, staffUser };
}

async function run() {
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is missing');
  }
  const problem = seedTargetProblem(process.env.MONGODB_URI);
  if (problem) throw new Error(problem);
  await connectDb(process.env.MONGODB_URI);
  await reset();

  await seedGym({
    gymName: 'FitZone Lahore',
    city: 'Lahore',
    owner: { name: 'Ahmed Malik', email: 'owner@fitzone.demo' },
    staff: { name: 'Sana Iqbal', email: 'staff@fitzone.demo' },
    memberSeed: [
      {
        fullName: 'Ali Raza',
        phone: '0301-1111111',
        email: 'ali.raza@example.com',
        planIndex: 0,
        startOffset: -20,
        joinOffset: -80,
        paymentStatus: 'paid',
        method: 'cash',
        attendToday: true,
        portalEnabled: true,
      },
      {
        fullName: 'Hira Khan',
        phone: '0302-2222222',
        email: 'hira.khan@example.com',
        planIndex: 1,
        startOffset: -10,
        joinOffset: -40,
        paymentStatus: 'paid',
        method: 'jazzcash',
        attendToday: true,
      },
      {
        fullName: 'Usman Tariq',
        phone: '0303-3333333',
        email: 'usman.tariq@example.com',
        planIndex: 0,
        startOffset: -27,
        joinOffset: -90,
        paymentStatus: 'partial',
        method: 'easypaisa',
        attendToday: false,
      },
      {
        fullName: 'Ayesha Noor',
        phone: '0304-4444444',
        email: 'ayesha.noor@example.com',
        planIndex: 0,
        startOffset: -29,
        joinOffset: -60,
        paymentStatus: 'paid',
        method: 'bank_transfer',
        attendToday: false,
      },
      {
        fullName: 'Bilal Ahmed',
        phone: '0305-5555555',
        email: 'bilal.ahmed@example.com',
        planIndex: 0,
        startOffset: -35,
        joinOffset: -120,
        paymentStatus: 'pending',
        method: 'cash',
        attendToday: false,
      },
      {
        fullName: 'Fatima Shah',
        phone: '0306-6666666',
        email: 'fatima.shah@example.com',
        planIndex: 2,
        startOffset: -40,
        joinOffset: -40,
        paymentStatus: 'paid',
        method: 'cash',
        attendToday: true,
      },
      {
        fullName: 'Omar Farooq',
        phone: '0307-7777777',
        email: 'omar.farooq@example.com',
        planIndex: 0,
        startOffset: -28,
        joinOffset: -28,
        paymentStatus: 'paid',
        method: 'jazzcash',
        attendToday: false,
      },
    ],
    products: [
      { name: 'Whey Protein Scoop', sku: 'SUP-01', category: 'supplements', pricePkr: 350, costPkr: 220, stockQty: 40 },
      { name: 'Electrolyte Energy Drink', sku: 'DRK-01', category: 'drinks', pricePkr: 200, costPkr: 120, stockQty: 60 },
      { name: 'Padded Lifting Gloves', sku: 'ACC-01', category: 'accessories', pricePkr: 1200, costPkr: 700, stockQty: 15 },
      { name: 'GymSmart Shaker Bottle', sku: 'MRC-01', category: 'merchandise', pricePkr: 850, costPkr: 450, stockQty: 25 },
    ],
  });

  await seedGym({
    gymName: 'Iron Hub Karachi',
    city: 'Karachi',
    owner: { name: 'Nadia Hussain', email: 'owner@ironhub.demo' },
    staff: null,
    memberSeed: [
      {
        fullName: 'Zain Ali',
        phone: '0311-8888888',
        email: 'zain.ali@example.com',
        planIndex: 0,
        startOffset: -5,
        joinOffset: -5,
        paymentStatus: 'paid',
        method: 'cash',
        attendToday: true,
      },
      {
        fullName: 'Sara Qureshi',
        phone: '0312-9999999',
        email: 'sara.q@example.com',
        planIndex: 1,
        startOffset: -70,
        joinOffset: -70,
        paymentStatus: 'paid',
        method: 'easypaisa',
        attendToday: false,
      },
    ],
  });

  console.log('Seed complete. Fictional demo accounts (password: Demo@12345):');
  console.log('  FitZone owner: owner@fitzone.demo');
  console.log('  FitZone staff: staff@fitzone.demo  (no payments/finance access)');
  console.log('  Iron Hub owner: owner@ironhub.demo  (second gym — isolation test)');
  await mongoose.disconnect();
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  run().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
