#!/usr/bin/env node
// Simulated shoppers (allowed for Track 01). Each one is a new Flagsmith identity
// (sim_<run>_<n>, trait traffic=simulated):
//
//   1. getExperimentFlag()  Flagsmith buckets the shopper into a placement and
//                           records a real exposure, exactly like the store does
//   2. behaviour model      simulator/model.json decides what the shopper does
//   3. events               subscription_selected via the Node SDK; payments go to
//                           the SubBoost server (POST /api/orders), which confirms
//                           the demo payment and sends purchase_completed and
//                           subscription_created, the same code path as the store;
//                           unpaid checkouts go to POST /api/abandon
//
// Products, prices and the offer come from Flagsmith (store_catalog,
// subscription_offer), not from this file.
//
//   npm run simulate                 visitors from simulator/model.json (server must be running: npm run dev)
//   npm run simulate -- 600          override the number of visitors
//   npm run simulate -- --dry 20000  behaviour model only: no exposures, no events, no server
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Flagsmith } from '@flagsmith/nodejs';
import { ROOT, readEnvFile } from './lib/flagsmith-api.mjs';
import { EVENTS, FLAGS, PLACEMENTS, parseJsonFlag, priceOrder } from '../shared/pricing.js';

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const model = JSON.parse(readFileSync(resolve(ROOT, 'simulator/model.json'), 'utf8'));
const visitors = Number(args.find((a) => /^\d+$/.test(a)) ?? model.visitors);

const env = { ...readEnvFile('.env'), ...process.env };
if (!env.FLAGSMITH_SERVER_KEY) throw new Error('Missing FLAGSMITH_SERVER_KEY in .env. Run `npm run bootstrap`.');
const STORE_URL = env.SUBBOOST_URL ?? `http://localhost:${env.PORT ?? 5190}`;

const flagsmith = new Flagsmith({
  environmentKey: env.FLAGSMITH_SERVER_KEY,
  apiUrl: env.FLAGSMITH_API_URL,
  enableEvents: true,
  eventProcessorConfig: { eventsApiUrl: env.FLAGSMITH_EVENTS_URL },
});

// The store's content, from Flagsmith.
const storeFlags = await flagsmith.getEnvironmentFlags();
const catalog = parseJsonFlag(storeFlags.getFeatureValue(FLAGS.catalog), FLAGS.catalog);
const offer = parseJsonFlag(storeFlags.getFeatureValue(FLAGS.offer), FLAGS.offer);

// ---------------------------------------------------------------------------
// Behaviour model (deterministic per identity, so a re-run behaves the same)
// ---------------------------------------------------------------------------

function rngFor(identifier) {
  let a = createHash('sha256').update(identifier).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rng, list) => list[Math.floor(rng() * list.length) % list.length];

/** One shopper's journey. Returns what happened; `send` performs the side effects. */
function journey(identifier, placement) {
  const rng = rngFor(identifier);
  const { funnel, optInWhenShown: optIn, effects, basket } = model;
  const steps = { selected: false, added: false, checkout: false, pays: false, declined: false, subscription: null };
  const frequencyWeeks = offer.default_frequency_weeks;

  // Product page: everyone lands on one.
  const product = pick(rng, catalog.products);
  const items = [{ productId: product.id, qty: rng() < basket.secondBagChance ? 2 : 1 }];
  if (placement === 'product_page' && rng() < optIn.product_page) {
    steps.selected = true;
    steps.subscription = { frequencyWeeks };
  }
  steps.added = rng() < (steps.selected ? effects.pdpOptInAddToCart : funnel.addToCart);
  if (!steps.added) return { ...steps, items };
  if (rng() < basket.extraProductChance) {
    const other = pick(rng, catalog.products.filter((p) => p.id !== product.id));
    if (other) items.push({ productId: other.id, qty: 1 });
  }

  // Cart
  if (placement === 'cart' && rng() < optIn.cart) {
    steps.selected = true;
    steps.subscription = { frequencyWeeks };
  }
  if (placement === 'product_page' && steps.subscription && rng() >= effects.keepSubscriptionInCart) {
    steps.subscription = null; // removed it in the cart
  }
  steps.checkout = rng() < funnel.checkoutGivenCart;
  if (!steps.checkout) return { ...steps, items };

  // Checkout
  let payRate = funnel.payGivenCheckout;
  if (placement === 'checkout') {
    if (rng() < optIn.checkout) {
      steps.selected = true;
      steps.subscription = { frequencyWeeks };
    } else {
      payRate -= effects.checkoutOfferFriction;
    }
  }
  steps.pays = rng() < payRate;
  steps.declined = steps.pays && rng() < model.paymentDeclineRate;
  return { ...steps, items };
}

