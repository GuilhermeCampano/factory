// The shape of the answer every agent ends a stage with, as the JSON schema the SDK enforces.
export const ANSWER = {
  type: 'object',
  required: ['status', 'summary'],
  properties: {
    status: {
      type: 'string',
      enum: [
        'ready',
        'questions',
        'blocked',
        'built',
        'fixed',
        'question',
        'clean',
        'blockers',
        'pass',
        'fail',
        'triaged',
        'split',
        'respec',
      ],
    },
    summary: { type: 'string' },
    impact: { type: 'string', enum: ['high', 'medium', 'low'] },
    impactReason: { type: 'string' },
    pr: { type: 'integer' },
    evidence: { type: 'string' },
    items: { type: 'array', items: { type: 'string' } },
    // The verifier's cases, saved for the card's evidence page.
    cases: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'kind', 'text', 'check', 'result', 'proof'],
        properties: {
          id: { type: 'string' },
          kind: { type: 'string', enum: ['happy', 'bad', 'edge'] },
          text: { type: 'string' },
          check: { type: 'string', enum: ['unit', 'component', 'api', 'e2e', 'screenshot', 'a11y', 'manual'] },
          result: { type: 'string', enum: ['pass', 'fail', 'manual'] },
          proof: { type: 'string' },
          shots: { type: 'array', items: { type: 'string' } },
          wire: { type: 'string' }, // the requests and answers that prove it
          // The code that decides the outcome when the logic is not obvious: 3 to 15 lines as they stand, `file` is path:line.
          code: {
            type: 'object',
            required: ['file', 'snippet'],
            properties: { file: { type: 'string' }, snippet: { type: 'string' } },
          },
          dom: { type: 'string' }, // the accessibility or DOM snapshot of a screen state that has no wire
          data: { type: 'string' }, // what the store held before and after: rows, keys or files, only what changed
        },
      },
    },
    found: { type: 'array', items: { type: 'string' } },
    // The Planner's split: one story per slice, in the order they build; `after` names the slices each needs first.
    slices: {
      type: 'array',
      items: {
        type: 'object',
        required: ['title', 'value', 'criteria'],
        properties: {
          title: { type: 'string' },
          value: { type: 'string' },
          criteria: { type: 'array', items: { type: 'string' } },
          after: { type: 'array', items: { type: 'integer' } },
        },
      },
    },
    // The Planner's triage: priority, size and type for each issue it was given, with why in one line.
    triage: {
      type: 'array',
      items: {
        type: 'object',
        required: ['number', 'priority', 'size', 'type', 'why'],
        properties: {
          number: { type: 'integer' },
          priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] },
          size: { type: 'string', enum: ['XS', 'S', 'M', 'L', 'XL'] },
          type: { type: 'string', enum: ['feature', 'bug', 'chore', 'docs'] },
          why: { type: 'string' },
        },
      },
    },
    // What the run used (commands, dev server, widths, stack), and the code that decides the outcomes.
    ran: { type: 'array', items: { type: 'string' } },
    excerpts: {
      type: 'array',
      items: {
        type: 'object',
        required: ['file', 'snippet'],
        properties: { file: { type: 'string' }, why: { type: 'string' }, snippet: { type: 'string' } },
      },
    },
    // The Reviewer: the lenses it ran (`solo` alone when it reviewed solo) and every finding it kept, by bucket.
    reviewers: { type: 'array', items: { type: 'string' } },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['bucket', 'text'],
        properties: {
          bucket: { type: 'string', enum: ['blocker', 'question', 'nit', 'deferred', 'pre-existing'] },
          text: { type: 'string' },
          where: { type: 'string' }, // file:line
          settle: { type: 'string' }, // a deferred or pre-existing finding: what would close it
        },
      },
    },
    // The Builder: how the change follows each repo rule (factory.json `persistentFacts`).
    rules: {
      type: 'array',
      items: {
        type: 'object',
        required: ['rule', 'how'],
        properties: { rule: { type: 'string' }, how: { type: 'string' } },
      },
    },
    // The Builder's fix: the items it chose not to fix, by their id, with the reason.
    rejected: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'why'],
        properties: { id: { type: 'string' }, why: { type: 'string' } },
      },
    },
    questions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['text', 'options'],
        properties: {
          type: { type: 'string' },
          text: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
          recommended: { type: 'integer' },
          step: { type: 'string', enum: ['ux', 'architecture'] },
        },
      },
    },
  },
};
