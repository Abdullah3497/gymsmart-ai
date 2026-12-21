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

function validatePlanFields({ name, durationDays, pricePkr, description }, { partial = false } = {}) {
  if (!partial || name !== undefined) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
      throw new AppError('Plan name is required (up to 80 characters)', 400);
    }
  }
  if (!partial || durationDays !== undefined) {
    const days = Number(durationDays);
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      throw new AppError('Duration must be a whole number of days between 1 and 3650', 400);
    }
  }
  if (!partial || pricePkr !== undefined) {
    const price = Number(pricePkr);
    if (pricePkr === '' || pricePkr === null || !Number.isFinite(price) || price < 0 || price > 10000000) {
      throw new AppError('Price must be a number of rupees from 0 to 10,000,000', 400);
    }
  }
  if (description !== undefined && (typeof description !== 'string' || description.length > 1000)) {
    throw new AppError('Description must be text of up to 1000 characters', 400);
  }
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
  validatePlanFields(req.body || {});
  const plan = await MembershipPlan.create({
    gym: req.gymId,
    name: name.trim(),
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
  validatePlanFields(req.body || {}, { partial: true });
  if (name !== undefined) plan.name = name.trim();
  if (durationDays !== undefined) plan.durationDays = Number(durationDays);
  if (pricePkr !== undefined) plan.pricePkr = Number(pricePkr);
  if (description !== undefined) plan.description = description;
  if (benefits !== undefined) plan.benefits = normalizeBenefits(benefits);
  if (isActive !== undefined) plan.isActive = Boolean(isActive);
  await plan.save();
  await logActivity(req.gymId, req.user._id, 'Updated plan', 'MembershipPlan', plan._id);
  res.json(plan);
});
