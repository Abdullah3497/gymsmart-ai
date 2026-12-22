import bcrypt from 'bcryptjs';
import { ActivityLog, User } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { sanitizeUser } from '../middleware/auth.js';
import { logActivity } from '../services/activity.js';

const DEFAULT_STAFF_PERMS = {
  members: true,
  attendance: true,
  payments: false,
  plans: false,
  renewals: true,
  pos: false,
  reports: false,
  ai: false,
  staff: false,
  settings: false,
  trainers: false,
};

const ALLOWED_PERMISSION_KEYS = Object.keys(DEFAULT_STAFF_PERMS);

function pickPermissions(input) {
  if (!input || typeof input !== 'object') return {};
  const result = {};
  for (const key of ALLOWED_PERMISSION_KEYS) {
    if (key in input) result[key] = Boolean(input[key]);
  }
  return result;
}

export const listStaff = asyncHandler(async (req, res) => {
  const staff = await User.find({ gym: req.gymId }).select('-passwordHash').sort({ createdAt: -1 });
  res.json(staff.map(sanitizeUser));
});

export const createStaff = asyncHandler(async (req, res) => {
  const { name, email, password, permissions } = req.body;
  if (!name || !email || !password) throw new AppError('Name, email, and password are required', 400);
  if (String(password).length < 8) throw new AppError('Password must be at least 8 characters', 400);

  const exists = await User.findOne({ email: String(email).toLowerCase() });
  if (exists) throw new AppError('Email already in use', 409);

  const user = await User.create({
    gym: req.gymId,
    name,
    email,
    passwordHash: await bcrypt.hash(password, 10),
    role: 'staff',
    permissions: { ...DEFAULT_STAFF_PERMS, ...pickPermissions(permissions) },
  });
  await logActivity(req.gymId, req.user._id, 'Created staff account', 'User', user._id, {
    staffName: user.name,
  });
  res.status(201).json(sanitizeUser(user));
});

export const updateStaff = asyncHandler(async (req, res) => {
  const staff = await User.findOne({ _id: req.params.id, gym: req.gymId });
  if (!staff) throw new AppError('Staff member not found', 404);
  if (staff.role === 'owner' && req.user._id.toString() !== staff._id.toString()) {
    throw new AppError('Cannot modify another owner this way', 403);
  }

  const { name, email, isActive, permissions, password } = req.body;
  if (name !== undefined) staff.name = String(name).trim();
  if (email !== undefined) {
    const cleanEmail = String(email).trim().toLowerCase();
    if (!cleanEmail) throw new AppError('Email is required', 400);
    const clash = await User.findOne({ email: cleanEmail, _id: { $ne: staff._id } });
    if (clash) throw new AppError('Email already in use', 409);
    staff.email = cleanEmail;
  }
  if (password !== undefined && password !== '') {
    if (String(password).length < 8) throw new AppError('Password must be at least 8 characters', 400);
    staff.passwordHash = await bcrypt.hash(String(password), 10);
    staff.tokenVersion = (staff.tokenVersion || 0) + 1; // sign out existing sessions
  }
  if (isActive !== undefined) {
    if (staff.role === 'owner') throw new AppError('Owner accounts cannot be deactivated here', 400);
    staff.isActive = Boolean(isActive);
  }
  if (permissions && staff.role === 'staff') {
    staff.permissions = { ...staff.permissions.toObject(), ...pickPermissions(permissions) };
  }
  await staff.save();
  await logActivity(req.gymId, req.user._id, 'Updated staff account', 'User', staff._id, {
    staffName: staff.name,
    isActive: staff.isActive,
  });
  res.json(sanitizeUser(staff));
});

export const listStaffActivity = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 25));
  const filter = { gym: req.gymId };
  if (req.query.userId) filter.user = req.query.userId;
  if (req.query.entityType) filter.entityType = req.query.entityType;

  const [items, total] = await Promise.all([
    ActivityLog.find(filter)
      .populate('user', 'name email role')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    ActivityLog.countDocuments(filter),
  ]);

  res.json({ items, total, page, pages: Math.ceil(total / limit) || 1 });
});
