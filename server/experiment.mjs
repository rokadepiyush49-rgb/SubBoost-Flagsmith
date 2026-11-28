// Reads the experiment and its results from the Flagsmith Admin API for the
// SubBoost dashboard. Every number on the dashboard comes from here: Flagsmith
// computes exposures, per-variant totals, lift, credible interval and chance to
// win; this module only reshapes them. Nothing is computed from local data.
import { api, results, loadState, loadConfig, FLAGSMITH_URL } from '../scripts/lib/flagsmith-api.mjs';

const pathFor = (state) => `/environments/${state.environmentKey}/experiments/${state.experimentId}/`;

function requireExperiment() {
  const state = loadState();
  if (!state.experimentId) throw new Error('No experiment yet. Run `npm run experiment:create`.');
  return state;
}

const sumPoints = (series, field) => {
  const totals = {};
  for (const point of series?.points ?? []) {
    for (const [key, n] of Object.entries(point[field] ?? {})) totals[key] = (totals[key] ?? 0) + n;
  }
  return totals;
};

/** Flagsmith's chance_to_win already accounts for "lower is better" metrics. */
function verdict(inference) {
  if (!inference) return 'collecting';
  if (inference.chance_to_win > 0.95) return 'better';
  if (inference.chance_to_win < 0.05) return 'worse';
  return 'inconclusive';
}

let cached = { at: 0, report: null };

export async function getReport({ fresh = false } = {}) {
  if (!fresh && cached.report && Date.now() - cached.at < 15_000) return cached.report;
  const state = requireExperiment();
  const config = loadConfig();
  const base = pathFor(state);
  const [experiment, metricDefs, res, exp] = await Promise.all([
    api('GET', base),
    api('GET', `/environments/${state.environmentKey}/experiment-metrics/`).then(results),
    api('GET', `${base}results/`).catch(() => null),
    api('GET', `${base}exposures/`).catch(() => null),
  ]);

  const resultsPanel = res?.results ?? res;
  const exposuresPanel = exp?.exposures ?? exp;
  const resultMetrics = new Map((resultsPanel?.payload?.metrics ?? []).map((m) => [m.metric_id, m]));
  const events = new Map(metricDefs.map((m) => [m.id, m.definition?.event]));

  // Variants as Flagsmith reports them: "control" plus each variation key.
  const variants = [
    { key: 'control', value: config.flag.control },
    ...config.flag.variants.map((v) => ({ key: v.key, value: v.value })),
  ];

  const metrics = experiment.metrics.map((m, i) => {
    const r = resultMetrics.get(m.metric);
    const converted = sumPoints(r?.conversions_timeseries, 'converted_identities');
    const def = metricDefs.find((d) => d.id === m.metric);
    return {
      id: m.metric,
      name: m.metric_name,
      description: def?.description ?? '',
      event: events.get(m.metric),
      aggregation: m.aggregation,
      direction: m.direction,
      expectedDirection: m.expected_direction,
      // Flagsmith treats the first metric as primary; not_* expectations are guardrails.
      role: i === 0 ? 'primary' : m.expected_direction.startsWith('not_') ? 'guardrail' : 'secondary',
      variants: Object.fromEntries(
        Object.entries(r?.variants ?? {}).map(([key, v]) => [
          key,
          { n: v.n, sum: v.sum, mean: v.n ? v.sum / v.n : 0, converted: converted[key] ?? null },
        ]),
      ),
      inference: Object.fromEntries(
        Object.entries(r?.inference ?? {}).map(([key, inf]) => [
          key,
          inf && {
            lift: inf.lift,
            ciLow: inf.ci_low,
            ciHigh: inf.ci_high,
            chanceToWin: inf.chance_to_win,
            verdict: verdict(inf),
          },
        ]),
      ),
    };
  });

  const report = {
    experiment: {
      id: experiment.id,
      name: experiment.name,
      hypothesis: experiment.hypothesis,
      status: experiment.status,
      flag: experiment.feature?.name,
    },
    variants,
    exposures: {
      byVariant: sumPoints(exposuresPanel?.payload?.timeseries, 'new_identities'),
      excluded: exposuresPanel?.payload?.excluded_identities ?? 0,
      asOf: exposuresPanel?.as_of ?? null,
    },
    srmPValue: resultsPanel?.payload?.srm_p_value ?? null,
    asOf: resultsPanel?.as_of ?? null,
    refreshRequestedAt: resultsPanel?.refresh_requested_at ?? null,
    metrics,
    links: {
      experiment: `${FLAGSMITH_URL}/project/${state.projectId}/environment/${state.environmentKey}/experiments/${state.experimentId}`,
      features: `${FLAGSMITH_URL}/project/${state.projectId}/environment/${state.environmentKey}/features`,
    },
  };
  cached = { at: Date.now(), report };
  return report;
}

/** Asks Flagsmith to recompute exposures and results (async; once per 5 minutes). */
export async function refreshResults() {
  const base = pathFor(requireExperiment());
  const out = {};
  for (const panel of ['exposures', 'results']) {
    try {
      await api('POST', `${base}${panel}/refresh/`);
      out[panel] = 'requested';
    } catch (e) {
      out[panel] = e.status === 429 ? 'rate_limited' : `error ${e.status ?? ''}`.trim();
    }
  }
  cached = { at: 0, report: null };
  return out;
}
