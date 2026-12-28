import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  requireAnyPermission,
  requireAuth,
  requireMember,
  requirePermission,
  requireRole,
  requireWorkspaceUser,
} from '../middleware/auth.js';
import * as auth from '../controllers/authController.js';
import * as dashboard from '../controllers/dashboardController.js';
import * as members from '../controllers/memberController.js';
import * as plans from '../controllers/planController.js';
import * as attendance from '../controllers/attendanceController.js';
import * as payments from '../controllers/paymentController.js';
import * as renewals from '../controllers/renewalController.js';
import * as staff from '../controllers/staffController.js';
import * as settings from '../controllers/settingsController.js';
import * as ai from '../controllers/aiController.js';
import * as integrations from '../controllers/integrationController.js';
import * as chatwoot from '../controllers/chatwootController.js';
import * as pub from '../controllers/publicController.js';
import * as portal from '../controllers/portalController.js';
import * as pos from '../controllers/posController.js';
import * as reports from '../controllers/reportController.js';
import * as trainers from '../controllers/trainerController.js';
import * as gallery from '../controllers/galleryController.js';

const router = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 1000 : 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many authentication attempts, please try again later.' },
});

const publicInquiryLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 1000 : 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many inquiries submitted, please try again later.' },
});

const publicChatLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 1000 : 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many chat requests, please try again later.' },
});

// Public Storefront Routes
router.get('/public/gyms', pub.listPublicGyms);
router.get('/public/gyms/:slug', pub.getPublicGym);
router.get('/public/gallery/:id', gallery.serveGalleryImage);
router.post('/public/gyms/:slug/inquiries', publicInquiryLimiter, pub.submitInquiry);
router.post('/public/gyms/:slug/chat', publicChatLimiter, pub.publicChat);

// Member Portal Routes
router.post('/portal/login', authLimiter, portal.portalLogin);
router.get('/portal/me', requireAuth, requireMember, portal.portalMe);
router.patch('/portal/profile', requireAuth, requireMember, portal.portalUpdateProfile);
router.post('/portal/password', requireAuth, requireMember, portal.portalChangePassword);
router.get('/portal/plans', requireAuth, requireMember, portal.portalPlans);
router.get('/portal/attendance', requireAuth, requireMember, portal.portalAttendance);
router.get('/portal/payments', requireAuth, requireMember, portal.portalPayments);
router.get('/portal/renewals', requireAuth, requireMember, portal.portalListRenewals);
router.post('/portal/renewals', requireAuth, requireMember, portal.portalCreateRenewalRequest);
router.delete('/portal/renewals/:id', requireAuth, requireMember, portal.portalCancelRenewalRequest);

// Owner & Staff Auth
router.post('/auth/register', authLimiter, auth.registerValidators, auth.register);
router.post('/auth/login', authLimiter, auth.login);
router.get('/auth/me', requireAuth, requireWorkspaceUser, auth.me);

router.get('/dashboard', requireAuth, requireWorkspaceUser, dashboard.overview);

router.get('/plans', requireAuth, requireWorkspaceUser, plans.listPlans);
router.post('/plans', requireAuth, requireWorkspaceUser, requirePermission('plans'), plans.createPlan);
router.patch('/plans/:id', requireAuth, requireWorkspaceUser, requirePermission('plans'), plans.updatePlan);

router.get('/members', requireAuth, requireWorkspaceUser, requirePermission('members'), members.listMembers);
router.post('/members', requireAuth, requireWorkspaceUser, requirePermission('members'), members.createMember);
router.get('/members/:id', requireAuth, requireWorkspaceUser, requirePermission('members'), members.getMember);
router.get('/members/:id/messages', requireAuth, requireWorkspaceUser, requirePermission('members'), members.getMemberMessages);
router.patch('/members/:id', requireAuth, requireWorkspaceUser, requirePermission('members'), members.updateMember);
router.post('/members/:id/portal-access', requireAuth, requireWorkspaceUser, requirePermission('members'), members.setPortalAccess);
router.post('/members/:id/archive', requireAuth, requireWorkspaceUser, requirePermission('members'), members.archiveMember);
router.delete('/members/:id', requireAuth, requireWorkspaceUser, requirePermission('members'), members.deleteMember);
router.post('/members/:id/renew', requireAuth, requireWorkspaceUser, requirePermission('renewals'), members.renewMember);
router.post('/members/:id/memberships/:membershipId/cancel', requireAuth, requireWorkspaceUser, requirePermission('renewals'), members.cancelMemberMembership);
router.post('/members/:id/freeze', requireAuth, requireWorkspaceUser, requirePermission('renewals'), members.freezeMemberMembership);
router.post('/members/:id/memberships/:membershipId/freezes/:freezeId/end', requireAuth, requireWorkspaceUser, requirePermission('renewals'), members.endMemberFreeze);
router.get('/members/:id/eligibility', requireAuth, requireWorkspaceUser, requirePermission('attendance'), members.memberEligibility);

