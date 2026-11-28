import { useEffect, useMemo, useState } from 'react';
import { useExperiment, useFlags, useFlagsmith, useFlagsmithLoading } from '@flagsmith/flagsmith/react';
import { EVENTS, FLAGS, PLACEMENTS, parseJsonFlag, priceOrder, rupees } from '../../../shared/pricing.js';
import { loadCart, saveCart, visitorId } from '../flagsmith.js';

const PENDING_CHECKOUT = 'subboost-checkout-pending';

// ---------------------------------------------------------------------------
// Tiny hash router: #/  #/p/<id>  #/cart  #/checkout  #/thanks
// ---------------------------------------------------------------------------
function parseRoute() {
  const [, page = '', id] = window.location.hash.replace(/^#/, '').split('/');
  return { page: page || 'shop', id };
}
const go = (hash) => {
  window.location.hash = hash;
  window.scrollTo(0, 0);
};

function useRoute() {
  const [route, setRoute] = useState(parseRoute);
  useEffect(() => {
    const onChange = () => setRoute(parseRoute());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export default function Store() {
  const loading = useFlagsmithLoading();
  const flagsmith = useFlagsmith();
  // Store content: two remote-config flags (no exposure recorded for these).
  const flags = useFlags([FLAGS.catalog, FLAGS.offer]);
  // THE EXPERIMENT. Read on store entry, for every visitor and every variant,
  // so all three groups are counted from the same point in the journey. This
  // reads the variant AND records the exposure ($flag_exposure).
  const experiment = useExperiment(FLAGS.placement);
  const route = useRoute();
  const [cart, setCartState] = useState(loadCart);
  const [lastOrder, setLastOrder] = useState(null);

  const setCart = (next) => {
    setCartState(next);
    saveCart(next);
  };

  const store = useMemo(() => {
    try {
      return {
        catalog: parseJsonFlag(flags[FLAGS.catalog]?.value, FLAGS.catalog),
        offer: parseJsonFlag(flags[FLAGS.offer]?.value, FLAGS.offer),
      };
    } catch (error) {
      return { error };
    }
  }, [flags[FLAGS.catalog]?.value, flags[FLAGS.offer]?.value]);

  const placement = PLACEMENTS.includes(experiment?.value) ? experiment.value : 'product_page';

  // A shopper who leaves the site with an unpaid checkout has abandoned it.
  // sendBeacon survives the tab closing; the server records checkout_abandoned.
  useEffect(() => {
    const onHide = () => {
      if (sessionStorage.getItem(PENDING_CHECKOUT)) {
        sessionStorage.removeItem(PENDING_CHECKOUT);
        navigator.sendBeacon('/api/abandon', JSON.stringify({ identity: visitorId, placement }));
      }
    };
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, [placement]);

  if (loading?.isLoading && !experiment) return <Splash text="Brewing…" />;
  if (!experiment && loading?.error) {
    return <Splash text={`Couldn't reach Flagsmith at ${import.meta.env.VITE_FLAGSMITH_API_URL}. Is it running?`} />;
  }
  if (store.error) return <Splash text={store.error.message} />;

  const { catalog, offer } = store;
  const priced = priceOrder(cart, catalog, offer);
  const itemCount = priced.lines.reduce((n, l) => n + l.qty, 0);

  const chooseSubscription = (subscription, where) => {
    if (subscription && !cart.subscription) {
      flagsmith.trackEvent(EVENTS.subscriptionSelected, {
        metadata: { placement: where, frequency_weeks: subscription.frequencyWeeks, source: 'web' },
      });
    }
    setCart({ ...cart, subscription });
  };

  let page;
  if (route.page === 'p') {
    const product = catalog.products.find((p) => p.id === route.id);
    page = product ? (
      <ProductPage
        product={product}
        offer={offer}
        showOffer={placement === 'product_page'}
        subscription={cart.subscription}
        onSubscription={(s) => chooseSubscription(s, 'product_page')}
        onAdd={(qty) => {
          const items = [...cart.items];
          const line = items.find((i) => i.productId === product.id);
          if (line) line.qty = Math.min(10, line.qty + qty);
          else items.push({ productId: product.id, qty });
          setCart({ ...cart, items });
          go('#/cart');
        }}
      />
    ) : (
      <Empty title="That coffee isn't in the catalogue any more." />
    );
  } else if (route.page === 'cart') {
    page = (
      <CartPage
        catalog={catalog}
        offer={offer}
        priced={priced}
        cart={cart}
        showOffer={placement === 'cart'}
        onSubscription={(s) => chooseSubscription(s, 'cart')}
        onQty={(productId, qty) =>
          setCart({
            ...cart,
            items: cart.items.flatMap((i) => (i.productId !== productId ? [i] : qty > 0 ? [{ ...i, qty }] : [])),
          })
        }
      />
    );
  } else if (route.page === 'checkout') {
    page = (
      <CheckoutPage
        offer={offer}
        priced={priced}
        cart={cart}
        showOffer={placement === 'checkout'}
        onSubscription={(s) => chooseSubscription(s, 'checkout')}
        onPaid={(result) => {
          sessionStorage.removeItem(PENDING_CHECKOUT);
          setLastOrder(result);
          setCart({ items: [], subscription: null });
          go('#/thanks');
        }}
      />
    );
  } else if (route.page === 'thanks' && lastOrder) {
    page = <ThanksPage result={lastOrder} />;
  } else {
    page = <ShopPage catalog={catalog} />;
  }

  return (
    <div className="shell">
      <header className="topbar">
        <a className="logo" href="#/">
          <span className="logo-mark" aria-hidden="true">☕</span>
          {catalog.store.name}
        </a>
        <a className="cart-link" href="#/cart">
          Cart{itemCount ? <span className="badge">{itemCount}</span> : null}
        </a>
      </header>
      <main>{page}</main>
      <ExperimentBar experiment={experiment} placement={placement} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

function ShopPage({ catalog }) {
  return (
    <>
      <section className="hero">
        <h1>{catalog.store.tagline}</h1>
        <p className="muted">
          Free shipping over {rupees(catalog.store.free_shipping_over)} · otherwise {rupees(catalog.store.shipping_fee)}
        </p>
      </section>
      <section className="grid" aria-label="Coffees">
        {catalog.products.map((p) => (
          <a key={p.id} className="tile" href={`#/p/${p.id}`}>
            <BagArt product={p} />
            <span className="tile-name">{p.name}</span>
            <span className="muted small">
              {p.roast} roast · {p.size}
            </span>
            <span className="tile-price">{rupees(p.price)}</span>
          </a>
        ))}
      </section>
    </>
  );
}

function ProductPage({ product, offer, showOffer, subscription, onSubscription, onAdd }) {
  const [qty, setQty] = useState(1);
  return (
    <article className="product">
      <a className="back" href="#/">
        ← All coffees
      </a>
      <div className="product-layout">
        <BagArt product={product} large />
        <div>
          <h1>{product.name}</h1>
          <p className="muted">
            {product.roast} roast · {product.size}
          </p>
          <ul className="notes">
            {product.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <p>{product.description}</p>
          <p className="price">{rupees(product.price)}</p>
          {showOffer && (
            <SubscribeOffer
              offer={offer}
              subscription={subscription}
              onChange={onSubscription}
              savingsText={`${rupees(product.price * (1 - offer.discount_percent / 100))} instead of ${rupees(product.price)} for this coffee, and ${offer.discount_percent}% off the rest of your order`}
            />
          )}
          <div className="buy-row">
            <QtyPicker qty={qty} onChange={setQty} />
            <button className="btn primary" type="button" onClick={() => onAdd(qty)}>
              Add to cart
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}

function CartPage({ offer, priced, cart, showOffer, onSubscription, onQty }) {
  if (!priced.lines.length) return <Empty title="Your cart is empty." />;
  return (
    <section className="panel">
      <h1>Your cart</h1>
      <ul className="lines">
        {priced.lines.map((l) => (
          <li key={l.productId}>
            <span>
              <strong>{l.name}</strong> <span className="muted small">· {l.size}</span>
            </span>
            <QtyPicker qty={l.qty} min={0} onChange={(q) => onQty(l.productId, q)} />
            <span className="amount">{rupees(l.lineTotal)}</span>
          </li>
        ))}
      </ul>
      {showOffer ? (
        <SubscribeOffer
          offer={offer}
          subscription={cart.subscription}
          onChange={onSubscription}
          savingsText={`Save ${rupees((priced.subtotal * offer.discount_percent) / 100)} on this order`}
        />
      ) : (
        <SubscriptionLine priced={priced} onRemove={() => onSubscription(null)} />
      )}
      <Totals priced={priced} />
      <div className="actions">
        <a className="btn" href="#/">
          Keep shopping
        </a>
        <button className="btn primary" type="button" onClick={() => go('#/checkout')}>
          Checkout
        </button>
      </div>
    </section>
  );
}

function CheckoutPage({ offer, priced, cart, showOffer, onSubscription, onPaid }) {
  const [method, setMethod] = useState('test_success');
  const [state, setState] = useState({ busy: false, error: null });

  useEffect(() => {
    if (priced.lines.length) sessionStorage.setItem(PENDING_CHECKOUT, '1');
  }, [priced.lines.length]);

  if (!priced.lines.length) return <Empty title="Nothing to check out yet." />;

  const pay = async () => {
    setState({ busy: true, error: null });
    try {
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identity: visitorId, items: cart.items, subscription: cart.subscription, payment: { method } }),
      });
      const body = await res.json();
      if (res.ok && body.status === 'paid') return onPaid(body);
      setState({ busy: false, error: body.reason ?? body.error ?? 'Payment failed.' });
    } catch {
      setState({ busy: false, error: 'Could not reach the store server.' });
    }
  };

  return (
    <section className="panel">
      <h1>Checkout</h1>
      <ul className="lines compact">
        {priced.lines.map((l) => (
          <li key={l.productId}>
            <span>
              {l.qty} × {l.name}
            </span>
            <span className="amount">{rupees(l.lineTotal)}</span>
          </li>
        ))}
      </ul>
      {showOffer ? (
        <SubscribeOffer
          offer={offer}
          subscription={cart.subscription}
          onChange={onSubscription}
          savingsText={`Save ${rupees((priced.subtotal * offer.discount_percent) / 100)} on this order`}
        />
      ) : (
        <SubscriptionLine priced={priced} onRemove={() => onSubscription(null)} />
      )}
      <Totals priced={priced} />
      <fieldset className="payment">
        <legend>Payment (demo, nothing is charged)</legend>
        <label>
          <input type="radio" name="pay" checked={method === 'test_success'} onChange={() => setMethod('test_success')} />
          Test card: payment approved
        </label>
        <label>
          <input type="radio" name="pay" checked={method === 'test_decline'} onChange={() => setMethod('test_decline')} />
          Test card: payment declined
        </label>
      </fieldset>
      {state.error && (
        <p className="error" role="alert">
          {state.error}
        </p>
      )}
      <div className="actions">
        <a className="btn" href="#/cart">
          Back to cart
        </a>
        <button className="btn primary" type="button" disabled={state.busy} onClick={pay}>
          {state.busy ? 'Confirming payment…' : `Pay ${rupees(priced.total)}`}
        </button>
      </div>
    </section>
  );
}

function ThanksPage({ result }) {
  const { order, orderId } = result;
  return (
    <section className="panel thanks">
      <h1>Thank you!</h1>
      <p>
        Order <strong>{orderId}</strong> is confirmed. You paid <strong>{rupees(order.total)}</strong>.
      </p>
      {order.subscription ? (
        <p className="sub-confirm">
          Your subscription is on: this order arrives again every {order.subscription.frequencyWeeks} weeks at{' '}
          {order.subscription.discountPercent}% off. Skip, pause or cancel any time.
        </p>
      ) : (
        <p className="muted">One-time order. Come back when you run low.</p>
      )}
      <a className="btn primary" href="#/">
        Back to the shop
      </a>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

/** The offer under test. Same copy everywhere (from the subscription_offer flag); only where it appears changes. */
function SubscribeOffer({ offer, subscription, onChange, savingsText }) {
  const [weeks, setWeeks] = useState(subscription?.frequencyWeeks ?? offer.default_frequency_weeks);
  const on = Boolean(subscription);
  return (
    <div className={`offer${on ? ' on' : ''}`} role="radiogroup" aria-label={offer.headline}>
      <label className="offer-option">
        <input type="radio" name="purchase" checked={!on} onChange={() => onChange(null)} />
        <span>{offer.decline}</span>
      </label>
      <label className="offer-option">
        <input type="radio" name="purchase" checked={on} onChange={() => onChange({ frequencyWeeks: weeks })} />
        <span>
          <strong>{offer.headline}</strong>
          <span className="offer-body">{offer.body}</span>
          <span className="offer-save">{savingsText}</span>
        </span>
      </label>
      <label className="offer-frequency">
        Deliver every
        <select
          value={weeks}
          onChange={(e) => {
            const w = Number(e.target.value);
            setWeeks(w);
            if (on) onChange({ frequencyWeeks: w });
          }}
        >
          {offer.frequencies_weeks.map((w) => (
            <option key={w} value={w}>
              {w} weeks
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function SubscriptionLine({ priced, onRemove }) {
  if (!priced.subscription) return null;
  return (
    <p className="sub-line">
      Subscription: every {priced.subscription.frequencyWeeks} weeks, {priced.subscription.discountPercent}% off.{' '}
      <button type="button" className="link" onClick={onRemove}>
        Remove
      </button>
    </p>
  );
}

function Totals({ priced }) {
  return (
    <dl className="totals">
      <dt>Subtotal</dt>
      <dd>{rupees(priced.subtotal)}</dd>
      {priced.discount > 0 && (
        <>
          <dt>Subscription discount</dt>
          <dd className="saving">−{rupees(priced.discount)}</dd>
        </>
      )}
      <dt>Shipping</dt>
      <dd>{priced.shipping ? rupees(priced.shipping) : 'Free'}</dd>
      <dt className="grand">Total today</dt>
      <dd className="grand">{rupees(priced.total)}</dd>
    </dl>
  );
}

function QtyPicker({ qty, onChange, min = 1 }) {
  return (
    <span className="qty">
      <button type="button" aria-label="One fewer" onClick={() => onChange(Math.max(min, qty - 1))}>
        −
      </button>
      <span aria-live="polite">{qty}</span>
      <button type="button" aria-label="One more" onClick={() => onChange(Math.min(10, qty + 1))}>
        +
      </button>
    </span>
  );
}

function BagArt({ product, large }) {
  return (
    <svg className={`bag${large ? ' large' : ''}`} viewBox="0 0 120 140" role="img" aria-label={`${product.name} bag`}>
      <path d="M22 26 L98 26 L108 132 L12 132 Z" fill={product.color} />
      <path d="M22 26 L98 26 L94 12 L26 12 Z" fill={product.color} opacity="0.75" />
      <rect x="30" y="58" width="60" height="44" rx="6" fill="#fbf6ef" />
      <text x="60" y="78" textAnchor="middle" fontSize="11" fontWeight="700" fill="#3b2a20">
        {product.name.split(' ')[0]}
      </text>
      <text x="60" y="93" textAnchor="middle" fontSize="8" fill="#7a6555">
        {product.roast}
      </text>
    </svg>
  );
}

function Empty({ title }) {
  return (
    <section className="panel empty">
      <h1>{title}</h1>
      <a className="btn primary" href="#/">
        Browse coffees
      </a>
    </section>
  );
}

function Splash({ text }) {
  return (
    <div className="shell">
      <p className="splash">{text}</p>
    </div>
  );
}

/** Demo aid for the video: which variant this visitor got. Not part of the store design. */
function ExperimentBar({ experiment, placement }) {
  const label = { product_page: 'A · product page', cart: 'B · cart', checkout: 'C · checkout' }[placement];
  return (
    <aside className="xbar" aria-label="Experiment info for the demo">
      <span>
        <strong>Flagsmith</strong> subscription_placement = <code>{placement}</code> ({label})
        {experiment?.experiment?.inExperiment ? '' : ' · not enrolled (experiment not running?)'}
      </span>
      <span className="muted">visitor {visitorId.slice(0, 12)}…</span>
      <span>
        <a href="?newVisitor#/">New visitor</a> · <a href="/dashboard">Results</a>
      </span>
    </aside>
  );
}
