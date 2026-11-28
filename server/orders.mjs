// POST /api/orders: prices the cart from Flagsmith data, runs a demo payment and,
// only when the payment is approved, records the revenue events in Flagsmith.
//
// Revenue events are sent here, by the server, after payment confirmation, and
// not from the browser: a button click is not a purchase, and the browser can't
// be trusted with prices. The amount sent is the server's own total.
import { randomBytes } from 'node:crypto';
import { EVENTS, priceOrder } from '../shared/pricing.js';
import { flagsmith, getStoreConfig } from './flagsmith.mjs';

// Browser shoppers are web_<uuid>; simulated ones sim_<run>_<n>.
const IDENTITY = /^(web|sim)_[A-Za-z0-9_-]{4,80}$/;

/**
 * Demo payment gateway. No card data is collected or charged: the checkout
 * offers two test methods, one approved and one declined, so the decline path
 * (and the abandonment it can cause) is real code too.
 */
function authorizeDemoPayment(method) {
  if (method === 'test_success') return { approved: true };
  if (method === 'test_decline') return { approved: false, reason: 'The test card was declined.' };
  return { approved: false, reason: 'Choose a payment method.' };
}

export async function createOrder(body) {
  const { identity, items, subscription, payment } = body ?? {};
  if (!IDENTITY.test(String(identity))) return { status: 400, body: { error: 'Missing or invalid shopper identity.' } };

  const { catalog, offer } = await getStoreConfig();
  const order = priceOrder({ items, subscription }, catalog, offer);
  if (!order.lines.length) return { status: 400, body: { error: 'The cart is empty.' } };

  const auth = authorizeDemoPayment(payment?.method);
  if (!auth.approved) return { status: 402, body: { status: 'declined', reason: auth.reason } };

  const orderId = `BRW-${randomBytes(3).toString('hex').toUpperCase()}`;
  const metadata = {
    order_id: orderId,
    source: identity.startsWith('sim_') ? 'simulated' : 'web',
    items: order.lines.reduce((n, l) => n + l.qty, 0),
    subscription: Boolean(order.subscription),
    payment: 'demo',
  };
  // Guardrail metrics: Revenue per visitor (mean of value) and Purchase completed (occurrence).
  flagsmith.trackEvent(EVENTS.purchaseCompleted, { identifier: identity, value: order.total, metadata });
  if (order.subscription) {
    // Primary metric (occurrence) and New recurring revenue per visitor (mean of value).
    flagsmith.trackEvent(EVENTS.subscriptionCreated, {
      identifier: identity,
      value: order.subscription.monthlyValue,
      metadata: { ...metadata, frequency_weeks: order.subscription.frequencyWeeks },
    });
  }
  return { status: 201, body: { status: 'paid', orderId, order } };
}

/**
 * POST /api/abandon: the store calls this with navigator.sendBeacon when a
 * shopper leaves the site with an unpaid checkout (a normal fetch would be
 * cancelled as the tab closes). Guardrail metric: Checkout abandoned.
 */
export async function recordAbandonment(body) {
  const { identity, placement } = body ?? {};
  if (!IDENTITY.test(String(identity))) return { status: 400, body: { error: 'Missing or invalid shopper identity.' } };
  flagsmith.trackEvent(EVENTS.checkoutAbandoned, {
    identifier: identity,
    metadata: { placement: String(placement ?? ''), source: identity.startsWith('sim_') ? 'simulated' : 'web' },
  });
  return { status: 202, body: { ok: true } };
}
