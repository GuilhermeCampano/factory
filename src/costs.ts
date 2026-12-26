// What a change to an agent's model or effort would cost per story, estimated from the stage logs of past stories.
// Pure: it reads the cards' timelines it is given, so the board and the tests share it.

/** One session in a card's timeline, as src/runner.ts records it. Entries from before the model and effort were
 *  recorded carry neither: they are read as run on the agent's current setting. */
export interface Session {
  agent: string;
  cost?: number;
  model?: string;
  effort?: string;
}
export interface Setting {
  model: string;
  effort: string;
}
/** What one agent spent per story on one setting: the average over the stories it worked on with it. */
export interface Spend {
  usd: number;
  stories: number;
}
export interface Line {
  agent: string;
  from: Setting;
  to: Setting;
  /** Dollars per story on the current setting, or null with no past story to go by. */
  now: number | null;
  /** Dollars per story on the new setting, or null when nothing says what it would cost. */
  next: number | null;
  /** runs: past stories on the new setting; price: the current spend scaled by the models' prices; none: no estimate. */
  basis: 'runs' | 'price' | 'none';
  stories: number;
}

/** Dollars per million tokens for the models an agent can use, from Anthropic's pricing page (checked 2026-12-26):
 *  https://platform.claude.com/docs/en/about-claude/pricing. Update this table when the prices change. Haiku is its
 *  price for prompts up to 100,000 tokens. A pinned version (`claude-opus-5-5`) is priced by its family: Opus 5.5 and
 *  5.6 cost the same. */
export const PRICES: Record<string, { model: string; input: number; output: number; cacheRead: number }> = {
  opus: { model: 'Claude Opus 5.6', input: 4, output: 20, cacheRead: 0.2 },
  sonnet: { model: 'Claude Sonnet 5.6', input: 2, output: 10, cacheRead: 0.1 },
  haiku: { model: 'Claude Haiku 5.5', input: 0.1, output: 0.5, cacheRead: 0.01 },
};
export const PRICES_SOURCE = 'https://platform.claude.com/docs/en/about-claude/pricing';
/** How much the same work costs on a model, relative to the others. The stage logs keep one token total per session,
 *  not input and output apart, so this weighs output at a quarter of the tokens, about what an agent session writes. */
/** The price table's key for a model: `opus` for `opus` and `claude-opus-5-6` alike. */
export const familyOf = (model: string): string => /opus|sonnet|haiku/.exec(model)?.[0] ?? model;
export const weight = (model: string): number | undefined => {
  const p = PRICES[familyOf(model)];
  return p && 0.75 * p.input + 0.25 * p.output;
};

// By family: a story run on `opus` counts for `claude-opus-5-6` (and Opus 5.5 and 5.6 cost the same).
const key = (s: Setting) => `${familyOf(s.model)}/${s.effort}`;

/** Each agent's average spend per story, by setting. A story counts once per setting, whatever its sessions. */
export function spendBySetting(
  timelines: Session[][],
  current: Record<string, Setting>,
): Record<string, Record<string, Spend>> {
  const out: Record<string, Record<string, Spend>> = {};
  for (const sessions of timelines) {
    const story: Record<string, Record<string, number>> = {};
    for (const s of sessions) {
      const now = current[s.agent];
      if (!now || !(s.cost && s.cost > 0)) continue;
      const k = key({ model: s.model ?? now.model, effort: s.effort ?? now.effort });
      const a = (story[s.agent] ??= {});
      a[k] = (a[k] ?? 0) + s.cost;
    }
    for (const [agent, byKey] of Object.entries(story))
      for (const [k, usd] of Object.entries(byKey)) {
        const t = ((out[agent] ??= {})[k] ??= { usd: 0, stories: 0 });
        t.usd += usd;
        t.stories += 1;
      }
  }
  for (const byKey of Object.values(out)) for (const t of Object.values(byKey)) t.usd /= t.stories;
  return out;
}

/** One line per agent whose model or effort changes: what a story costs it now and with the change. */
export function estimate(
  spend: Record<string, Record<string, Spend>>,
  current: Record<string, Setting>,
  draft: Record<string, Setting>,
): Line[] {
  const lines: Line[] = [];
  for (const [agent, to] of Object.entries(draft)) {
    const from = current[agent];
    if (!from || key(from) === key(to)) continue;
    const had = spend[agent]?.[key(from)];
    const seen = spend[agent]?.[key(to)];
    const now = had ? had.usd : null;
    const was = weight(from.model),
      will = weight(to.model);
    if (seen) {
      lines.push({ agent, from, to, now, next: seen.usd, basis: 'runs', stories: seen.stories });
    } else if (had && from.effort === to.effort && was && will) {
      const next = (had.usd * will) / was;
      lines.push({ agent, from, to, now, next, basis: 'price', stories: had.stories });
    } else {
      lines.push({ agent, from, to, now, next: null, basis: 'none', stories: had?.stories ?? 0 });
    }
  }
  return lines;
}

/** The save bar's sentence for the lines: the difference per story, or why there is none. */
export function sayEstimate(lines: Line[]): string {
  if (!lines.length) return '';
  if (lines.some((l) => l.next == null || l.now == null)) {
    const l = lines.find((x) => x.next == null || x.now == null);
    if (l?.now == null) return 'No past stories to estimate the cost from yet';
    return `No past stories with ${l.to.model === l.from.model ? `${l.to.effort} effort` : `${l.to.model} at ${l.to.effort} effort`} to estimate the cost from`;
  }
  const diff = lines.reduce((s, l) => s + (l.next ?? 0) - (l.now ?? 0), 0);
  const stories = Math.min(...lines.map((l) => l.stories));
  const from = `from ${stories === 1 ? '1 past story' : `${String(stories)} past stories`}`;
  if (Math.abs(diff) < 0.005) return `About the same per story, ${from}`;
  const usd = `$${Math.abs(diff).toFixed(2)}`;
  return `About ${usd} ${diff > 0 ? 'more' : 'less'} per story, ${from}`;
}
