import { ActivityLog } from '../models/index.js';

export async function logActivity(gymId, userId, action, entityType, entityId, meta = {}) {
  await ActivityLog.create({
    gym: gymId,
    user: userId || null,
    action,
    entityType,
    entityId: entityId ? String(entityId) : '',
    meta,
  });
}
