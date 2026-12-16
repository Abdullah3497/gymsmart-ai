import { MembershipPlan } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { logActivity } from '../services/activity.js';

function normalizeBenefits(benefits) {
  if (!Array.isArray(benefits)) return [];
  return benefits
    .map((b) => String(b || '').trim())
    .filter(Boolean)
    .slice(0, 20);
}

export const listPlans = asyncHandler(async (req, res) => {
  const { includeInactive } = req.query;
  const filter = { gym: req.gymId };
  if (includeInactive !== 'true') filter.isActive = true;
  const plans = await MembershipPlan.find(filter).sort({ pricePkr: 1 });
  res.json(plans);
});

export const createPlan = asyncHandler(async (req, res) => {
  const { name, durationDays, pricePkr, description, benefits, isActive } = req.body;
  if (!name || !durationDays || pricePkr === undefined) {
    throw new AppError('Name, duration, and price are required', 400);
  }
  const plan = await MembershipPlan.create({
    gym: req.gymId,
    name,
    durationDays: Number(durationDays),
    pricePkr: Number(pricePkr),
    description: description || '',
    benefits: normalizeBenefits(benefits),
    isActive: isActive !== false,
  });
  await logActivity(req.gymId, req.user._id, 'Created plan', 'MembershipPlan', plan._id, { name });
  res.status(201).json(plan);
});

export const updatePlan = asyncHandler(async (req, res) => {
  const plan = await MembershipPlan.findOne({ _id: req.params.id, gym: req.gymId });
  if (!plan) throw new AppError('Plan not found', 404);
  const { name, durationDays, pricePkr, description, benefits, isActive } = req.body;
  if (name !== undefined) plan.name = name;
  if (durationDays !== undefined) plan.durationDays = Number(durationDays);
  if (pricePkr !== undefined) plan.pricePkr = Number(pricePkr);
  if (description !== undefined) plan.description = description;
  if (benefits !== undefined) plan.benefits = normalizeBenefits(benefits);
  if (isActive !== undefined) plan.isActive = Boolean(isActive);
  await plan.save();
  await logActivity(req.gymId, req.user._id, 'Updated plan', 'MembershipPlan', plan._id);
  res.json(plan);
});
