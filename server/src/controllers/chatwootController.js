import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../utils/AppError.js';
import { backgroundWorkersEnabled } from '../config/env.js';
import {
  chatwootApiError,
  listMemberChatwootMessages,
  processChatwootWebhook,
  requeueFailedInboundForMember,
  retryChatwootSync,
  syncMemberContact,
} from '../services/chatwoot.js';

export const LOCAL_ONLY_MESSAGE =
  'Chatwoot and WhatsApp run on the gym\'s own server, which this online version does not connect to. Use the app on the gym\'s computer to sync contacts.';

export const syncMemberContactRecord = asyncHandler(async (req, res) => {
  // A hosted copy (BACKGROUND_WORKERS=false) cannot reach the locally hosted Chatwoot.
  if (!backgroundWorkersEnabled()) throw new AppError(LOCAL_ONLY_MESSAGE, 503);
  try {
    const contact = await syncMemberContact({
      gymId: req.gymId,
      memberId: req.params.memberId,
    });
    const requeuedReplies = await requeueFailedInboundForMember({
      gymId: req.gymId,
      memberId: contact.member,
    });
    res.json({
      ok: true,
      status: contact.status,
      contactId: contact.contactId,
      requeuedReplies,
    });
  } catch (error) {
    throw chatwootApiError(error);
  }
});

export const memberMessages = asyncHandler(async (req, res) => {
  const result = await listMemberChatwootMessages({
    gymId: req.gymId,
    memberId: req.params.memberId,
    page: req.query.page,
    limit: req.query.limit,
  });
  res.json(result);
});

export const retryOutboundSync = asyncHandler(async (req, res) => {
  try {
    const job = await retryChatwootSync({
      gymId: req.gymId,
      outboxId: req.params.outboxId,
    });
    res.json({ ok: true, status: job.status, jobId: job._id });
  } catch (error) {
    throw chatwootApiError(error);
  }
});

export const chatwootWebhook = asyncHandler(async (req, res) => {
  const result = await processChatwootWebhook(req);
  res.json(result);
});
