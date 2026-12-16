// A diagram of the evidence report (docs/format/evidence.md, Diagrams). One shape for every kind; the fields a kind
// needs are checked by `diagramProblems`, since the SDK's schema keeps to plain properties.
const NODE = {
  type: 'object',
  required: ['label'],
  properties: {
    id: { type: 'string' },
    label: { type: 'string' },
    text: { type: 'string' },
    ref: { type: 'string' }, // path:line
    tone: { type: 'string', enum: ['main', 'ok', 'bad', 'muted', 'gap'] },
  },
};
const EDGE = {
  type: 'object',
  required: ['from', 'to'],
  properties: {
    from: { type: 'string' },
    to: { type: 'string' },
    label: { type: 'string' },
    ref: { type: 'string' },
    tone: { type: 'string', enum: ['main', 'ok', 'bad', 'muted', 'gap'] },
  },
};
const TREE: Record<string, unknown> = {
  type: 'object',
  required: ['label'],
  properties: { ...NODE.properties, children: { type: 'array', items: { type: 'object' } } },
};
export const DIAGRAM = {
  type: 'object',
  required: ['kind', 'title'],
  properties: {
    kind: { type: 'string', enum: ['flow', 'sequence', 'layers', 'state', 'tree', 'svg', 'text'] },
    title: { type: 'string' },
    cases: { type: 'array', items: { type: 'string' } },
    caption: { type: 'string' },
    nodes: { type: 'array', items: NODE }, // flow
    edges: { type: 'array', items: EDGE }, // flow, layers
    lanes: { type: 'array', items: NODE }, // sequence
    messages: { type: 'array', items: EDGE }, // sequence
    spans: {
      type: 'array',
      items: {
        type: 'object',
        required: ['from', 'to', 'label'],
        properties: { from: { type: 'integer' }, to: { type: 'integer' }, label: { type: 'string' } },
      },
    }, // sequence: messages from..to (1-based) marked, say "shape from the contract, not captured"
    layers: {
      type: 'array',
      items: {
        type: 'object',
        required: ['label', 'nodes'],
        properties: { label: { type: 'string' }, nodes: { type: 'array', items: NODE } },
      },
    },
    states: { type: 'array', items: NODE }, // state
    transitions: { type: 'array', items: EDGE }, // state
    initial: { type: 'string' }, // state
    root: TREE, // tree
    svg: { type: 'string' }, // svg: sanitised before it is shown
    text: { type: 'string' }, // text: ASCII, in a <pre>
  },
};

type Rec = Record<string, unknown>;
const list = (v: unknown): Rec[] =>
  Array.isArray(v) ? (v as unknown[]).filter((x): x is Rec => !!x && typeof x === 'object') : [];
const str = (v: unknown) => typeof v === 'string' && v.trim() !== '';

/**
 * What is wrong with a diagram for its kind, one line each; empty when it can be drawn. Ids must be unique and every
 * arrow must join two of them, so a renderer never guesses.
 */
