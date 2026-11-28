#!/usr/bin/env node
// Creates, starts and reports on the experiment described in experiment.config.json,
// through the Flagsmith Admin API (same calls the dashboard makes).
//
//   node scripts/experiment.mjs create    multivariate flag + keyed variants + metrics + DRAFT experiment
//   node scripts/experiment.mjs start     start the draft (locks the flag's variations)
//   node scripts/experiment.mjs status    ids and status
//   node scripts/experiment.mjs results   refresh, print and save results to results/latest.json
//   node scripts/experiment.mjs reset     end + delete experiment, metrics and flag (keeps store_catalog / subscription_offer)
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { api, results, loadState, saveState, loadConfig, ROOT, FLAGSMITH_URL } from './lib/flagsmith-api.mjs';

const cmd = process.argv[2] ?? 'status';
const config = loadConfig();
const state = loadState();
if (!state.environmentKey) throw new Error('Run `npm run bootstrap` first.');
const { projectId, environmentKey: envKey } = state;
const expBase = `/environments/${envKey}/experiments/`;
const dashboard = (id) => `${FLAGSMITH_URL}/project/${projectId}/environment/${envKey}/experiments/${id}`;

async function create() {
  const { flag, metrics, experiment } = config;
  const weights = flag.variants.reduce((s, v) => s + (v.weight ?? 0), 0);
  if (weights > 100) throw new Error(`Variant weights sum to ${weights}; must be <= 100 (control gets the rest).`);

  // 1. Multivariate flag. Its own value is the control.
  let feature = results(await api('GET', `/projects/${projectId}/features/?search=${flag.name}`)).find(
    (f) => f.name === flag.name,
  );
  feature ??= await api('POST', `/projects/${projectId}/features/`, {
    name: flag.name,
    description: flag.description,
    type: 'MULTIVARIATE',
    initial_value: flag.control,
    default_enabled: true,
  });
  console.log(`✓ flag        ${feature.name} (#${feature.id}) control="${flag.control}"`);

  // 2. One keyed variation per variant. Exposures are attributed to the key.
  const optsPath = `/projects/${projectId}/features/${feature.id}/mv-options/`;
  const existing = results(await api('GET', optsPath));
  const options = [];
  for (const v of flag.variants) {
    let opt = existing.find((o) => o.key === v.key);
    opt ??= await api('POST', optsPath, {
      feature: feature.id,
      type: 'unicode',
      string_value: v.value,
      key: v.key,
      default_percentage_allocation: 0,
    });
    options.push({ ...v, id: opt.id });
    console.log(`✓ variant     ${v.key}="${v.value}" (option #${opt.id}, weight ${v.weight}%)`);
  }

  // The environment default split is what Flagsmith's sample-ratio (SRM) check
  // compares exposures against; while variants sit at 0% it skips the check.
  // Set it to the planned split, through the same endpoint Flagsmith's
  // experiment service uses (it leaves the experiment's rollout override alone).
  const [defaultState] = results(await api('GET', `/environments/${envKey}/featurestates/?feature=${feature.id}`)).filter(
    (s) => !s.feature_segment && !s.identity,
  );
  const current = Object.fromEntries(
    (defaultState?.multivariate_feature_state_values ?? []).map((v) => [v.multivariate_feature_option, v.percentage_allocation]),
  );
  if (options.some((o) => current[o.id] !== o.weight)) {
    await api('PATCH', `/api/__future__/environments/${envKey}/features/${feature.id}/`, {
      environment_default: { enabled: true, variants: options.map((o) => ({ id: o.id, weight: o.weight })) },
    });
  }
  console.log(`✓ default split ${options.map((o) => `${o.key} ${o.weight}%`).join(', ')}, control ${100 - weights}% (for the sample-ratio check)`);

  // 3. Metrics (environment scoped). Two of them read the same event
  //    (order_placed) with different aggregations: a metric can be attached to
  //    an experiment only once, so Mean and Occurrence need a metric each.
  const metricsPath = `/environments/${envKey}/experiment-metrics/`;
  const existingMetrics = results(await api('GET', metricsPath));
  const attached = [];
  for (const metric of metrics) {
    let m = existingMetrics.find((x) => x.name === metric.name);
    m ??= await api('POST', metricsPath, {
      name: metric.name,
      description: metric.description ?? '',
      aggregation: metric.aggregation,
      direction: metric.direction,
      definition: { version: 1, event: metric.event },
    });
    attached.push({ ...metric, id: m.id });
    console.log(
      `✓ metric      ${metric.role.padEnd(9)} "${m.name}" (#${m.id}) ${metric.aggregation}(${metric.event}) expected ${metric.expectedDirection}`,
    );
  }

  // 4. Experiment, in DRAFT. The expected direction is what makes a metric a
  //    goal (increase) or a guardrail (not_decrease). Primary is listed first.
  let exp = results(await api('GET', expBase)).find((e) => e.name === experiment.name);
  exp ??= await api('POST', expBase, {
    feature: feature.id,
    name: experiment.name,
    hypothesis: experiment.hypothesis,
    metrics: attached.map((m) => ({ metric: m.id, expected_direction: m.expectedDirection })),
    experiment_rollout: {
      enabled: true,
      rollout_percentage: experiment.rolloutPercentage,
      feature_state_value: { type: 'string', value: flag.control },
      multivariate_feature_state_values: options.map((o) => ({
        multivariate_feature_option: o.id,
        percentage_allocation: o.weight,
      })),
    },
  });
  console.log(`✓ experiment  ${exp.name} (#${exp.id}) status=${exp.status}`);

  Object.assign(state, {
    featureId: feature.id,
    metricIds: attached.map((m) => m.id),
    experimentId: exp.id,
  });
  saveState(state);
  console.log(`\n${dashboard(exp.id)}`);
}

