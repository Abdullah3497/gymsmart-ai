import { backgroundWorkersEnabled } from './config/env.js';
import { startChatwootSyncWorker } from './services/chatwoot.js';
import { startCustomerMessageWorker } from './services/customerMessages.js';
import { startEmailReplyWorker } from './services/emailReplies.js';
import { startAutomationWorker } from './services/automations.js';
import { startDailyJobsWorker } from './services/dailyJobs.js';
import { startN8nDeliveryWorker } from './services/n8nWebhook.js';
import { startRenewalRecoveryWorker } from './services/renewalRecovery.js';

const DEFAULT_STARTERS = {
  dailyJobs: startDailyJobsWorker,
  n8nDelivery: startN8nDeliveryWorker,
  chatwootSync: startChatwootSyncWorker,
  renewalRecovery: startRenewalRecoveryWorker,
  customerMessages: startCustomerMessageWorker,
  emailReplies: startEmailReplyWorker,
  automations: startAutomationWorker,
};

// Workers that reach the gym's locally hosted messaging services (n8n, WAHA, Chatwoot).
export const MESSAGING_WORKERS = ['n8nDelivery', 'chatwootSync', 'renewalRecovery', 'customerMessages', 'emailReplies', 'automations'];

/**
 * Start the background workers for this instance and return the names started.
 * The daily routine only touches the database and claims each Pakistan day atomically per gym,
 * so it always runs (several instances cannot run it twice). The messaging workers run only when
 * BACKGROUND_WORKERS is on; a hosted copy turns them off so it never contacts the laptop-hosted
 * services, and approved messages wait in the database for the local instance to deliver.
 */
export function startBackgroundWorkers({ env = process.env, starters = DEFAULT_STARTERS } = {}) {
  const names = ['dailyJobs', ...(backgroundWorkersEnabled(env) ? MESSAGING_WORKERS : [])];
  for (const name of names) starters[name]();
  return names;
}