export function diagramProblems(d: unknown, at = 'diagram'): string[] {
  if (!d || typeof d !== 'object') return [`${at}: not an object`];
  const x = d as Rec;
  const p: string[] = [];
  const kinds = DIAGRAM.properties.kind.enum;
  if (!kinds.includes(x.kind as string)) return [`${at}: kind must be one of ${kinds.join(', ')}`];
  if (!str(x.title)) p.push(`${at}: no title`);
  const ids = (nodes: Rec[], what: string) => {
    const seen = new Set<string>();
    for (const n of nodes) {
      if (!str(n.label)) p.push(`${at}: a ${what} has no label`);
      if (!str(n.id)) p.push(`${at}: a ${what} has no id`);
      else if (seen.has(n.id as string)) p.push(`${at}: the id ${n.id as string} is used twice`);
      else seen.add(n.id as string);
    }
    return seen;
  };
  const joins = (edges: Rec[], known: Set<string>, what: string) => {
    for (const e of edges)
      for (const end of ['from', 'to'])
        if (!known.has(e[end] as string)) p.push(`${at}: a ${what} goes ${end} ${String(e[end])}, which is not an id`);
  };
  switch (x.kind) {
    case 'flow': {
      const nodes = list(x.nodes);
      if (!nodes.length) p.push(`${at}: a flow needs nodes`);
      joins(list(x.edges), ids(nodes, 'node'), 'edge');
      break;
    }
    case 'sequence': {
      const lanes = list(x.lanes);
      if (lanes.length < 2) p.push(`${at}: a sequence needs two lanes or more`);
      const msgs = list(x.messages);
      if (!msgs.length) p.push(`${at}: a sequence needs messages`);
      joins(msgs, ids(lanes, 'lane'), 'message');
      for (const m of msgs) if (!str(m.label)) p.push(`${at}: a message has no label`);
      for (const s of list(x.spans))
        if (
          !Number.isInteger(s.from) ||
          !Number.isInteger(s.to) ||
          (s.from as number) < 1 ||
          (s.to as number) > msgs.length ||
          (s.from as number) > (s.to as number)
        )
          p.push(`${at}: a span must name messages 1 to ${String(msgs.length)}, first to last`);
      break;
    }
    case 'layers': {
      const ls = list(x.layers);
      if (!ls.length) p.push(`${at}: layers needs at least one layer`);
      const known = new Set<string>();
      for (const l of ls)
        for (const id of ids(list(l.nodes), 'box')) {
          if (known.has(id)) p.push(`${at}: the id ${id} is used twice`);
          known.add(id);
        }
      joins(list(x.edges), known, 'edge');
      break;
    }
    case 'state': {
      const known = ids(list(x.states), 'state');
      if (!known.size) p.push(`${at}: a state diagram needs states`);
      joins(list(x.transitions), known, 'transition');
      if (x.initial !== undefined && !known.has(x.initial as string)) p.push(`${at}: initial is not a state's id`);
      break;
    }
    case 'tree': {
      let count = 0;
      const walk = (n: unknown, depth: number) => {
        if (!n || typeof n !== 'object') return p.push(`${at}: a tree node is not an object`);
        if (++count > 200 || depth > 12) return p.push(`${at}: the tree is too big (200 nodes, 12 levels)`);
        if (!str((n as Rec).label)) p.push(`${at}: a tree node has no label`);
        for (const c of list((n as Rec).children)) walk(c, depth + 1);
        return 0;
      };
      if (!x.root) p.push(`${at}: a tree needs a root`);
      else walk(x.root, 0);
      break;
    }
    case 'svg':
      if (!str(x.svg)) p.push(`${at}: an svg diagram needs svg`);
      break;
    case 'text':
      if (!str(x.text)) p.push(`${at}: a text diagram needs text`);
      break;
  }
  return [...new Set(p)];
}

