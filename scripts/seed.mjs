#!/usr/bin/env node
// Puts the store's content into Flagsmith as two remote-config flags:
//
//   store_catalog       store name, shipping rules and the product list (JSON)
//   subscription_offer  the subscribe-and-save offer: discount, frequencies, copy (JSON)
//
// The app, the server and the simulator all read these flags from Flagsmith at
// runtime. Nothing in the code holds products, prices or offer copy. The files in
// flagsmith/seed/ are only the starting values: after seeding, edit the values in
// the Flagsmith dashboard (Features > store_catalog) and the store changes.
//
//   npm run seed            create the flags if they don't exist (never overwrites)
//   npm run seed -- --force overwrite the values in Flagsmith with flagsmith/seed/*.json
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { api, results, loadState, saveState, ROOT } from './lib/flagsmith-api.mjs';

const force = process.argv.includes('--force');
const state = loadState();
if (!state.environmentKey) throw new Error('Run `npm run bootstrap` first.');
const { projectId, environmentKey: envKey } = state;

const FLAGS = [
  {
    name: 'store_catalog',
    file: 'flagsmith/seed/store_catalog.json',
    description: 'Remote config (JSON). Store name, shipping rules and products with prices. Read by the storefront, the order server and the simulator.',
  },
  {
    name: 'subscription_offer',
    file: 'flagsmith/seed/subscription_offer.json',
    description: 'Remote config (JSON). The subscribe-and-save offer: discount %, delivery frequencies and copy. The same offer is shown in every variant of subscription_placement.',
  },
];

state.remoteConfig ??= {};
for (const flag of FLAGS) {
  const value = JSON.stringify(JSON.parse(readFileSync(resolve(ROOT, flag.file), 'utf8')));
  let feature = results(await api('GET', `/projects/${projectId}/features/?search=${flag.name}`)).find(
    (f) => f.name === flag.name,
  );
  if (!feature) {
    feature = await api('POST', `/projects/${projectId}/features/`, {
      name: flag.name,
      description: flag.description,
      type: 'STANDARD',
      initial_value: value,
      default_enabled: true,
    });
    console.log(`✓ created  ${flag.name} (#${feature.id}, ${value.length} chars)`);
  } else if (force) {
    // The environment's own feature state holds the value the SDKs serve.
    const fs = results(
      await api('GET', `/environments/${envKey}/featurestates/?feature=${feature.id}`),
    ).find((s) => !s.identity && !s.feature_segment);
    await api('PATCH', `/environments/${envKey}/featurestates/${fs.id}/`, {
      enabled: true,
      feature_state_value: value,
    });
    console.log(`✓ updated  ${flag.name} (#${feature.id}) from ${flag.file}`);
  } else {
    console.log(`· kept     ${flag.name} (#${feature.id}): already in Flagsmith (use --force to overwrite)`);
  }
  state.remoteConfig[flag.name] = feature.id;
}
saveState(state);
