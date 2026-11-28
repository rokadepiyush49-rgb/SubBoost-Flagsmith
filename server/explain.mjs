// POST /api/explain: Claude reads the Flagsmith results (exactly what the
// dashboard shows) and writes a plain-language readout plus the next experiment
// to run. It only explains; the numbers and the verdicts come from Flagsmith.
//
// Needs ANTHROPIC_API_KEY (or another credential the Anthropic SDK resolves).
// Without one the dashboard says so and works without the AI panel.
import Anthropic from '@anthropic-ai/sdk';
import { readEnvFile } from '../scripts/lib/flagsmith-api.mjs';

const MODEL = 'claude-opus-5-5';
const env = { ...readEnvFile('.env'), ...process.env };
if (env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_API_KEY) process.env.ANTHROPIC_API_KEY = env.ANTHROPIC_API_KEY;

export const aiConfigured = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

const SYSTEM = `You are the experiment analyst inside SubBoost, a tool that helps e-commerce merchants grow recurring (subscription) revenue by A/B testing their store with Flagsmith.
You get one experiment's results exactly as Flagsmith computed them (Bayesian: lift vs control, 95% credible interval, chance to beat control; chance_to_win already accounts for metrics where lower is better).
Write for a merchant, not a statistician. Use only the numbers given; never invent data or round a range into a certainty. Visitors whose identity starts with "sim_" are simulated, so say the result reflects the simulator's assumptions, not real shoppers.
Format: plain text, four sections, each starting with "## ": "What happened", "Should we ship it?", "Watch-outs", "Next experiment". Use "- " bullets. Under 280 words in total.
In "Next experiment", propose ONE follow-up test that builds on this result: a one-sentence hypothesis, the Flagsmith multivariate flag name and its variants, the primary metric (an event name) and one guardrail.`;

let cache = { key: null, text: null };

export async function explain(report) {
  if (!aiConfigured()) {
    return { available: false, message: 'Set ANTHROPIC_API_KEY in .env (or the environment) and restart the server to turn on AI explanations.' };
  }
  const key = `${report.experiment.id}:${report.asOf}`;
  if (cache.key === key) return { available: true, text: cache.text, model: MODEL, cached: true };

  const input = {
    experiment: report.experiment,
    variants: report.variants,
    exposures: report.exposures,
    sample_ratio_mismatch_p_value: report.srmPValue,
    results_as_of: report.asOf,
    traffic_note: 'Most traffic is simulated (identities sim_*); a few may be real browser visitors (web_*).',
    metrics: report.metrics.map(({ name, event, aggregation, role, expectedDirection, variants, inference }) => ({
      name,
      event,
      aggregation,
      role,
      expected_direction: expectedDirection,
      per_variant: variants,
      vs_control: inference,
    })),
  };

  const client = new Anthropic();
  try {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: 'medium' },
      // If a safety classifier declines, re-run on Anthropic's recommended fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      messages: [{ role: 'user', content: `Explain these Flagsmith results:\n\n${JSON.stringify(input, null, 2)}` }],
    });
    if (response.stop_reason === 'refusal') {
      return { available: true, error: 'Claude declined to answer this request.' };
    }
    const text = response.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    cache = { key, text };
    return { available: true, text, model: response.model };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) return { available: false, message: 'The Anthropic API key was rejected.' };
    if (error instanceof Anthropic.RateLimitError) return { available: true, error: 'Rate limited by the Anthropic API. Try again in a minute.' };
    if (error instanceof Anthropic.APIError) return { available: true, error: `Anthropic API error ${error.status}: ${error.message}` };
    throw error;
  }
}
