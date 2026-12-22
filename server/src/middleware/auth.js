import jwt from 'jsonwebtoken';
import { Member, User, OWNER_PERMISSIONS } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

export function signToken(user) {
  return jwt.sign(
    { sub: user._id.toString(), gym: user.gym.toString(), role: user.role, tv: user.tokenVersion || 0 },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

export function signMemberToken(member) {
  return jwt.sign(
    { sub: member._id.toString(), gym: member.gym.toString(), role: 'member', tv: member.portalTokenVersion || 0 },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

export const requireAuth = asyncHandler(async (req, _res, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new AppError('Authentication required', 401);

  const payload = jwt.verify(token, process.env.JWT_SECRET);
  if (payload.role === 'member') {
    const member = await Member.findOne({ _id: payload.sub, gym: payload.gym });
    if (!member || !member.portalEnabled || member.membershipStatus === 'archived') {
      throw new AppError('Member portal access is inactive or not found', 401);
    }
    // Tokens issued before the last password change are no longer valid (missing tv = 0).
    if ((payload.tv || 0) !== (member.portalTokenVersion || 0)) {
      throw new AppError('Your session has ended. Please sign in again.', 401);
    }
    req.member = member;
    req.gymId = member.gym;
    req.authRole = 'member';
    return next();
  }

  const user = await User.findById(payload.sub).select('+passwordHash');
  if (!user || !user.isActive) throw new AppError('Account is inactive or not found', 401);
  if ((payload.tv || 0) !== (user.tokenVersion || 0)) {
    throw new AppError('Your session has ended. Please sign in again.', 401);
  }

  req.user = user;
  req.gymId = user.gym;
  req.authRole = user.role;
  next();
});

export function requireWorkspaceUser(req, _res, next) {
  if (!req.user || !['owner', 'staff'].includes(req.user.role)) {
    throw new AppError('Workspace access requires an owner or staff account', 403);
  }
  next();
}

export function requireMember(req, _res, next) {
  if (req.authRole !== 'member' || !req.member) {
    throw new AppError('Member portal access required', 403);
  }
  next();
}

export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      throw new AppError('You do not have permission to perform this action', 403);
    }
    next();
  };
}

export function requirePermission(key) {
  return (req, _res, next) => {
    if (!req.user) {
      throw new AppError('You do not have permission to perform this action', 403);
    }
    if (req.user.role === 'owner') return next();
    const granted = req.user.permissions?.[key];
    if (!granted) {
      throw new AppError(`Missing permission: ${key}`, 403);
    }
    next();
  };
}

/** Allows owners and staff holding any one of the listed permissions. */
export function requireAnyPermission(...keys) {
  return (req, _res, next) => {
    if (!req.user) throw new AppError('You do not have permission to perform this action', 403);
    if (req.user.role === 'owner') return next();
    if (!keys.some((key) => req.user.permissions?.[key])) {
      throw new AppError(`Missing permission: ${keys.join(' or ')}`, 403);
    }
    next();
  };
}

export function sanitizeUser(user) {
  const obj = user.toObject ? user.toObject() : { ...user };
  delete obj.passwordHash;
  if (obj.role === 'owner') {
    obj.permissions = OWNER_PERMISSIONS;
  }
  return obj;
}

export function sanitizeMember(member) {
  const obj = member.toObject ? member.toObject() : { ...member };
  delete obj.portalPasswordHash;
  return obj;
}
