// Server-side Flagsmith (official Node SDK, server key). The server uses it to
//   1. read the store's content from Flagsmith (store_catalog, subscription_offer), and
//   2. send the revenue events (purchase_completed, subscription_created) once a
//      payment is confirmed, against the shopper's Flagsmith identity.
import { Flagsmith } from '@flagsmith/nodejs';
import { readEnvFile } from '../scripts/lib/flagsmith-api.mjs';
import { FLAGS, parseJsonFlag } from '../shared/pricing.js';

const env = { ...readEnvFile('.env'), ...process.env };
if (!env.FLAGSMITH_SERVER_KEY) throw new Error('Missing FLAGSMITH_SERVER_KEY in .env. Run `npm run bootstrap`.');

export const flagsmith = new Flagsmith({
  environmentKey: env.FLAGSMITH_SERVER_KEY,
  apiUrl: env.FLAGSMITH_API_URL,
  enableEvents: true,
  // Self-hosted: events go to our own instance, not Flagsmith Cloud.
  eventProcessorConfig: { eventsApiUrl: env.FLAGSMITH_EVENTS_URL },
});

// Re-read the flags at most every 10 s, so edits in Flagsmith show up quickly
// without one API call per order.
let cache = { at: 0, value: null };

export async function getStoreConfig() {
  if (cache.value && Date.now() - cache.at < 10_000) return cache.value;
  const flags = await flagsmith.getEnvironmentFlags();
  const value = {
    catalog: parseJsonFlag(flags.getFeatureValue(FLAGS.catalog), FLAGS.catalog),
    offer: parseJsonFlag(flags.getFeatureValue(FLAGS.offer), FLAGS.offer),
  };
  cache = { at: Date.now(), value };
  return value;
}