// The Builder's notes for the PR description (src/prbody.ts `PrBodyNotes`, docs/format/pr-body.md).
export const PR_BODY = {
  type: 'object',
  required: ['does'],
  properties: {
    does: { type: 'string' },
    major: { type: 'array', items: { type: 'string' } },
    minor: { type: 'array', items: { type: 'string' } },
    risk: {
      type: 'object',
      properties: {
        touches: { type: 'array', items: { type: 'string' } },
        harm: { type: 'string' },
        rollout: { type: 'string' },
        rollback: { type: 'string' },
      },
    },
    verified: {
      type: 'array',
      items: {
        type: 'object',
        required: ['command', 'result'],
        properties: { command: { type: 'string' }, result: { type: 'string' } },
      },
    },
    decision: { type: 'string' },
    outOfScope: { type: 'array', items: { type: 'string' } },
    lookClosely: {
      type: 'array',
      items: {
        type: 'object',
        required: ['where', 'why'],
        properties: { where: { type: 'string' }, why: { type: 'string' } },
      },
    },
    beforeAfter: { type: 'string' },
    tryByHand: { type: 'array', items: { type: 'string' } },
    config: { type: 'array', items: { type: 'string' } },
    leftForLater: { type: 'array', items: { type: 'string' } },
    size: { type: 'string' },
  },
};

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
    // The verifier's cases, saved for the card's evidence page (docs/format/evidence.md).
    cases: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'kind', 'text', 'check', 'result', 'proof'],
        properties: {
          id: { type: 'string' },
          kind: { type: 'string', enum: ['happy', 'bad', 'edge'] },
          text: { type: 'string' },
          check: {
            type: 'string',
            enum: ['unit', 'component', 'api', 'e2e', 'screenshot', 'a11y', 'ci', 'owner', 'manual'],
          },
          // `partial`: the case holds but its proof has a gap, named in `gap`. `for-you`: the owner checks it
          // (`manual` is the older word for it). Neither counts as passed.
          result: { type: 'string', enum: ['pass', 'partial', 'for-you', 'ci', 'fail', 'manual'] },
          proof: { type: 'string' },
          gap: { type: 'string' }, // a partial case: the missing test or proof, by name
          group: { type: 'string' }, // what the person does, in a few words: the report groups cases by it
          learn: { type: 'string' }, // one line a reader learns from this case about how the app works
          // A screenshot case next to its mockup (#238): each visible difference, intended (with the spec line) or a defect.
          design: {
            type: 'object',
            required: ['ref', 'differences'],
            properties: {
              ref: { type: 'string' },
              differences: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['text', 'verdict'],
                  properties: {
                    text: { type: 'string' },
                    verdict: { type: 'string', enum: ['intended', 'defect'] },
                    spec: { type: 'string' },
                  },
                },
              },
            },
          },
          tests: {
            type: 'array',
            items: {
              type: 'object',
              required: ['file', 'name'],
              properties: { file: { type: 'string' }, line: { type: 'integer' }, name: { type: 'string' } },
            },
          },
          shots: { type: 'array', items: { type: 'string' } },
          wire: { type: 'string' }, // the requests and answers that prove it
          // Set when `wire` was not captured in this run: where its shape comes from (an API contract, a client).
          wireFrom: { type: 'string' },
          // The code that decides the outcome when the logic is not obvious: 3 to 15 lines as they stand, `file` is path:line.
          code: {
            type: 'object',
            required: ['file', 'snippet'],
            properties: { file: { type: 'string' }, snippet: { type: 'string' } },
          },
          dom: { type: 'string' }, // the accessibility or DOM snapshot of a screen state that has no wire
          // What the store held before and after: rows, keys or files, only what changed. A string, or the two sides.
          data: {
            anyOf: [
              { type: 'string' },
              {
                type: 'object',
                required: ['before', 'after'],
                properties: { before: { type: 'string' }, after: { type: 'string' }, source: { type: 'string' } },
              },
            ],
          },
        },
      },
    },
    // The diagrams that explain the change (EVD-06): the kind that fits its architecture, or none.
    diagrams: { type: 'array', items: DIAGRAM },
    // Why a change that crosses components has no diagram: one line, at most 200 characters.
    noDiagram: { type: 'string' },
    // Review findings still open: a case they name cannot pass (it shows as partial).
    openFindings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['text'],
        properties: {
          text: { type: 'string' },
          where: { type: 'string' },
          cases: { type: 'array', items: { type: 'string' } },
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
        properties: {
          file: { type: 'string' }, // path:line or path:first-last
          why: { type: 'string' },
          snippet: { type: 'string' },
          cases: { type: 'array', items: { type: 'string' } }, // the cases it decides: shown once, in the first
        },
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
          lens: { type: 'string' }, // the lens that raised it, as the lens list names it (`solo` for a solo review)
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
    // The Builder: what only it knows about the PR description (docs/format/pr-body.md); the factory writes the rest.
    prBody: PR_BODY,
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