async function start() {
  const exp = await api('POST', `${expBase}${requireId()}/start/`);
  console.log(`✓ started experiment #${exp.id ?? state.experimentId} status=${exp.status ?? 'running'}`);
}

async function status() {
  console.log(state);
  if (state.experimentId) {
    const exp = await api('GET', `${expBase}${state.experimentId}/`);
    console.log(`experiment #${exp.id} "${exp.name}" status=${exp.status}`);
  }
}

async function report() {
  const id = requireId();
  for (const panel of ['exposures', 'results']) {
    try {
      await api('POST', `${expBase}${id}/${panel}/refresh/`);
    } catch (e) {
      console.log(`(${panel} refresh skipped: ${e.status}; Flagsmith allows one refresh every 5 minutes)`);
    }
  }
  const exposures = await api('GET', `${expBase}${id}/exposures/`).catch((e) => ({ error: e.message }));
  const res = await api('GET', `${expBase}${id}/results/`);
  mkdirSync(resolve(ROOT, 'results'), { recursive: true });
  const out = { fetchedAt: new Date().toISOString(), exposures, results: res };
  writeFileSync(resolve(ROOT, 'results/latest.json'), JSON.stringify(out, null, 2) + '\n');
  printResults(res);
  console.log(`\nSaved results/latest.json\n${dashboard(id)}`);
}

// Prints one block per metric: per-variant mean, then lift, 95% credible
// interval and chance to beat control. Payload shape (self-hosted, Nov 2026):
//   { results: { as_of, payload: { srm_p_value, metrics: [
//       { metric_id, variants: { <key>: { n, sum, sum_squares } },
//         inference: { <key>: { lift, ci_low, ci_high, chance_to_win } } } ] } } }
function printResults(res) {
  const panel = res?.results ?? res;
  const metrics = panel?.payload?.metrics;
  if (!Array.isArray(metrics)) {
    console.log(panel?.payload === null ? 'Results not computed yet. Try again in a minute.' : JSON.stringify(res, null, 2));
    return;
  }
  const pct = (x, sign = true) => `${sign && x > 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
  const chance = (c) => (c > 0.999 ? '>99.9%' : c < 0.001 ? '<0.1%' : pct(c, false));
  // Same verdict bands as Flagsmith's statistics glossary.
  const verdict = (c) => (c > 0.95 ? 'winning' : c < 0.05 ? 'losing' : 'inconclusive');
  console.log(`As of ${panel.as_of}${panel.payload.srm_p_value != null ? ` · SRM p=${panel.payload.srm_p_value}` : ''}`);
  for (const m of metrics) {
    const cfg = config.metrics[(state.metricIds ?? []).indexOf(m.metric_id)] ?? { name: `metric #${m.metric_id}`, role: '?' };
    const isRate = cfg.aggregation === 'occurrence';
    console.log(`\n${cfg.role.toUpperCase()}: ${cfg.name} (${cfg.aggregation} of ${cfg.event}, expected ${cfg.expectedDirection})`);
    for (const [key, v] of Object.entries(m.variants)) {
      const mean = v.n ? v.sum / v.n : 0;
      console.log(`  ${key.padEnd(12)} n=${String(v.n).padStart(5)}  ${isRate ? pct(mean, false) : `₹${mean.toFixed(2)} per visitor`}`);
    }
    for (const [key, inf] of Object.entries(m.inference ?? {})) {
      if (!inf) {
        console.log(`  ${key}: collecting data (needs 50 visitors and 5 conversions per variant)`);
        continue;
      }
      console.log(
        `  ${key} vs control: lift ${pct(inf.lift)}, 95% CI [${pct(inf.ci_low)}, ${pct(inf.ci_high)}], ` +
          `chance to beat control ${chance(inf.chance_to_win)} → ${verdict(inf.chance_to_win)}`,
      );
    }
  }
}

// Ends and deletes the experiment, its metrics and its flag, so a fresh one can
// be created (an ended experiment cannot be restarted).
async function reset() {
  if (state.experimentId) {
    const path = `${expBase}${state.experimentId}/`;
    const exp = await api('GET', path).catch(() => null);
    if (exp && ['running', 'paused'].includes(String(exp.status).toLowerCase())) {
      await api('POST', `${path}complete/`, { rollout_decision: 'control' });
    }
    if (exp) await api('DELETE', path);
    console.log(`✓ deleted experiment #${state.experimentId}`);
  }
  for (const id of state.metricIds ?? []) {
    await api('DELETE', `/environments/${envKey}/experiment-metrics/${id}/`).catch(() => {});
    console.log(`✓ deleted metric #${id}`);
  }
  if (state.featureId) {
    await api('DELETE', `/projects/${projectId}/features/${state.featureId}/`).catch(() => {});
    console.log(`✓ deleted flag #${state.featureId}`);
  }
  for (const k of ['experimentId', 'metricIds', 'featureId']) delete state[k];
  saveState(state);
}

function requireId() {
  if (!state.experimentId) throw new Error('No experiment yet. Run `npm run experiment:create` first.');
  return state.experimentId;
}

await ({ create, start, status, results: report, reset }[cmd] ?? status)();
