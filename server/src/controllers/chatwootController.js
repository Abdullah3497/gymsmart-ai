import { asyncHandler } from '../utils/asyncHandler.js';
import {
  chatwootApiError,
  listMemberChatwootMessages,
  processChatwootWebhook,
  requeueFailedInboundForMember,
  retryChatwootSync,
  syncMemberContact,
} from '../services/chatwoot.js';

export const syncMemberContactRecord = asyncHandler(async (req, res) => {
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
