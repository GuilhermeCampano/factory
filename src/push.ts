// Sends the phone pushes src/notify.ts writes, once each: the keys sent are kept in state.json.
import { record } from './activity.js';
import { cfg } from './config.js';
import { request, target, type Push } from './notify.js';
import { save, state } from './state.js';
import { errText } from './types.js';

export async function push(p: Push): Promise<void> {
  const to = target(cfg.notify, process.env);
  if (!to) return;
  const sent = (state.pushed ??= []);
  if (sent.includes(p.key)) return;
  const { headers, body } = request(p, cfg.notify?.boardUrl, to.token);
  try {
    const r = await fetch(to.url, { method: 'POST', headers, body, signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`ntfy answered ${String(r.status)}`);
    state.pushed = [...sent, p.key].slice(-200);
    save();
  } catch (e) {
    record('factory', `The phone push did not go out: ${errText(e)}`, { kind: 'error' });
  }
}
