import { useEffect, useMemo, useRef, useState } from 'react';
import { useExperiment, useFlags, useFlagsmith, useFlagsmithLoading } from '@flagsmith/flagsmith/react';
import { EVENTS, FLAGS, PLACEMENTS, parseJsonFlag, priceOrder, rupees } from '../../../shared/pricing.js';
import { loadCart, saveCart, visitorId } from '../flagsmith.js';

const PENDING_CHECKOUT = 'subboost-checkout-pending';
// Display order for roast levels; any roast not listed keeps catalogue order after these.
const ROAST_ORDER = ['Light', 'Medium', 'Medium-dark', 'Dark'];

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

  const isShop = page.type === ShopPage;
  return (
    <div className={`app${isShop ? ' on-shop' : ''}`}>
      <TopBar store={catalog.store} itemCount={itemCount} isShop={isShop} />
      <main className="content">{page}</main>
      <ExperimentBar experiment={experiment} placement={placement} />
      <BottomNav route={route} itemCount={itemCount} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Chrome: top bar, bottom nav
// ---------------------------------------------------------------------------

function TopBar({ store, itemCount, isShop }) {
  return (
    <header className={`topbar${isShop ? ' joined' : ''}`}>
      <div className="wrap topbar-row">
        <a className="where" href="#/">
          <span className="where-title">
            {store.name} <Chevron />
          </span>
          <span className="where-sub">{store.tagline}</span>
        </a>
        <a className="round-btn" href="#/cart" aria-label={`Cart, ${itemCount} items`}>
          <CartIcon />
          {itemCount ? <span className="dot-badge">{itemCount}</span> : null}
        </a>
      </div>
    </header>
  );
}

function BottomNav({ route, itemCount }) {
  const active = (p) => (route.page === p ? ' active' : '');
  return (
    <nav className="bottom-nav" aria-label="Store">
      <a className={`bn${active('shop')}`} href="#/">
        <CupIcon />
        Shop
      </a>
      <a className="bn" href="#/" onClick={() => setTimeout(() => document.getElementById('search')?.focus(), 50)}>
        <SearchIcon />
        Search
      </a>
      <a className={`bn${active('cart')}${active('checkout')}`} href="#/cart">
        <span className="bn-icon">
          <CartIcon />
          {itemCount ? <span className="dot-badge small">{itemCount}</span> : null}
        </span>
        Cart
      </a>
      <a className="bn" href="/dashboard">
        <ChartIcon />
        Results
      </a>
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Shop (home)
// ---------------------------------------------------------------------------

function ShopPage({ catalog }) {
  const { products, store } = catalog;
  const [roast, setRoast] = useState('All');
  const [note, setNote] = useState(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('featured');
  const [hint, setHint] = useState(0);

  // "Search for '<a coffee>'" cycles through the catalogue, like a live hint.
  useEffect(() => {
    const t = setInterval(() => setHint((h) => (h + 1) % products.length), 2600);
    return () => clearInterval(t);
  }, [products.length]);

  const roasts = useMemo(() => {
    const seen = [...new Set(products.map((p) => p.roast))];
    return seen.sort((a, b) => rank(a) - rank(b));
    function rank(r) {
      const i = ROAST_ORDER.indexOf(r);
      return i === -1 ? ROAST_ORDER.length + seen.indexOf(r) : i;
    }
  }, [products]);
  const notes = useMemo(() => [...new Set(products.flatMap((p) => p.notes))], [products]);

  const q = query.trim().toLowerCase();
  const shown = products
    .filter((p) => roast === 'All' || p.roast === roast)
    .filter((p) => !note || p.notes.includes(note))
    .filter((p) => !q || [p.name, p.roast, p.description, ...p.notes].join(' ').toLowerCase().includes(q));
  if (sort === 'price') shown.sort((a, b) => a.price - b.price);

  const featured = products[0]; // the first product in the store_catalog flag is the featured one

  return (
    <>
      <section className="night">
        <div className="wrap">
          <div className="folder-tabs" role="tablist" aria-label="Roast">
            {['All', ...roasts].map((r) => {
              const sample = r === 'All' ? null : products.find((p) => p.roast === r);
              return (
                <button
                  key={r}
                  type="button"
                  role="tab"
                  aria-selected={roast === r}
                  className={`folder${roast === r ? ' active' : ''}`}
                  onClick={() => setRoast(r)}
                >
                  {sample ? <MiniBag color={sample.color} /> : <BagStack products={products} />}
                  <span>{r === 'All' ? 'All coffee' : r}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="panel">
          <div className="wrap">
            <label className="search">
              <SearchIcon />
              <input
                id="search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search for '${products[hint]?.name ?? 'coffee'}'`}
                aria-label="Search coffees"
              />
            </label>

            <div className="chips" role="toolbar" aria-label="Flavour notes">
              <button type="button" className={`chip${!note ? ' active' : ''}`} onClick={() => setNote(null)}>
                <GridIcon /> ALL
              </button>
              {notes.map((n) => (
                <button key={n} type="button" className={`chip${note === n ? ' active' : ''}`} onClick={() => setNote(note === n ? null : n)}>
                  {n.toUpperCase()}
                </button>
              ))}
            </div>

            <div className="hero" aria-label={store.name}>
              <Sparkle className="spk s1" />
              <Sparkle className="spk s2" />
              <Bean className="bean b1" />
              <Bean className="bean b2" />
              <h1 className="hero-title">{store.name.toUpperCase()}</h1>
              <p className="hero-kicker">{store.tagline.toUpperCase()}</p>
            </div>

            <div className="picks" aria-label="Coffees">
              {products.map((p) => (
                <a key={p.id} className="pick" href={`#/p/${p.id}`}>
                  <span className="pick-name">{p.name}</span>
                  <span className="pick-price">{rupees(p.price)}</span>
                  <span className="pick-stage">
                    <BagArt product={p} />
                  </span>
                </a>
              ))}
            </div>
          </div>
        </div>
      </section>

      <div className="wrap below">
        {featured && (
          <a className="promo" href={`#/p/${featured.id}`}>
            <span className="promo-text">
              <span className="promo-kicker">
                <strong>Featured</strong> <span className="bar" aria-hidden="true" /> <span className="kicker-meta">{featured.roast} roast</span>
              </span>
              <span className="promo-title">{featured.name}</span>
              <span className="promo-body">{featured.description}</span>
              <span className="pill">ORDER NOW</span>
            </span>
            <span className="promo-art">
              <Steam />
              <BagArt product={featured} large />
            </span>
          </a>
        )}

        <p className="ship-note">
          <TruckIcon /> Free shipping over {rupees(store.free_shipping_over)} · otherwise {rupees(store.shipping_fee)}
        </p>

        <div className="segmented" role="radiogroup" aria-label="Sort">
          <button type="button" role="radio" aria-checked={sort === 'featured'} className={sort === 'featured' ? 'on' : ''} onClick={() => setSort('featured')}>
            OUR PICKS FIRST
          </button>
          <button type="button" role="radio" aria-checked={sort === 'price'} className={sort === 'price' ? 'on' : ''} onClick={() => setSort('price')}>
            LOWEST PRICE
          </button>
        </div>

        <h2 className="section-title">
          {shown.length} {shown.length === 1 ? 'coffee' : 'coffees'}
          {roast !== 'All' ? ` · ${roast}` : ''}
          {note ? ` · ${note}` : ''}
        </h2>
        {shown.length ? (
          <section className="grid">
            {shown.map((p) => (
              <a key={p.id} className="card" href={`#/p/${p.id}`}>
                <span className="card-art" style={{ '--tint': p.color }}>
                  <BagArt product={p} />
                </span>
                <span className="card-body">
                  <span className="card-name">{p.name}</span>
                  <span className="muted small">
                    {p.roast} roast · {p.size}
                  </span>
                  <span className="card-notes">{p.notes.join(' · ')}</span>
                  <span className="card-price">{rupees(p.price)}</span>
                </span>
              </a>
            ))}
          </section>
        ) : (
          <p className="muted">
            No coffee matches that.{' '}
            <button type="button" className="link" onClick={() => (setQuery(''), setNote(null), setRoast('All'))}>
              Clear filters
            </button>
          </p>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Product, cart, checkout, thanks
// ---------------------------------------------------------------------------

function ProductPage({ product, offer, showOffer, subscription, onSubscription, onAdd }) {
  const [qty, setQty] = useState(1);
  return (
    <article className="wrap page">
      <a className="back" href="#/">
        ← All coffees
      </a>
      <div className="product">
        <div className="product-art" style={{ '--tint': product.color }}>
          <BagArt product={product} large />
        </div>
        <div className="product-info">
          <p className="eyebrow">
            {product.roast} roast · {product.size}
          </p>
          <h1>{product.name}</h1>
          <ul className="notes">
            {product.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <p className="muted">{product.description}</p>
          <p className="price">{rupees(product.price)}</p>
          {showOffer && (
            <SubscribeOffer
              offer={offer}
              subscription={subscription}
              onChange={onSubscription}
              savingsText={`${rupees(product.price * (1 - offer.discount_percent / 100))} instead of ${rupees(product.price)} for this coffee, and ${offer.discount_percent}% off the rest of your order`}
            />
          )}
          <div className="buy-bar">
            <QtyPicker qty={qty} onChange={setQty} />
            <button className="btn primary grow" type="button" onClick={() => onAdd(qty)}>
              Add to cart · {rupees(product.price * qty)}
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
    <section className="wrap page narrow">
      <h1 className="page-title">Your cart</h1>
      <div className="sheet">
        <ul className="lines">
          {priced.lines.map((l) => (
            <li key={l.productId}>
              <span className="line-name">
                <strong>{l.name}</strong>
                <span className="muted small">
                  {l.size} · {rupees(l.unitPrice)} each
                </span>
              </span>
              <QtyPicker qty={l.qty} min={0} onChange={(q) => onQty(l.productId, q)} />
              <span className="amount">{rupees(l.lineTotal)}</span>
            </li>
          ))}
        </ul>
      </div>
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
      <div className="sheet">
        <Totals priced={priced} />
      </div>
      <div className="actions">
        <a className="btn ghost" href="#/">
          Keep shopping
        </a>
        <button className="btn primary grow" type="button" onClick={() => go('#/checkout')}>
          Checkout · {rupees(priced.total)}
        </button>
      </div>
    </section>
  );
}

function CheckoutPage({ offer, priced, cart, showOffer, onSubscription, onPaid }) {
  const [method, setMethod] = useState('test_success');
  const [state, setState] = useState({ busy: false, error: null });
  const errorRef = useRef(null);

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
    <section className="wrap page narrow">
      <h1 className="page-title">Checkout</h1>
      <div className="sheet">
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
      </div>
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
      <div className="sheet">
        <Totals priced={priced} />
      </div>
      <fieldset className="sheet payment">
        <legend>Payment · demo, nothing is charged</legend>
        <label className={`pay-option${method === 'test_success' ? ' on' : ''}`}>
          <input type="radio" name="pay" checked={method === 'test_success'} onChange={() => setMethod('test_success')} />
          <CardIcon /> Test card: payment approved
        </label>
        <label className={`pay-option${method === 'test_decline' ? ' on' : ''}`}>
          <input type="radio" name="pay" checked={method === 'test_decline'} onChange={() => setMethod('test_decline')} />
          <CardIcon /> Test card: payment declined
        </label>
      </fieldset>
      {state.error && (
        <p className="error" role="alert" ref={errorRef}>
          {state.error}
        </p>
      )}
      <div className="actions">
        <a className="btn ghost" href="#/cart">
          Back to cart
        </a>
        <button className="btn primary grow" type="button" disabled={state.busy} onClick={pay}>
          {state.busy ? 'Confirming payment…' : `Pay ${rupees(priced.total)}`}
        </button>
      </div>
    </section>
  );
}

function ThanksPage({ result }) {
  const { order, orderId } = result;
  return (
    <section className="wrap page narrow">
      <div className="sheet thanks">
        <span className="thanks-badge" aria-hidden="true">
          ✓
        </span>
        <h1>Order placed!</h1>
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
      </div>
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
          <strong>
            <RepeatIcon /> {offer.headline}
          </strong>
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
      <RepeatIcon /> Subscription: every {priced.subscription.frequencyWeeks} weeks, {priced.subscription.discountPercent}% off.{' '}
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

function Empty({ title }) {
  return (
    <section className="wrap page narrow">
      <div className="sheet empty">
        <h1>{title}</h1>
        <a className="btn primary" href="#/">
          Browse coffees
        </a>
      </div>
    </section>
  );
}

function Splash({ text }) {
  return <p className="splash">{text}</p>;
}

/** Demo aid for the video: which variant this visitor got. Not part of the store design. */
function ExperimentBar({ experiment, placement }) {
  const label = { product_page: 'A · product page', cart: 'B · cart', checkout: 'C · checkout' }[placement];
  return (
    <aside className="xbar" aria-label="Experiment info for the demo">
      <span>
        <strong>Flagsmith</strong> subscription_placement = <code>{placement}</code> ({label})
        {experiment?.experiment?.inExperiment ? '' : ' · not enrolled'}
      </span>
      <span className="xbar-id">visitor {visitorId.slice(0, 12)}…</span>
      <span>
        <a href="?newVisitor#/">New visitor</a> · <a href="/dashboard">Results</a>
      </span>
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Artwork and icons (inline SVG; colours come from the catalogue)
// ---------------------------------------------------------------------------

function BagArt({ product, large }) {
  return (
    <svg className={`bag${large ? ' large' : ''}`} viewBox="0 0 120 140" role="img" aria-label={`${product.name} bag`}>
      <path d="M22 26 L98 26 L108 132 L12 132 Z" fill={product.color} />
      <path d="M22 26 L98 26 L94 12 L26 12 Z" fill={product.color} opacity="0.75" />
      <path d="M22 26 L30 132" stroke="#fff" strokeOpacity="0.12" strokeWidth="6" />
      <rect x="30" y="58" width="60" height="44" rx="6" fill="#fbf6ef" />
      <text x="60" y="78" textAnchor="middle" fontSize="11" fontWeight="800" fill="#3b2a20">
        {product.name.split(' ')[0]}
      </text>
      <text x="60" y="93" textAnchor="middle" fontSize="8" fill="#7a6555">
        {product.roast}
      </text>
    </svg>
  );
}

function MiniBag({ color }) {
  return (
    <svg className="mini-bag" viewBox="0 0 40 44" aria-hidden="true">
      <ellipse cx="20" cy="41" rx="15" ry="3" fill="#000" opacity="0.25" />
      <path d="M9 9 L31 9 L34 40 L6 40 Z" fill={color} />
      <path d="M9 9 L31 9 L30 4 L10 4 Z" fill={color} opacity="0.7" />
      <rect x="12" y="19" width="16" height="11" rx="2" fill="#fbf6ef" />
    </svg>
  );
}

function BagStack({ products }) {
  const colors = products.slice(0, 3).map((p) => p.color);
  return (
    <svg className="mini-bag" viewBox="0 0 40 44" aria-hidden="true">
      <ellipse cx="20" cy="41" rx="17" ry="3" fill="#000" opacity="0.25" />
      {colors.map((c, i) => (
        <g key={i} transform={`translate(${(i - 1) * 9} ${i === 1 ? -3 : 2})`}>
          <path d="M13 12 L27 12 L29 38 L11 38 Z" fill={c} stroke="#1b0f45" strokeOpacity="0.25" />
          <rect x="15" y="20" width="10" height="7" rx="1.5" fill="#fbf6ef" />
        </g>
      ))}
    </svg>
  );
}

function Sparkle({ className }) {
  return (
    <svg className={className} viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 0 C11 7 13 9 20 10 C13 11 11 13 10 20 C9 13 7 11 0 10 C7 9 9 7 10 0 Z" fill="currentColor" />
    </svg>
  );
}

function Bean({ className }) {
  return (
    <svg className={className} viewBox="0 0 60 80" aria-hidden="true">
      <ellipse cx="30" cy="40" rx="24" ry="34" fill="currentColor" />
      <path d="M30 8 C18 28 42 52 30 72" fill="none" stroke="#1b0f45" strokeOpacity="0.45" strokeWidth="5" strokeLinecap="round" />
    </svg>
  );
}

function Steam() {
  return (
    <svg className="steam" viewBox="0 0 80 60" aria-hidden="true">
      {[18, 40, 62].map((x) => (
        <path key={x} d={`M${x} 56 C${x - 10} 40 ${x + 10} 30 ${x} 14`} fill="none" stroke="#fff" strokeOpacity="0.35" strokeWidth="4" strokeLinecap="round" />
      ))}
    </svg>
  );
}

const Icon = ({ children, className = 'icon' }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);
const Chevron = () => (
  <Icon className="chev">
    <path d="m9 6 6 6-6 6" />
  </Icon>
);
const CartIcon = () => (
  <Icon>
    <path d="M3 4h2l2.4 11.2a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 2-1.5L21 8H6.2" />
    <circle cx="10" cy="20.5" r="1.2" />
    <circle cx="17" cy="20.5" r="1.2" />
  </Icon>
);
const SearchIcon = () => (
  <Icon>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </Icon>
);
const CupIcon = () => (
  <Icon>
    <path d="M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5Z" />
    <path d="M17 11h1.5a2.5 2.5 0 0 1 0 5H16" />
    <path d="M8 2.5c-.8 1 .8 2 0 3M12 2.5c-.8 1 .8 2 0 3" />
  </Icon>
);
const ChartIcon = () => (
  <Icon>
    <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
  </Icon>
);
const GridIcon = () => (
  <Icon className="icon sm">
    <rect x="4" y="4" width="6" height="6" rx="3" />
    <rect x="14" y="4" width="6" height="6" rx="3" />
    <rect x="4" y="14" width="6" height="6" rx="3" />
    <rect x="14" y="14" width="6" height="6" rx="3" />
  </Icon>
);
const TruckIcon = () => (
  <Icon className="icon sm">
    <path d="M3 6h11v10H3zM14 10h4l3 3v3h-7" />
    <circle cx="7" cy="18" r="1.6" />
    <circle cx="17.5" cy="18" r="1.6" />
  </Icon>
);
const RepeatIcon = () => (
  <Icon className="icon sm">
    <path d="M17 2l3 3-3 3" />
    <path d="M4 11V9a4 4 0 0 1 4-4h12" />
    <path d="M7 22l-3-3 3-3" />
    <path d="M20 13v2a4 4 0 0 1-4 4H4" />
  </Icon>
);
const CardIcon = () => (
  <Icon className="icon sm">
    <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
    <path d="M2.5 10h19" />
  </Icon>
);
