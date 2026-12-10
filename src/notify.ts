// Phone pushes (OPS-01): a stop or a hand-off sends one ntfy message that names the card and what it needs, with a
// link to the issue or PR (the board, when factory.json gives a URL the phone can reach). ntfy's topic name is its
// password, so the URL may come from the environment (FACTORY_NTFY_URL) rather than the committed factory.json, and a
// token from FACTORY_NTFY_TOKEN. Each push is sent once: its key is kept in state.json.

export interface Push {
  /** What makes this push unique (a stop's time, a PR's hand-off round): it is sent once per key. */
  key: string;
  title: string;
  body: string;
  /** Where tapping the push goes. */
  click: string;
  tags: string[];
  priority: 'default' | 'high';
}
export interface NotifyConfig {
  ntfy?: string;
  /** The board as the phone reaches it (a tunnel or LAN address): adds an "Open the board" action. */
  boardUrl?: string;
}

const short = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const label = (c: { number: number; code?: string; title: string }) =>
  `${c.code ? `${c.code} ` : ''}#${String(c.number)} ${c.title}`;

/** The push for a stop: the card, the question in short, and how to answer. */
export function stopPush(
  c: { number: number; code?: string; title: string; url: string },
  w: { title: string; kind: string; at: string; questions: { text: string }[] },
): Push {
  const first = w.questions[0]?.text.split('\n')[0] ?? '';
  const more = w.questions.length > 1 ? ` (+${String(w.questions.length - 1)} more)` : '';
  return {
    key: `stop:${String(c.number)}:${w.at}`,
    title: short(`${label(c)}: ${w.title}`, 120),
    body: short(
      `${w.kind === 'approve' ? 'Approve the plan, or say what to change.' : first ? `${first}${more}` : 'The card waits for you.'} Answer on the board or in a comment on the issue.`,
      400,
    ),
    click: c.url,
    tags: [w.kind === 'budget' ? 'moneybag' : w.kind === 'approve' ? 'white_check_mark' : 'raising_hand'],
    priority: 'high',
  };
}

/** The push for a hand-off, sent once CI passed on the PR's latest commit: it is the owner's to merge. */
export function handoffPush(
  c: { number: number; code?: string; title: string },
  pr: number,
  prUrl: string,
  round: number,
): Push {
  return {
    key: `handoff:${String(pr)}:${String(round)}`,
    title: short(`${label(c)}: ready to merge`, 120),
    body: `PR #${String(pr)} is reviewed, verified and green on CI. Read the walkthrough and merge it.`,
    click: prUrl,
    tags: ['rocket'],
    priority: 'default',
  };
}

/** The ntfy URL and token to use, the environment winning over factory.json. */
export function target(
  n: NotifyConfig | undefined,
  env: Record<string, string | undefined>,
): { url: string; token?: string } | null {
  const url = env.FACTORY_NTFY_URL || n?.ntfy || '';
  if (!/^https?:\/\//.test(url)) return null;
  return { url, ...(env.FACTORY_NTFY_TOKEN ? { token: env.FACTORY_NTFY_TOKEN } : {}) };
}

/** The request ntfy takes: the body is the message, the headers carry the rest (https://docs.ntfy.sh/publish/). */
export function request(p: Push, boardUrl?: string, token?: string): { headers: Record<string, string>; body: string } {
  // HTTP headers are Latin-1: ntfy reads RFC 2047 encoded words for the rest.
  const header = (s: string) =>
    /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
  const headers: Record<string, string> = {
    Title: header(p.title),
    Click: p.click,
    Tags: p.tags.join(','),
    Priority: p.priority,
  };
  if (boardUrl) headers.Actions = `view, Open the board, ${boardUrl}`;
  if (token) headers.Authorization = `Bearer ${token}`;
  return { headers, body: p.body };
}
