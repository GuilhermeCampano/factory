// The examples in docs/format, as files: one sample product (Shopkeep) whose PAY epic links its forge brief, PRD,
// EXPERIENCE and architecture. The demo and the epic page tests use them, so the board shows what the format pages say.
import fs from 'node:fs';
import path from 'node:path';

const dir = path.join(import.meta.dirname, '../../docs/format');

/** The example block of docs/format/<kind>.md. */
export function formatExample(kind) {
  const md = fs.readFileSync(path.join(dir, `${kind}.md`), 'utf8');
  const m = /^## Example\s*\n+(`{3,})(markdown|json)\n([\s\S]*?)\n\1$/m.exec(md);
  if (!m) throw new Error(`${kind}.md: no example block`);
  return m[3] + '\n';
}

/** Writes the PAY epic and the living docs it links to under `root`, at the paths the format pages name. */
export function writeEpicExamples(root, epicFile = 'docs/epics/pay.md') {
  const files = {
    [epicFile]: formatExample('epic'),
    'docs/epics/payments/forge.md': formatExample('forge'),
    'docs/product/PRD.md': formatExample('prd'),
    'docs/product/EXPERIENCE.md': formatExample('experience'),
    'docs/product/architecture.md': formatExample('architecture'),
  };
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
}

if (process.argv[1] === import.meta.filename) writeEpicExamples(process.argv[2] || '.');
