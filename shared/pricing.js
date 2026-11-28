// Names and pricing rules shared by the storefront (browser), the order server
// and the simulator, so all three compute exactly the same totals.
//
// This file holds NO store data. Products, prices, shipping and the offer come
// from two Flagsmith remote-config flags (store_catalog, subscription_offer);
// the functions below only apply them.

// Flagsmith flags
export const FLAGS = {
  placement: 'subscription_placement', // the experiment (multivariate)
  catalog: 'store_catalog', // remote config, JSON
  offer: 'subscription_offer', // remote config, JSON
};

// The values of subscription_placement. product_page is the control.
export const PLACEMENTS = ['product_page', 'cart', 'checkout'];

// Conversion events. Names must match the metrics in experiment.config.json.
export const EVENTS = {
  subscriptionSelected: 'subscription_selected', // browser: shopper opts in to the offer
  checkoutAbandoned: 'checkout_abandoned', // browser: left checkout without a confirmed payment
  purchaseCompleted: 'purchase_completed', // server: payment confirmed, value = amount paid
  subscriptionCreated: 'subscription_created', // server: paid order with a subscription, value = monthly value
};

const WEEKS_PER_MONTH = 52 / 12;

/** Flag values arrive as strings; remote-config flags here hold JSON. */
export function parseJsonFlag(value, name) {
  if (value && typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`Flagsmith flag "${name}" is missing or is not valid JSON. Run \`npm run seed\`.`);
  }
}

/**
 * Prices a cart with the store's rules from Flagsmith.
 * @param {{items: {productId: string, qty: number}[], subscription: {frequencyWeeks: number} | null}} cart
 * @param {object} catalog  value of the store_catalog flag
 * @param {object} offer    value of the subscription_offer flag
 */
export function priceOrder({ items, subscription }, catalog, offer) {
  const products = new Map(catalog.products.map((p) => [p.id, p]));
  const lines = [];
  for (const item of items ?? []) {
    const product = products.get(item.productId);
    if (!product) continue; // removed from the catalogue in Flagsmith
    const qty = Math.max(1, Math.min(10, Math.floor(Number(item.qty) || 1)));
    lines.push({
      productId: product.id,
      name: product.name,
      size: product.size,
      unitPrice: product.price,
      qty,
      lineTotal: product.price * qty,
    });
  }
  const subtotal = lines.reduce((s, l) => s + l.lineTotal, 0);
  const frequencyWeeks = Number(subscription?.frequencyWeeks);
  const sub = lines.length && offer.frequencies_weeks.includes(frequencyWeeks) ? { frequencyWeeks } : null;
  const discount = sub ? Math.round((subtotal * offer.discount_percent) / 100) : 0;
  const afterDiscount = subtotal - discount;
  const shipping = !lines.length || afterDiscount >= catalog.store.free_shipping_over ? 0 : catalog.store.shipping_fee;
  const total = afterDiscount + shipping;
  return {
    lines,
    subtotal,
    discount,
    shipping,
    total,
    subscription: sub && {
      frequencyWeeks: sub.frequencyWeeks,
      discountPercent: offer.discount_percent,
      // What this subscription is worth per month: one delivery's total times
      // deliveries per month. This is the value of subscription_created.
      monthlyValue: Math.round((total * WEEKS_PER_MONTH) / sub.frequencyWeeks),
    },
  };
}

export const rupees = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`;