router.get('/inquiries', requireAuth, requireWorkspaceUser, requirePermission('members'), pub.listInquiries);
router.patch('/inquiries/:id', requireAuth, requireWorkspaceUser, requirePermission('members'), pub.updateInquiryStatus);
router.post('/inquiries/:id/convert', requireAuth, requireWorkspaceUser, requirePermission('members'), pub.convertInquiry);
router.get('/inquiries/:id/messages', requireAuth, requireWorkspaceUser, requirePermission('members'), pub.getInquiryThread);
router.post('/inquiries/:id/reply', requireAuth, requireWorkspaceUser, requirePermission('members'), pub.replyInquiry);

router.post('/attendance/check-in', requireAuth, requireWorkspaceUser, requirePermission('attendance'), attendance.checkIn);
router.post('/attendance/:id/check-out', requireAuth, requireWorkspaceUser, requirePermission('attendance'), attendance.checkOut);
router.get('/attendance', requireAuth, requireWorkspaceUser, requirePermission('attendance'), attendance.listAttendance);
router.get('/attendance/stats', requireAuth, requireWorkspaceUser, requirePermission('attendance'), attendance.attendanceStats);

router.get('/payments', requireAuth, requireWorkspaceUser, requirePermission('payments'), payments.listPayments);
router.post('/payments', requireAuth, requireWorkspaceUser, requirePermission('payments'), payments.createPayment);
// Voids and refunds keep the original payment; owner only.
router.post('/payments/:id/void', requireAuth, requireWorkspaceUser, requireRole('owner'), payments.voidPaymentRecord);
router.post('/payments/:id/refund', requireAuth, requireWorkspaceUser, requireRole('owner'), payments.refundPaymentRecord);
router.get('/payments/outstanding', requireAuth, requireWorkspaceUser, requirePermission('payments'), payments.outstanding);
router.get('/payments/monthly-report', requireAuth, requireWorkspaceUser, requirePermission('payments'), payments.monthlyReport);

router.get('/pos/products', requireAuth, requireWorkspaceUser, requirePermission('pos'), pos.listProducts);
router.post('/pos/products', requireAuth, requireWorkspaceUser, requirePermission('pos'), pos.createProduct);
router.patch('/pos/products/:id', requireAuth, requireWorkspaceUser, requirePermission('pos'), pos.updateProduct);
router.delete('/pos/products/:id', requireAuth, requireWorkspaceUser, requirePermission('pos'), pos.deleteProduct);
router.get('/pos/sales', requireAuth, requireWorkspaceUser, requirePermission('pos'), pos.listSales);
router.post('/pos/sales', requireAuth, requireWorkspaceUser, requirePermission('pos'), pos.createSale);
router.get('/pos/sales/:id', requireAuth, requireWorkspaceUser, requirePermission('pos'), pos.getSale);

router.get('/renewals', requireAuth, requireWorkspaceUser, requirePermission('renewals'), renewals.renewalDashboard);
router.post('/renewals/generate', requireAuth, requireWorkspaceUser, requirePermission('renewals'), renewals.generateReminder);
router.post('/renewals/follow-ups/:id/approve', requireAuth, requireWorkspaceUser, requirePermission('renewals'), renewals.approveFollowUp);
router.post('/renewals/follow-ups/:id/reject', requireAuth, requireWorkspaceUser, requirePermission('renewals'), renewals.rejectFollowUp);
router.patch('/renewals/follow-ups/:id', requireAuth, requireWorkspaceUser, requirePermission('renewals'), renewals.updateFollowUp);
router.post('/renewals/outbox/:id/cancel', requireAuth, requireWorkspaceUser, requirePermission('renewals'), renewals.cancelOutboxMessage);
router.post('/renewals/run-expiry-check', requireAuth, requireWorkspaceUser, requirePermission('renewals'), renewals.runExpiryCheck);
router.post('/renewals/requests/:id/approve', requireAuth, requireWorkspaceUser, requirePermission('renewals'), renewals.approveRenewalRequest);
router.post('/renewals/requests/:id/reject', requireAuth, requireWorkspaceUser, requirePermission('renewals'), renewals.rejectRenewalRequest);

