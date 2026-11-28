import { useCallback, useEffect, useState } from 'react';

// Every number on this page comes from GET /api/report, which reads the
// experiment and Flagsmith's own analysis from the Flagsmith Admin API
// (server/experiment.mjs). This file only formats and draws it.

const PLACEMENT_LABEL = { product_page: 'Product page', cart: 'Cart', checkout: 'Checkout' };
const LETTERS = ['A', 'B', 'C', 'D'];
const ROLE_LABEL = { primary: 'Primary', secondary: 'Secondary', guardrail: 'Guardrail' };

const pct = (x, digits = 1) => `${(x * 100).toFixed(digits)}%`;
const signedPct = (x) => `${x > 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
const inr = (x, digits = 2) => `₹${x.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
const chance = (c) => (c > 0.999 ? '>99.9%' : c < 0.001 ? '<0.1%' : pct(c, 0));
const fmtValue = (metric, v) => (metric.aggregation === 'occurrence' ? pct(v.mean) : inr(v.mean));
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

function variantMeta(report) {
  return report.variants.map((v, i) => ({
    ...v,
    letter: LETTERS[i],
    label: `${LETTERS[i]} · ${PLACEMENT_LABEL[v.value] ?? v.value}`,
    slot: i + 1, // categorical color slot, fixed by variant order
  }));
}

/** better/worse in business terms, adjusted for guardrails. */
function verdictChip(metric, inf) {
  if (!inf) return { cls: 'neutral', icon: '…', text: 'Collecting data' };
  if (metric.role === 'guardrail') {
    if (inf.verdict === 'worse') return { cls: 'critical', icon: '✕', text: 'Guardrail breached' };
    return { cls: 'good', icon: '✓', text: inf.verdict === 'better' ? 'Holding (better)' : 'Holding' };
  }
  if (inf.verdict === 'better') return { cls: 'good', icon: '▲', text: 'Winning' };
  if (inf.verdict === 'worse') return { cls: 'critical', icon: '▼', text: 'Losing' };
  return { cls: 'neutral', icon: '≈', text: 'Inconclusive' };
}

export default function Dashboard() {
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [refresh, setRefresh] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/report');
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setReport(body);
      setError(null);
      return body;
    } catch (e) {
      setError(e.message);
      return null;
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const requestRefresh = async () => {
    setRefresh({ state: 'working', text: 'Asking Flagsmith to recompute…' });
    const res = await fetch('/api/report/refresh', { method: 'POST' });
    const body = await res.json();
    if (body.results === 'rate_limited') {
      setRefresh({ state: 'info', text: 'Flagsmith recomputes results at most once every 5 minutes. Showing the latest computed results.' });
      return;
    }
    const before = report?.asOf;
    for (let i = 0; i < 18; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      const next = await load();
      if (next?.asOf && next.asOf !== before) {
        setRefresh({ state: 'info', text: `Updated from Flagsmith at ${when(next.asOf)}.` });
        return;
      }
    }
    setRefresh({ state: 'info', text: 'Flagsmith is still computing. Check back in a minute.' });
  };

  if (error && !report) return <Page><p className="notice critical">Couldn't load results: {error}</p></Page>;
  if (!report) return <Page><p className="muted">Loading results from Flagsmith…</p></Page>;

  const variants = variantMeta(report);
  const primary = report.metrics.find((m) => m.role === 'primary');
  const revenue = report.metrics.find((m) => m.event === 'purchase_completed' && m.aggregation === 'mean');
  const mrr = report.metrics.find((m) => m.event === 'subscription_created' && m.aggregation === 'mean');
  const hasResults = report.metrics.some((m) => Object.keys(m.variants).length);

  return (
    <Page>
      <section className="card head">
        <div className="head-top">
          <div>
            <p className="eyebrow">Experiment · flag <code>{report.experiment.flag}</code></p>
            <h1>{report.experiment.name}</h1>
          </div>
          <span className={`status ${report.experiment.status}`}>{report.experiment.status}</span>
        </div>
        <p className="hypothesis">
          <strong>Hypothesis.</strong> {report.experiment.hypothesis}
        </p>
        <div className="head-actions">
          <button className="btn primary" type="button" onClick={requestRefresh} disabled={refresh?.state === 'working'}>
            {refresh?.state === 'working' ? 'Refreshing…' : 'Refresh from Flagsmith'}
          </button>
          <a className="btn" href={report.links.experiment} target="_blank" rel="noreferrer">
            Open in Flagsmith ↗
          </a>
          <a className="btn" href="/">
            Open the store
          </a>
          <span className="muted small">Results computed by Flagsmith {when(report.asOf)}</span>
        </div>
        {refresh && refresh.state !== 'working' && <p className="muted small">{refresh.text}</p>}
        {refresh?.state === 'working' && <p className="muted small">{refresh.text}</p>}
      </section>

      <Traffic report={report} variants={variants} />

      {!hasResults ? (
        <section className="card">
          <h2>No results yet</h2>
          <p className="muted">
            Start the experiment (<code>npm run experiment:start</code>), send traffic (browse the store, or{' '}
            <code>npm run simulate</code>), then press <strong>Refresh from Flagsmith</strong>. Flagsmith needs 50 visitors and 5
            conversions per variant before it shows lift and chance to win.
          </p>
        </section>
      ) : (
        <>
          {primary && <PrimaryResult metric={primary} variants={variants} />}
          <MetricsTable metrics={report.metrics} variants={variants} />
          <LiftCharts metrics={report.metrics} variants={variants} />
          {revenue && mrr && <RevenueComparison revenue={revenue} mrr={mrr} variants={variants} />}
          <AiReadout report={report} />
        </>
      )}
    </Page>
  );
}

function Page({ children }) {
  return (
    <div className="viz-root">
      <header className="topbar">
        <span className="logo">
          <img src="/favicon.svg" alt="" width="28" height="28" /> SubBoost
        </span>
        <span className="muted small">Experiment with every customer interaction. Discover what drives recurring revenue.</span>
      </header>
      <main>{children}</main>
    </div>
  );
}

function Traffic({ report, variants }) {
  const total = Object.values(report.exposures.byVariant).reduce((s, n) => s + n, 0);
  const srm = report.srmPValue;
  return (
    <section className="card">
      <h2>Who saw what</h2>
      <p className="muted small">
        Visitors are bucketed by Flagsmith on their identity and counted (exposed) the moment they enter the store, the same moment
        for every variant. Planned split 34 / 33 / 33.
      </p>
      <div className="tiles">
        {variants.map((v) => {
          const n = report.exposures.byVariant[v.key] ?? 0;
          return (
            <div className="tile" key={v.key}>
              <span className="swatch" style={{ background: `var(--series-${v.slot})` }} />
              <span className="tile-label">{v.label}</span>
              <span className="tile-value">{n.toLocaleString('en-IN')}</span>
              <span className="muted small">{total ? pct(n / total) : '—'} of visitors</span>
            </div>
          );
        })}
      </div>
      <p className="small">
        {srm == null ? (
          <span className="muted">Sample-ratio check: not computed yet.</span>
        ) : srm < 0.01 ? (
          <span className="chip critical">✕ Sample ratio mismatch (p = {srm.toFixed(3)}): the split is off; check before trusting results.</span>
        ) : (
          <span className="chip good">✓ Split looks healthy (sample-ratio p = {srm.toFixed(2)})</span>
        )}
      </p>
    </section>
  );
}

function PrimaryResult({ metric, variants }) {
  return (
    <section className="card">
      <p className="eyebrow">Primary metric</p>
      <h2>{metric.name}</h2>
      <p className="muted small">{metric.description}</p>
      <div className="tiles">
        {variants.map((v) => {
          const cell = metric.variants[v.key];
          const inf = metric.inference[v.key];
          const chip = v.key === 'control' ? null : verdictChip(metric, inf);
          return (
            <div className="tile hero" key={v.key}>
              <span className="swatch" style={{ background: `var(--series-${v.slot})` }} />
              <span className="tile-label">{v.label}</span>
              <span className="tile-value">{cell ? fmtValue(metric, cell) : '—'}</span>
              <span className="muted small">
                {cell?.converted != null ? `${cell.converted} of ${cell.n} visitors` : cell ? `${cell.n} visitors` : ''}
              </span>
              {v.key === 'control' ? (
                <span className="muted small">Control</span>
              ) : inf ? (
                <span className="small">
                  {signedPct(inf.lift)} vs A · {chance(inf.chanceToWin)} chance to beat A{' '}
                  <span className={`chip ${chip.cls}`}>
                    {chip.icon} {chip.text}
                  </span>
                </span>
              ) : (
                <span className={`chip ${chip.cls}`}>
                  {chip.icon} {chip.text}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function MetricsTable({ metrics, variants }) {
  return (
    <section className="card">
      <h2>All metrics</h2>
      <p className="muted small">
        Rates are the share of exposed visitors with at least one event. ₹ values are per exposed visitor (visitors without the event
        count as ₹0). Lift, 95% credible interval and chance to beat control are Flagsmith's Bayesian analysis.
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Metric</th>
              {variants.map((v) => (
                <th scope="col" key={v.key}>
                  <span className="swatch" style={{ background: `var(--series-${v.slot})` }} /> {v.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {metrics.map((m) => (
              <tr key={m.id}>
                <th scope="row">
                  <span className={`role ${m.role}`}>{ROLE_LABEL[m.role]}</span>
                  <span className="metric-name">{m.name}</span>
                  <span className="muted small">
                    {m.aggregation} of <code>{m.event}</code> · {m.direction === 'down' ? 'lower is better' : 'higher is better'}
                  </span>
                </th>
                {variants.map((v) => {
                  const cell = m.variants[v.key];
                  const inf = m.inference[v.key];
                  const chip = verdictChip(m, inf);
                  return (
                    <td key={v.key}>
                      <span className="cell-value">{cell ? fmtValue(m, cell) : '—'}</span>
                      {v.key !== 'control' && (
                        <>
                          {inf && (
                            <span className="small">
                              {signedPct(inf.lift)} [{signedPct(inf.ciLow)}, {signedPct(inf.ciHigh)}] · {chance(inf.chanceToWin)}
                            </span>
                          )}
                          <span className={`chip ${chip.cls}`}>
                            {chip.icon} {chip.text}
                          </span>
                        </>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Charts
// ---------------------------------------------------------------------------

function useTooltip() {
  const [tip, setTip] = useState(null);
  const bind = (content) => ({
    onMouseMove: (e) => setTip({ x: e.clientX, y: e.clientY, content }),
    onMouseLeave: () => setTip(null),
    onFocus: (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      setTip({ x: r.left + r.width / 2, y: r.top, content });
    },
    onBlur: () => setTip(null),
    tabIndex: 0,
  });
  const node = tip && (
    <div className="tooltip" style={{ left: tip.x + 12, top: tip.y + 12 }} role="tooltip">
      {tip.content}
    </div>
  );
  return [bind, node];
}

/** Lift vs control with the 95% credible interval, one small chart per metric. */
function LiftCharts({ metrics, variants }) {
  const [bind, tip] = useTooltip();
  const treatments = variants.filter((v) => v.key !== 'control');
  return (
    <section className="card">
      <h2>Lift vs control (A · Product page)</h2>
      <p className="muted small">
        Dot = Flagsmith's best estimate of the change; line = 95% credible interval. A line that crosses 0 means "could be no
        change". For checkout abandonment, left of 0 is good.
      </p>
      <div className="lift-grid">
        {metrics.map((m) => {
          const infs = treatments.map((v) => [v, m.inference[v.key]]).filter(([, inf]) => inf);
          if (!infs.length) {
            return (
              <figure className="lift" key={m.id}>
                <figcaption>{m.name}</figcaption>
                <p className="muted small">Collecting data (needs 50 visitors and 5 conversions per variant).</p>
              </figure>
            );
          }
          const lo = Math.min(0, ...infs.map(([, i]) => i.ciLow));
          const hi = Math.max(0, ...infs.map(([, i]) => i.ciHigh));
          const pad = (hi - lo) * 0.08 || 0.05;
          const W = 520;
          const H = 30 + infs.length * 34;
          const L = 92;
          const R = 16;
          const x = (v) => L + ((v - (lo - pad)) / (hi - lo + 2 * pad)) * (W - L - R);
          return (
            <figure className="lift" key={m.id}>
              <figcaption>
                {m.name} <span className="muted small">({m.direction === 'down' ? 'lower is better' : 'higher is better'})</span>
              </figcaption>
              <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Lift vs control for ${m.name}`}>
                <line x1={x(0)} x2={x(0)} y1={6} y2={H - 18} className="zero" />
                <text x={x(0)} y={H - 4} textAnchor="middle" className="axis-label">
                  0 (no change)
                </text>
                {infs.map(([v, inf], i) => {
                  const y = 22 + i * 34;
                  const chip = verdictChip(m, inf);
                  return (
                    <g
                      key={v.key}
                      className="lift-row"
                      {...bind(
                        <>
                          <strong>{v.label}</strong>
                          <br />
                          Lift {signedPct(inf.lift)} · 95% CI [{signedPct(inf.ciLow)}, {signedPct(inf.ciHigh)}]
                          <br />
                          {chance(inf.chanceToWin)} chance to beat A · {chip.text}
                        </>,
                      )}
                    >
                      <rect x={0} y={y - 15} width={W} height={30} fill="transparent" />
                      <text x={0} y={y + 4} className="row-label">
                        {v.label.split(' · ')[1]}
                      </text>
                      <line x1={x(inf.ciLow)} x2={x(inf.ciHigh)} y1={y} y2={y} stroke={`var(--series-${v.slot})`} strokeWidth="2" strokeLinecap="round" />
                      <circle cx={x(inf.lift)} cy={y} r="6" fill={`var(--series-${v.slot})`} stroke="var(--surface-1)" strokeWidth="2" />
                      <text x={Math.min(x(inf.lift) + 10, W - R)} y={y - 9} className="value-label" textAnchor={x(inf.lift) > W - 80 ? 'end' : 'start'}>
                        {signedPct(inf.lift)}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </figure>
          );
        })}
      </div>
      {tip}
    </section>
  );
}

/** Revenue per visitor and new MRR per visitor: two charts, one scale each (no dual axis). */
function RevenueComparison({ revenue, mrr, variants }) {
  const [bind, tip] = useTooltip();
  const control = (m) => m.variants.control?.mean ?? 0;
  const per1000 = (x) => inr(x * 1000, 0);
  return (
    <section className="card">
      <h2>Revenue comparison</h2>
      <p className="muted small">
        Per exposed visitor, from Flagsmith's means of the server-confirmed events. "Per 1,000 visitors" is the same number × 1,000.
      </p>
      <div className="bars-grid">
        {[
          { metric: revenue, title: 'Paid today, per visitor', note: 'purchase_completed value' },
          { metric: mrr, title: 'New recurring revenue per visitor (per month)', note: 'subscription_created value' },
        ].map(({ metric, title, note }) => {
          const max = Math.max(...variants.map((v) => metric.variants[v.key]?.mean ?? 0)) || 1;
          return (
            <figure className="bars" key={metric.id}>
              <figcaption>
                {title} <span className="muted small">({note})</span>
              </figcaption>
              {variants.map((v) => {
                const cell = metric.variants[v.key];
                const mean = cell?.mean ?? 0;
                const inf = metric.inference[v.key];
                return (
                  <div
                    className="bar-row"
                    key={v.key}
                    {...bind(
                      <>
                        <strong>{v.label}</strong>
                        <br />
                        {inr(mean)} per visitor · {per1000(mean)} per 1,000 visitors
                        <br />
                        {cell ? `${cell.n} visitors` : ''}
                        {inf ? ` · ${signedPct(inf.lift)} vs A (${chance(inf.chanceToWin)} chance better)` : ''}
                      </>,
                    )}
                  >
                    <span className="bar-label">{v.label}</span>
                    <span className="bar-track">
                      <span className="bar" style={{ width: `${(mean / max) * 100}%`, background: `var(--series-${v.slot})` }} />
                    </span>
                    <span className="bar-value">{inr(mean)}</span>
                  </div>
                );
              })}
            </figure>
          );
        })}
      </div>
      <div className="table-wrap">
        <table className="compact">
          <thead>
            <tr>
              <th scope="col">Per 1,000 visitors</th>
              {variants.map((v) => (
                <th scope="col" key={v.key}>
                  {v.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[
              ['Paid today', revenue],
              ['New MRR (per month)', mrr],
            ].map(([label, m]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                {variants.map((v) => {
                  const mean = m.variants[v.key]?.mean ?? 0;
                  const delta = (mean - control(m)) * 1000;
                  return (
                    <td key={v.key}>
                      <span className="cell-value">{per1000(mean)}</span>
                      {v.key !== 'control' && (
                        <span className="small">
                          {delta >= 0 ? '+' : '−'}
                          {inr(Math.abs(delta), 0)} vs A
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {tip}
    </section>
  );
}

// ---------------------------------------------------------------------------
// AI readout
// ---------------------------------------------------------------------------

function AiReadout({ report }) {
  const [state, setState] = useState({ busy: false, data: null });
  const run = async () => {
    setState({ busy: true, data: null });
    try {
      const res = await fetch('/api/explain', { method: 'POST' });
      setState({ busy: false, data: await res.json() });
    } catch {
      setState({ busy: false, data: { error: 'Could not reach the server.' } });
    }
  };
  return (
    <section className="card ai">
      <h2>AI readout and next experiment</h2>
      <p className="muted small">
        Claude reads the Flagsmith results above (nothing else) and explains them in plain language, then proposes the next test.
      </p>
      {!report.ai ? (
        <p className="notice">
          AI is off. Add <code>ANTHROPIC_API_KEY=…</code> to <code>.env</code> and restart <code>npm run dev</code> to turn it on.
        </p>
      ) : (
        <button className="btn primary" type="button" onClick={run} disabled={state.busy}>
          {state.busy ? 'Claude is reading the results…' : 'Explain these results'}
        </button>
      )}
      {state.data?.message && <p className="notice">{state.data.message}</p>}
      {state.data?.error && <p className="notice critical">{state.data.error}</p>}
      {state.data?.text && (
        <div className="ai-text">
          {renderReadout(state.data.text)}
          <p className="muted small">Written by {state.data.model}. Check it against the numbers above.</p>
        </div>
      )}
    </section>
  );
}

/** Minimal renderer for "## heading" and "- bullet" lines. */
function renderReadout(text) {
  const out = [];
  let list = [];
  const flush = () => {
    if (list.length) out.push(<ul key={`ul${out.length}`}>{list}</ul>);
    list = [];
  };
  const inline = (s) => s.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part, i) =>
    part.startsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : part.startsWith('`') ? <code key={i}>{part.slice(1, -1)}</code> : part,
  );
  text.split('\n').forEach((line, i) => {
    const t = line.trim();
    if (!t) return flush();
    if (t.startsWith('## ')) {
      flush();
      out.push(<h3 key={i}>{t.slice(3)}</h3>);
    } else if (/^[-*] /.test(t)) {
      list.push(<li key={i}>{inline(t.slice(2))}</li>);
    } else {
      flush();
      out.push(<p key={i}>{inline(t)}</p>);
    }
  });
  flush();
  return out;
}
