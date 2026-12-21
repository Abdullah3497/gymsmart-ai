import bcrypt from 'bcryptjs';
import { Gym, User, OWNER_PERMISSIONS } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { requireFields } from '../middleware/validate.js';
import { signToken, sanitizeUser } from '../middleware/auth.js';
import { logActivity } from '../services/activity.js';
import { generateUniqueGymSlug } from '../services/gymSlug.js';

export const registerValidators = requireFields([
  'gymName',
  'ownerName',
  'email',
  'password',
]);

export const register = asyncHandler(async (req, res) => {
  const { gymName, ownerName, email, password, phone, city, address } = req.body;
  if (String(password).length < 8) {
    throw new AppError('Password must be at least 8 characters', 400);
  }

  const exists = await User.findOne({ email: String(email).toLowerCase() });
  if (exists) throw new AppError('An account with this email already exists', 409);

  const slug = await generateUniqueGymSlug(gymName);
  const gym = await Gym.create({
    name: gymName,
    slug,
    phone: phone || '',
    whatsappNumber: phone || '',
    // The gym's public contact email starts blank: the owner's login email is private and is
    // only shown publicly if the owner enters a contact email in Settings.
    email: '',
    city: city || '',
    address: address || '',
    subscriptionPlan: 'starter',
  });

  const passwordHash = await bcrypt.hash(password, 10);
  const user = await User.create({
    gym: gym._id,
    name: ownerName,
    email,
    passwordHash,
    role: 'owner',
    permissions: OWNER_PERMISSIONS,
  });

  await logActivity(gym._id, user._id, 'Registered gym', 'Gym', gym._id, { gymName });

  const token = signToken(user);
  res.status(201).json({
    token,
    user: sanitizeUser(user),
    gym,
  });
});

export const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) throw new AppError('Email and password are required', 400);

  const user = await User.findOne({ email: String(email).toLowerCase() });
  if (!user) throw new AppError('Invalid email or password', 401);
  if (!user.isActive) throw new AppError('This account has been deactivated', 403);

  const ok = await user.comparePassword(password);
  if (!ok) throw new AppError('Invalid email or password', 401);

  const gym = await Gym.findById(user.gym);
  const token = signToken(user);
  res.json({ token, user: sanitizeUser(user), gym });
});

export const me = asyncHandler(async (req, res) => {
  const gym = await Gym.findById(req.gymId);
  res.json({ user: sanitizeUser(req.user), gym });
});