router.post('/integrations/n8n/dispatch', integrations.n8nDispatch);
router.post('/integrations/n8n/callback', integrations.n8nCallback);
router.post('/integrations/waha/webhook', integrations.wahaWebhook);
router.get(
  '/integrations/messages',
  requireAuth,
  requireWorkspaceUser,
  requirePermission('renewals'),
  integrations.listMessages
);
router.get(
  '/integrations/renewal-outbox/attention',
  requireAuth,
  requireWorkspaceUser,
  requirePermission('renewals'),
  integrations.renewalOutboxAttention
);
router.post(
  '/integrations/renewal-outbox/:outboxId/reconcile',
  requireAuth,
  requireWorkspaceUser,
  requirePermission('renewals'),
  integrations.reconcileRenewalOutbox
);
router.post(
  '/integrations/renewal-outbox/:outboxId/retry',
  requireAuth,
  requireWorkspaceUser,
  requirePermission('renewals'),
  integrations.retryWahaOutbox
);
router.post(
  '/integrations/n8n/outbox/:outboxId/retry',
  requireAuth,
  requireWorkspaceUser,
  requirePermission('renewals'),
  integrations.retryN8nEvent
);
router.post('/integrations/chatwoot/webhook', chatwoot.chatwootWebhook);
router.post(
  '/integrations/chatwoot/members/:memberId/sync',
  requireAuth,
  requireWorkspaceUser,
  requirePermission('members'),
  chatwoot.syncMemberContactRecord
);
router.get(
  '/integrations/chatwoot/members/:memberId/messages',
  requireAuth,
  requireWorkspaceUser,
  requirePermission('members'),
  chatwoot.memberMessages
);
router.post(
  '/integrations/chatwoot/outbox/:outboxId/retry',
  requireAuth,
  requireWorkspaceUser,
  requirePermission('renewals'),
  chatwoot.retryOutboundSync
);

// Trainers (trainers are gym records, not logins). Managing them needs the "trainers" permission.
const trainerAccess = [requireAuth, requireWorkspaceUser, requirePermission('trainers')];
router.get('/trainers', ...trainerAccess, trainers.listTrainers);
router.post('/trainers', ...trainerAccess, trainers.createTrainer);
router.get('/trainers/report', ...trainerAccess, trainers.trainerReport);
router.get('/trainers/member-options', ...trainerAccess, trainers.memberOptions);
router.get('/trainer-attendance', ...trainerAccess, trainers.dailyTrainerAttendance);
router.get('/trainer-attendance/monthly', ...trainerAccess, trainers.monthlyTrainerAttendance);
router.get('/trainers/:id', ...trainerAccess, trainers.getTrainer);
router.patch('/trainers/:id', ...trainerAccess, trainers.updateTrainer);
router.post('/trainers/:id/archive', ...trainerAccess, trainers.archiveTrainer);
router.post('/trainers/:id/restore', ...trainerAccess, trainers.restoreTrainer);
router.post('/trainers/:id/check-in', ...trainerAccess, trainers.trainerCheckIn);
router.post('/trainers/:id/check-out', ...trainerAccess, trainers.trainerCheckOut);
router.get('/trainers/:id/attendance', ...trainerAccess, trainers.trainerAttendanceHistory);
router.get('/members/:id/trainer', requireAuth, requireWorkspaceUser, requireAnyPermission('members', 'trainers'), trainers.getMemberTrainer);
router.post('/members/:id/trainer', ...trainerAccess, trainers.assignMemberTrainer);
router.delete('/members/:id/trainer', ...trainerAccess, trainers.removeMemberTrainer);
router.get('/training-sessions', ...trainerAccess, trainers.listSessions);
router.post('/training-sessions', ...trainerAccess, trainers.createSession);
router.post('/training-sessions/:id/reschedule', ...trainerAccess, trainers.rescheduleSession);
router.post('/training-sessions/:id/complete', ...trainerAccess, trainers.completeSession);
router.post('/training-sessions/:id/missed', ...trainerAccess, trainers.markSessionMissed);
router.post('/training-sessions/:id/cancel', ...trainerAccess, trainers.cancelSession);
router.patch('/training-sessions/:id/notes', ...trainerAccess, trainers.updateSessionNotes);