// ---------------------------------------------------------------------------
// Tally
// ---------------------------------------------------------------------------

const tally = Object.fromEntries(
  PLACEMENTS.map((p) => [p, { visitors: 0, selected: 0, purchases: 0, subscriptions: 0, revenue: 0, mrr: 0, abandoned: 0 }]),
);

function record(placement, j, order) {
  const t = tally[placement];
  t.visitors++;
  if (j.selected) t.selected++;
  if (j.checkout && !(j.pays && !j.declined)) t.abandoned++;
  if (order) {
    t.purchases++;
    t.revenue += order.total;
    if (order.subscription) {
      t.subscriptions++;
      t.mrr += order.subscription.monthlyValue;
    }
  }
}

function printTally(title) {
  const rate = (x, n) => `${((x / n) * 100).toFixed(1)}%`.padStart(7);
  const money = (x, n) => `₹${(x / n).toFixed(2)}`.padStart(10);
  console.log(title);
  console.log('  placement      visitors  selected  subscribed  purchased  abandoned  ₹ paid/visitor  ₹ MRR/visitor');
  for (const [p, t] of Object.entries(tally)) {
    if (!t.visitors) continue;
    console.log(
      `  ${p.padEnd(13)} ${String(t.visitors).padStart(9)}  ${rate(t.selected, t.visitors)}  ${rate(t.subscriptions, t.visitors).padStart(10)}  ${rate(t.purchases, t.visitors).padStart(9)}  ${rate(t.abandoned, t.visitors).padStart(9)}  ${money(t.revenue, t.visitors).padStart(14)}  ${money(t.mrr, t.visitors).padStart(13)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

const run = randomUUID().slice(0, 8);

if (dry) {
  for (let i = 0; i < visitors; i++) {
    for (const placement of PLACEMENTS) {
      const j = journey(`dry_${run}_${i}`, placement);
      const paid = j.pays && !j.declined;
      record(placement, j, paid ? priceOrder({ items: j.items, subscription: j.subscription }, catalog, offer) : null);
    }
  }
  printTally(`Behaviour model only (no Flagsmith events), ${visitors} visitors per placement:`);
  await flagsmith.close();
  process.exit(0);
}

async function post(path, body) {
  try {
    const res = await fetch(`${STORE_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  } catch {
    throw new Error(`Can't reach the SubBoost server at ${STORE_URL}. Start it with \`npm run dev\`.`);
  }
}

// Fail fast if the server isn't up.
await post('/api/orders', {}).catch((e) => {
  console.error(e.message);
  process.exit(1);
});

let notEnrolled = 0;
async function visit(i) {
  const identifier = `sim_${run}_${i}`;
  // Same call as the store's useExperiment: variant + exposure. The trait marks the identity as simulated.
  const flag = await flagsmith.getExperimentFlag(FLAGS.placement, identifier, { traffic: 'simulated' });
  if (!flag.experiment?.inExperiment) notEnrolled++;
  const placement = PLACEMENTS.includes(flag.value) ? flag.value : 'product_page';
  const j = journey(identifier, placement);
  const metadata = { placement, source: 'simulated' };

  if (j.selected) {
    flagsmith.trackEvent(EVENTS.subscriptionSelected, {
      identifier,
      metadata: { ...metadata, frequency_weeks: offer.default_frequency_weeks },
    });
  }
  let order = null;
  if (j.pays) {
    const res = await post('/api/orders', {
      identity: identifier,
      items: j.items,
      subscription: j.subscription,
      payment: { method: j.declined ? 'test_decline' : 'test_success' },
    });
    if (res.status === 201) order = res.body.order;
  }
  if (j.checkout && !order) await post('/api/abandon', { identity: identifier, placement });
  record(placement, j, order);
}

let next = 0;
let done = 0;
const started = Date.now();
await Promise.all(
  Array.from({ length: model.concurrency }, async () => {
    while (next < visitors) {
      await visit(next++);
      if (++done % 200 === 0) process.stdout.write(`  ${done}/${visitors} visitors\n`);
    }
  }),
);
await flagsmith.flushEvents();
await flagsmith.close();

printTally(`\nSimulated ${visitors} visitors through Flagsmith (run ${run}, ${((Date.now() - started) / 1000).toFixed(0)} s):`);
if (notEnrolled) console.log(`\n⚠ ${notEnrolled} visitors were not enrolled (is the experiment running?). No exposure was recorded for them.`);
console.log('\nFlagsmith processes events in the background. In a minute, run `npm run experiment:results` or press "Refresh from Flagsmith" on /dashboard.');
