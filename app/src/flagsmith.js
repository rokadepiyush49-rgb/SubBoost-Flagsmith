import flagsmith from '@flagsmith/flagsmith';

export { flagsmith };

const VISITOR_KEY = 'subboost-visitor-id';
const CART_KEY = 'subboost-cart';

/**
 * Every shopper needs a stable identity. Flagsmith buckets identities into
 * variants deterministically and joins exposures to events per identity, so the
 * same visitor always sees the same placement. Browser visitors are `web_<uuid>`
 * (simulated ones are `sim_…`). Add `?newVisitor` to the URL to become a new
 * shopper with an empty cart (handy for demos: you may land in another variant).
 */
export function getVisitorId() {
  const params = new URLSearchParams(window.location.search);
  try {
    if (params.has('newVisitor')) {
      localStorage.removeItem(VISITOR_KEY);
      localStorage.removeItem(CART_KEY);
      sessionStorage.clear();
      params.delete('newVisitor');
      const qs = params.toString();
      history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
    }
    let id = localStorage.getItem(VISITOR_KEY);
    if (!id) {
      id = `web_${crypto.randomUUID()}`;
      localStorage.setItem(VISITOR_KEY, id);
    }
    return id;
  } catch {
    return `web_${crypto.randomUUID()}`; // storage blocked: one identity per page load
  }
}

export const visitorId = getVisitorId();

export const flagsmithOptions = {
  environmentID: import.meta.env.VITE_FLAGSMITH_ENVIRONMENT_KEY,
  // Self-hosted: flags from our own API, events to our own ingestion endpoint
  // (without eventsApiUrl the SDK would send events to Flagsmith Cloud).
  api: import.meta.env.VITE_FLAGSMITH_API_URL,
  identity: visitorId,
  traits: { traffic: 'web' },
  cacheFlags: false,
  enableEvents: true,
  eventProcessorConfig: {
    eventsApiUrl: import.meta.env.VITE_FLAGSMITH_EVENTS_URL,
    flushInterval: 3000, // default is 10 s; shorter so demo events land quickly
  },
};

export function loadCart() {
  try {
    const cart = JSON.parse(localStorage.getItem(CART_KEY));
    if (cart && Array.isArray(cart.items)) return cart;
  } catch {
    /* empty or blocked storage */
  }
  return { items: [], subscription: null };
}

export function saveCart(cart) {
  try {
    localStorage.setItem(CART_KEY, JSON.stringify(cart));
  } catch {
    /* blocked storage: cart lives for this page load only */
  }
}

// Send buffered events when the tab is hidden so nothing is lost.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void flagsmith.flushEvents();
});