router.get('/reports/finance', requireAuth, requireWorkspaceUser, requirePermission('reports'), reports.finance);
router.get('/exports/members.csv', requireAuth, requireWorkspaceUser, requirePermission('members'), reports.exportMembers);
router.get('/exports/payments.csv', requireAuth, requireWorkspaceUser, requirePermission('payments'), reports.exportPayments);
router.get('/exports/attendance.csv', requireAuth, requireWorkspaceUser, requirePermission('attendance'), reports.exportAttendance);
router.get('/exports/finance.csv', requireAuth, requireWorkspaceUser, requirePermission('reports'), reports.exportFinance);
router.get('/expenses', requireAuth, requireWorkspaceUser, requirePermission('payments'), reports.listExpenses);
router.post('/expenses', requireAuth, requireWorkspaceUser, requirePermission('payments'), reports.createExpense);
router.post('/expenses/:id/void', requireAuth, requireWorkspaceUser, requireRole('owner'), reports.voidExpense);
router.get('/notifications', requireAuth, requireWorkspaceUser, reports.listNotifications);
router.post('/notifications/read-all', requireAuth, requireWorkspaceUser, reports.readAllNotifications);
router.post('/notifications/:id/read', requireAuth, requireWorkspaceUser, reports.readNotification);

router.get('/staff', requireAuth, requireWorkspaceUser, requireRole('owner'), staff.listStaff);
router.post('/staff', requireAuth, requireWorkspaceUser, requireRole('owner'), staff.createStaff);
router.patch('/staff/:id', requireAuth, requireWorkspaceUser, requireRole('owner'), staff.updateStaff);
router.get('/staff/activity', requireAuth, requireWorkspaceUser, requireRole('owner'), staff.listStaffActivity);

router.patch('/settings/gym', requireAuth, requireWorkspaceUser, requireRole('owner'), settings.updateGym);
router.get('/settings/inquiry-alerts', requireAuth, requireWorkspaceUser, requireRole('owner'), settings.inquiryAlertStatus);
const galleryAccess = [requireAuth, requireWorkspaceUser, requireRole('owner')];
router.get('/settings/gallery', ...galleryAccess, gallery.listGallery);
router.post('/settings/gallery', ...galleryAccess, gallery.addGalleryImage);
router.post('/settings/gallery/reorder', ...galleryAccess, gallery.reorderGallery);
router.get('/settings/gallery/:id/image', ...galleryAccess, gallery.ownerGalleryImage);
router.patch('/settings/gallery/:id', ...galleryAccess, gallery.updateGalleryImage);
router.delete('/settings/gallery/:id', ...galleryAccess, gallery.deleteGalleryImage);
router.get('/settings/integrations/chatwoot', requireAuth, requireWorkspaceUser, requireRole('owner'), settings.getChatwootIntegration);
router.patch('/settings/integrations/chatwoot', requireAuth, requireWorkspaceUser, requireRole('owner'), settings.updateChatwootIntegration);
router.patch('/settings/profile', requireAuth, requireWorkspaceUser, settings.updateProfile);
router.post('/settings/password', requireAuth, requireWorkspaceUser, settings.changePassword);

router.get('/ai/tools', requireAuth, requireWorkspaceUser, requirePermission('ai'), ai.toolCatalog);
router.post('/ai/chat', requireAuth, requireWorkspaceUser, requirePermission('ai'), ai.chat);
router.get('/ai/conversations', requireAuth, requireWorkspaceUser, requirePermission('ai'), ai.listConversations);
router.get('/ai/conversations/:id', requireAuth, requireWorkspaceUser, requirePermission('ai'), ai.getConversation);
router.delete('/ai/conversations/:id', requireAuth, requireWorkspaceUser, requirePermission('ai'), ai.deleteConversation);
router.delete('/ai/conversations', requireAuth, requireWorkspaceUser, requirePermission('ai'), ai.clearConversations);
router.get('/ai/insights', requireAuth, requireWorkspaceUser, requirePermission('reports'), ai.insights);

export default router;
