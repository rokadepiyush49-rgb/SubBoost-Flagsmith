# SubBoost

**Experiment with every customer interaction. Discover what drives recurring revenue.**

SubBoost helps an online store answer one question with a real A/B test:

> **Where in the shopping journey should we offer a subscription?** On the product page, in the cart, or at checkout?

Most shoppers buy once and never come back. A "Subscribe & save" offer turns a one-time order into recurring revenue, but nobody knows the best moment to show it. Show it too early and the shopper hasn't decided to buy yet. Show it too late and it may get in the way of paying.

SubBoost runs that question as **one Flagsmith Experimentation test** on a working demo store, **Brewline Coffee**. Flagsmith decides which version each visitor sees, collects the events, and computes the results. SubBoost shows them as a revenue dashboard, and Claude explains them in plain language and suggests the next test.

Built for the WeMakeDevs × Flagsmith hackathon, **Track 01: Test Something Real**.

> **Result (6,005 visitors, simulated):** moving the offer to checkout attached a subscription to more paid orders (**+25.5%**, but only an 89.7% chance it's real), and it **broke two guardrails**: revenue per visitor fell **16.3%** and purchases fell **15.8%**, both with Flagsmith over 99.9% sure. **Decision: don't ship checkout. Keep the offer on the product page** and test a product page + checkout reminder next. [Full results](#3-results).

![SubBoost results dashboard](docs/screenshots/subboost-dashboard.png)

**▶ [Watch the 36-second film](docs/subboost-film.mp4)**: the problem, the experiment in Flagsmith, and the result. It's made in code from this repo's real screenshots and Flagsmith results ([how](#demo-film)).

---

## Contents

1. [The experiment](#1-the-experiment)
2. [How Flagsmith is used](#2-how-flagsmith-is-used)
3. [Results](#3-results)
4. [Set it up on your machine](#4-set-it-up-on-your-machine-step-by-step)
5. [Try it yourself](#5-try-it-yourself)
6. [The simulator and its honest limits](#6-the-simulator-and-its-honest-limits)
7. [How the code is organised](#7-how-the-code-is-organised)
8. [Troubleshooting](#8-troubleshooting)

---

## 1. The experiment

### Hypothesis

> If the subscribe-and-save offer is shown **at checkout** instead of **on the product page**, then more visitors will complete a paid order **with a subscription attached**, because shoppers are more open to a recurring order once they have decided to buy. Revenue per visitor and purchases must not fall, and checkout abandonment must not rise.

The cart is the third version: it tests whether the middle of the funnel is better still.

### The three versions (one Flagsmith flag)

The multivariate flag `subscription_placement` holds the versions. Flagsmith splits visitors 34 / 33 / 33.

| Variant | Flag value | Where the offer appears |
| --- | --- | --- |
| **A (control)** | `product_page` | On the product page, next to "Add to cart" |
| **B** | `cart` | In the cart, above the totals |
| **C** | `checkout` | On the checkout step, above "Pay" |

Only the **position** changes. The offer itself (15% off, every 2, 4 or 6 weeks, the same wording) is identical in all three. It comes from another flag, `subscription_offer`, so you can edit it in Flagsmith without touching code.

### What we measure (six Flagsmith metrics)

| Role | Metric | Flagsmith definition | Sent by |
| --- | --- | --- | --- |
| **Primary** | Subscription attached to a paid order | Occurrence of `subscription_created` | Server, after payment is confirmed |
| Secondary | Subscription selected | Occurrence of `subscription_selected` | Browser, when the shopper opts in |
| Secondary | New recurring revenue per visitor (₹/month) | Mean of `subscription_created` value | Server |
| Guardrail | Revenue per visitor (₹) | Mean of `purchase_completed` value, must not decrease | Server |
| Guardrail | Purchase completed | Occurrence of `purchase_completed`, must not decrease | Server |
| Guardrail | Checkout abandoned | Occurrence of `checkout_abandoned`, must not increase | Server (on `sendBeacon` from the browser) |

"Occurrence" means the share of visitors who did it at least once. "Mean" is per exposed visitor, so a visitor who didn't buy counts as ₹0. That makes "revenue per visitor" a fair comparison between variants.

### Three design decisions that keep the test fair

1. **Everyone is counted from the same moment.** The exposure is recorded the moment a visitor enters the store, for all three variants. If we counted exposure where the offer appears, variant C would only count people who already reached checkout. They buy far more often, so C would look like a winner for the wrong reason.
2. **Money events come from the server, after payment.** A click on "Pay" is not a purchase. `purchase_completed` and `subscription_created` are sent by the server only when the (demo) payment is approved, with the total the server computed itself. The browser can't fake a price or a purchase.
3. **The primary metric is the business outcome, not the click.** "Subscription selected" fires early but counts people who tick the box and never pay. The primary metric is a subscription on a **paid** order. "Selected" stays as a leading signal.

---

## 2. How Flagsmith is used

Flagsmith isn't an add-on here. It runs the experiment and holds the store's content.

```mermaid
flowchart LR
  subgraph Flagsmith [Flagsmith, self-hosted in Docker]
    F1[subscription_placement<br/>multivariate flag + experiment]
    F2[store_catalog<br/>remote config JSON]
    F3[subscription_offer<br/>remote config JSON]
    EV[(Events warehouse<br/>Flagsmith Postgres)]
    AN[Bayesian analysis<br/>lift, CI, chance to win]
  end
  B[Store in the browser<br/>JS SDK] -- useExperiment: variant + exposure --> F1
  B -- reads --> F2 & F3
  B -- subscription_selected --> EV
  S[SubBoost server<br/>Node SDK] -- reads prices --> F2 & F3
  S -- purchase_completed<br/>subscription_created<br/>checkout_abandoned --> EV
  SIM[Simulator<br/>Node SDK] -- getExperimentFlag + events --> F1 & EV
  SIM -- pays through --> S
  EV --> AN
  D[SubBoost dashboard] -- Admin API: results --> AN
  D -- results --> AI[Claude readout]
```

| Flagsmith feature | What SubBoost does with it | Where in the code |
| --- | --- | --- |
| **Multivariate flag** | `subscription_placement` with values `product_page` (control), `cart`, `checkout`, each with a variation key | `experiment.config.json`, `scripts/experiment.mjs` |
| **Experimentation** | One experiment with the hypothesis, a 34/33/33 split, 100% rollout and six metrics (primary first, guardrails as "not decrease / not increase") | `scripts/experiment.mjs` |
| **Remote config** | `store_catalog` (products, prices, shipping) and `subscription_offer` (discount, frequencies, copy) are JSON flag values. No product or price is hardcoded. Change them in Flagsmith and the store changes. | `scripts/seed.mjs`, `flagsmith/seed/` |
| **Identities and traits** | Each visitor is a Flagsmith identity (`web_<uuid>` in the browser, `sim_<run>_<n>` for simulated ones) with a `traffic` trait (`web` / `simulated`). Same identity, same variant, every time. | `app/src/flagsmith.js`, `scripts/simulate.mjs` |
| **Exposure events** | `useExperiment('subscription_placement')` (React SDK) and `getExperimentFlag()` (Node SDK) return the variant **and** record the `$flag_exposure` | `app/src/store/Store.jsx`, `scripts/simulate.mjs` |
| **Custom events** | `trackEvent()` from the JS SDK (opt-in) and the Node SDK (payments, abandonment), with metadata such as `source: simulated` | `app/src/store/Store.jsx`, `server/orders.mjs` |
| **Metrics** | Six environment metrics: Occurrence and Mean aggregations, with directions | `scripts/experiment.mjs` |
| **Results** | Flagsmith's own analysis (per-variant totals, lift, 95% credible interval, chance to beat control, sample-ratio check), read through the Admin API. The dashboard computes nothing itself. | `server/experiment.mjs` |
| **Self-hosting** | Flagsmith runs locally with Docker Compose. Events are stored in Flagsmith's own Postgres ("Flagsmith database" warehouse). | `flagsmith/docker-compose.yml`, `scripts/bootstrap.mjs` |

Everything is created by scripts through the Flagsmith Admin API, so the setup can be repeated. You can also see and edit all of it in the Flagsmith dashboard.

---

## 3. Results

Experiment running on self-hosted Flagsmith; results computed by Flagsmith on 28 Nov 2026, 23:41 IST. **6,005 visitors**: 6,000 simulated shoppers (see [section 6](#6-the-simulator-and-its-honest-limits)) plus a few real browser visits from testing. The raw Flagsmith payload is saved in [`results/latest.json`](results/latest.json).

### Traffic was split correctly

| | A · Product page | B · Cart | C · Checkout |
| --- | --- | --- | --- |
| Exposed visitors | 2,045 (34.1%) | 1,971 (32.8%) | 1,989 (33.1%) |

Flagsmith's sample-ratio check: **p = 0.96** against the planned 34 / 33 / 33 split, so there's no sign of a broken split.

### What Flagsmith measured

| Metric | A · Product page (control) | B · Cart | C · Checkout |
| --- | --- | --- | --- |
| **Primary:** subscription on a paid order | 3.3% | 3.1% · −6.9% · 33% · inconclusive | **4.2% · +25.5% · 90% · inconclusive** |
| Subscription selected (opt-in) | 9.0% | 6.2% · −31.0% · <0.1% · losing | 5.1% · −43.9% · <0.1% · losing |
| New recurring revenue per visitor | ₹24.61/month | ₹24.16 · −1.8% · 46% | ₹29.70 · +20.7% · 84% · inconclusive |
| **Guardrail:** revenue per visitor | ₹190.73 | ₹180.29 · −5.5% · 18% · holding | **₹159.65 · −16.3% · 0.1% · breached** |
| **Guardrail:** purchase completed | 24.4% | 22.5% · −7.7% · 7% · holding | **20.5% · −15.8% · <0.1% · breached** |
| **Guardrail:** checkout abandoned | 6.8% | 6.8% · +0.0% · 50% · holding | 7.1% · +4.3% · 36% · holding |

Each cell reads: value · lift vs A · Flagsmith's chance it beats A · verdict. "Winning" needs a chance above 95%, and a guardrail is "breached" below 5%. 95% credible intervals for C: primary −14.0% to +65.0%, revenue per visitor −26.8% to −5.8%, purchases −25.5% to −6.0%.

### What it means

1. **Checkout probably does win on subscriptions, but it isn't proven.** 4.2% of checkout visitors finished a paid order with a subscription, against 3.3% on the product page. Flagsmith puts the chance that this is real at 89.7%, short of the 95% bar. The interval still includes "no change".
2. **It costs too much today.** The checkout group bought less (20.5% vs 24.4%) and paid ₹31 less per visitor. Flagsmith is over 99.9% sure both drops are real. The hypothesis required revenue and purchases **not** to fall, so **C fails**.
3. **Why:** the product-page offer reaches every shopper, and a visible 15% saving makes some of them buy at all. At checkout the offer only reaches people who already decided to buy. They subscribe more often when they see it (5.1% opt in, and 82% of those pay), but the store loses the extra buyers the product page was bringing in.
4. **Opt-ins alone would have told the wrong story.** The product page has by far the most opt-ins (9.0%), but many of them never pay. That's why the primary metric is a subscription on a **paid** order, not the click.
5. **Per 1,000 visitors**, checkout brings in **₹5,090 more recurring revenue a month** but **₹31,080 less revenue today**. Even if every one of those subscriptions stayed, it would take about six months to pay back. And the recurring gain itself isn't certain yet (84%).
6. **The cart (B) is no better than the product page** on anything. It gets fewer opt-ins and no gain anywhere.

**Decision:** keep the offer on the product page (A). Don't roll out checkout or cart.

**Next experiment:** keep the product-page offer, and also show it again at checkout to shoppers who didn't take it ("product page + checkout reminder" vs "product page only"). The aim is to keep the product page's extra buyers and add the checkout's extra subscribers. Primary metric `subscription_created`, guardrail revenue per visitor.

### Screenshots

The Brewline demo store. Every product, price, the shipping rule and the banner text come from the `store_catalog` flag in Flagsmith.

| Desktop | Phone |
| --- | --- |
| ![Store home on desktop](docs/screenshots/store-home.jpg) | <img src="docs/screenshots/store-mobile.jpg" alt="Store home on a phone" width="260"> |

The offer in each variant (same copy, different place):

| A · Product page | B · Cart | C · Checkout |
| --- | --- | --- |
| ![Variant A](docs/screenshots/variant-a-product-page.jpg) | ![Variant B](docs/screenshots/variant-b-cart.jpg) | ![Variant C](docs/screenshots/variant-c-checkout.jpg) |

### The experiment in Flagsmith

**Experiment overview.** The hypothesis, the `subscription_placement` flag, the 34 / 33 / 33 rollout, 6,005 enrolled users. Flagsmith's banner says to "consider rolling out checkout". That banner looks **only at the primary metric**. The guardrails (below, and on the SubBoost dashboard, both from Flagsmith's results API) are why we don't.

![Flagsmith experiment overview](docs/screenshots/flagsmith-experiment-overview.jpg)

**Primary metric analysis.** Lift with the 95% credible interval and win probability per variant: checkout +25.5% [−14.0%, +65.0%], 90%; cart −6.9%, 33%.

![Flagsmith primary metric analysis](docs/screenshots/flagsmith-primary-analysis.jpg)

**Exposures.** Control 2,045 (34%), cart 1,971 (33%), checkout 1,989 (33%), matching the planned split.

![Flagsmith exposures](docs/screenshots/flagsmith-exposures.jpg)

**The six metrics**, computed from the Postgres events warehouse:

![Flagsmith metrics](docs/screenshots/flagsmith-metrics.jpg)

**The flags.** `subscription_placement` (the experiment) plus the two remote-config flags that hold the store's content:

![Flagsmith features](docs/screenshots/flagsmith-features.jpg)

The Flagsmith UI charts only the primary metric. The SubBoost dashboard (top of this README) shows every metric, guardrails included, from Flagsmith's own results API.

---

## 4. Set it up on your machine (step by step)

You need **Node.js 20.19 or newer** and **Docker Desktop**. Tested on macOS with Node 24.

### Step 1: Get the code

```bash
git clone https://github.com/rokadepiyush49-rgb/SubBoost-Flagsmith.git
cd SubBoost-Flagsmith
npm install
```

### Step 2: Start Flagsmith

```bash
npm run flagsmith:up
```

This starts Flagsmith, its task processor and Postgres in Docker (Experimentation is switched on in `flagsmith/docker-compose.yml`). The first start takes a minute or two. Open <http://localhost:8000> and **sign up**. The first account on a new Flagsmith is the admin.

### Step 3: Tell the scripts how to log in

```bash
cp flagsmith/.admin.env.example flagsmith/.admin.env
```

Edit `flagsmith/.admin.env` and put in the email and password you just signed up with. This file is git-ignored.

### Step 4: Create the Flagsmith project

```bash
npm run bootstrap
```

This creates the organisation **SubBoost**, a project, a **Development** environment, a server-side key and the events warehouse, then writes the keys to `.env` (git-ignored).

### Step 5: Put the store's content into Flagsmith

```bash
npm run seed
```

This creates the `store_catalog` and `subscription_offer` flags from `flagsmith/seed/*.json`. From now on, Flagsmith is the source of truth: edit the values in the Flagsmith dashboard and the store follows.

### Step 6: Create and start the experiment

```bash
npm run experiment:create
```

```bash
npm run experiment:start
```

`create` makes the multivariate flag, its variants, the six metrics and the experiment (as a draft). `start` starts it. You can also start it from the Flagsmith dashboard (Experiments).

### Step 7: Run the store

```bash
npm run dev
```

- Store: <http://localhost:5190>
- Results dashboard: <http://localhost:5190/dashboard>

### Step 8: Send traffic and read the results

Browse and buy in the store, or simulate shoppers (in a second terminal, while `npm run dev` is running):

```bash
npm run simulate -- 6000
```

Wait a minute for Flagsmith to process the events, then press **Refresh from Flagsmith** on the dashboard, or:

```bash
npm run experiment:results
```

Flagsmith recomputes results at most once every 5 minutes.

### Optional: the AI readout

Add a Claude API key to `.env` and restart `npm run dev`:

```
ANTHROPIC_API_KEY=sk-ant-...
```

The dashboard then shows **Explain these results**. Without a key, everything else works and the panel says how to turn it on.

### All commands

| Command | What it does |
| --- | --- |
| `npm run flagsmith:up` / `flagsmith:down` | Start / stop Flagsmith in Docker |
| `npm run bootstrap` | Create org, project, environment, server key, warehouse; write `.env` |
| `npm run seed` | Create the remote-config flags (`-- --force` overwrites them from `flagsmith/seed/`) |
| `npm run experiment:create` | Create the flag, variants, metrics and draft experiment |
| `npm run experiment:start` | Start the experiment |
| `npm run experiment:status` | Show ids and status |
| `npm run experiment:results` | Refresh and print results; save them to `results/latest.json` |
| `npm run experiment:reset` | End and delete the experiment, its metrics and its flag (keeps the store flags) |
| `npm run simulate -- <n>` | Simulate `n` shoppers through Flagsmith and the server |
| `npm run simulate -- --dry 20000` | Run only the behaviour model, with no Flagsmith events, to see what its assumptions imply |
| `npm run dev` | Store, dashboard and API on port 5190 |
| `npm run build` then `npm start` | Production build and server |

---

## 5. Try it yourself

1. Open <http://localhost:5190>. The dark bar at the bottom (a demo aid) shows which variant Flagsmith gave you.
2. Open a coffee. In variant **A** the offer is on the product page. In **B** it's in the cart, in **C** at checkout.
3. Opt in, add to cart, check out and pay with **Test card: payment approved**. No card details are asked for and nothing is charged.
4. Try **Test card: payment declined** to see the decline path. Close the tab with an unpaid checkout and the store records `checkout_abandoned`.
5. Click **New visitor** in the bottom bar to become a new shopper. You may land in a different variant.
6. Open **Results** to see the dashboard.

Edit the `store_catalog` flag in Flagsmith (for example, change a price) and reload the store: the price changes, and the server charges the new price.

---

## 6. The simulator and its honest limits

The hackathon allows simulated traffic, and a small demo store can't get thousands of real shoppers in four days. So most of the traffic comes from `scripts/simulate.mjs`.

**What is real:** every simulated shopper is a real Flagsmith identity. Flagsmith picks its variant and records a real exposure (`getExperimentFlag`). Its opt-ins are real events, and its payments go through the same server endpoint as the browser store, which sends the revenue events. Flagsmith computes the results exactly as it would for real shoppers.

**What is assumed:** how the shoppers behave. Every assumption is in [`simulator/model.json`](simulator/model.json), with the reasoning next to it:

- 42% add to cart, 68% of those go to checkout, 80% of those pay.
- Shoppers who see the offer opt in **10%** of the time on the product page, **15%** in the cart and **20%** at checkout. Later in the journey, shoppers are more committed, so the offer reads as savings on an order they already want. This is the mechanism the hypothesis bets on.
- A shopper who opts in on the product page usually adds to cart (80%), and 15% of them remove the subscription in the cart.
- An extra decision at checkout makes shoppers who decline it 3 points less likely to pay.
- 3% of payments are declined.

**So the simulated result can only reflect these assumptions.** It shows that the whole pipeline works and how to read the result. It does not prove what real shoppers would do. Run `npm run simulate -- --dry 20000` to see what the assumptions imply without Flagsmith. To learn the real answer, point real traffic at the store: the code doesn't change.

**How to tell simulated data apart:** simulated identities start with `sim_` and have the trait `traffic = simulated`. Every simulated event carries `metadata.source = "simulated"`. Browser shoppers are `web_…` with `traffic = web`.

---

## Demo film

[`docs/subboost-film.mp4`](docs/subboost-film.mp4) is a 36-second launch film, 1920×1080 at 30 fps. Everything in it is made from this repo:

- **Picture:** [`video/film.html`](video/film.html) draws every frame from a timestamp (`renderAt(t)`), using the real store, dashboard and Flagsmith screenshots in `docs/screenshots/`. [`video/render.mjs`](video/render.mjs) renders it frame by frame in headless Chrome and encodes it with ffmpeg.
- **Voice:** an ElevenLabs voiceover (`video/assets/voice/voiceover.mp3`). The scene timings are cued to its sentence starts.
- **Music and sound effects:** synthesised in code and timed to the film ([`video/audio.mjs`](video/audio.mjs)), then mixed under the voice.

Rebuild it with `npm run video` (needs Google Chrome and ffmpeg). Open `video/film.html?play` to preview it live in a browser.

## 7. How the code is organised

```
experiment.config.json    the experiment as data: flag, variants, metrics, hypothesis
flagsmith/
  docker-compose.yml      self-hosted Flagsmith with Experimentation on
  seed/                   starting values for the store_catalog and subscription_offer flags
scripts/
  bootstrap.mjs           org, project, environment, server key, warehouse, .env
  seed.mjs                store content into Flagsmith remote-config flags
  experiment.mjs          create / start / status / results / reset
  simulate.mjs            simulated shoppers
  lib/flagsmith-api.mjs   small Flagsmith Admin API client
server.mjs                one server: store, dashboard, API (Vite middleware in dev)
server/
  flagsmith.mjs           Node SDK: reads store flags, sends server-side events
  orders.mjs              demo payment, then purchase_completed / subscription_created
  experiment.mjs          reads experiment + results from the Flagsmith Admin API
  explain.mjs             Claude readout of the results
shared/pricing.js         event names and pricing rules shared by browser, server, simulator
app/
  index.html, src/store/      the Brewline Coffee demo store (React + Flagsmith React SDK)
  dashboard.html, src/dashboard/  the SubBoost results dashboard
simulator/model.json      the simulated shoppers' behaviour (assumptions)
```

---

## 8. Troubleshooting

| Problem | Fix |
| --- | --- |
| Store says it can't reach Flagsmith | Is Docker running? `npm run flagsmith:up`, then check <http://localhost:8000/health>. |
| Bottom bar says "not enrolled" | The experiment isn't running: `npm run experiment:start`. |
| Dashboard says "No results yet" | Send traffic, wait a minute, then press **Refresh from Flagsmith**. Flagsmith needs 50 visitors and 5 conversions per variant for lift and chance to win. |
| "Flagsmith recomputes results at most once every 5 minutes" | That's Flagsmith's rate limit. Wait and refresh again. |
| `npm run simulate` can't reach the server | Start `npm run dev` first. Payments go through the server. |
| `Login failed` in the scripts | Check `flagsmith/.admin.env` matches the account you signed up with at <http://localhost:8000>. |
| Want to start over | `npm run experiment:reset`, then `npm run experiment:create` and `npm run experiment:start`. |

---

Made by Piyush Rokade for the [WeMakeDevs × Flagsmith hackathon](https://www.wemakedevs.org/hackathons/flagsmith).
