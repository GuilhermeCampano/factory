// The pure half of the deferred-work log's places (src/deferred.ts): no config or GitHub, so the tests import it.

/**
 * A finding's place as the format wants it, `path:line`. A reviewer's place can be looser ("e2e/books.spec.ts P1",
 * a bare path, a range): the first `path:line` in it is taken, and anything else stays in the Problem text, so the
 * item never fails the validator the factory itself runs.
 */
export function placeOf(raw?: string): { where: string; note: string } {
  const text = raw?.trim() ?? '';
  if (!text) return { where: '', note: '' };
  if (/^[^\s:]+:\d+$/.test(text)) return { where: text, note: '' };
  const hit = /([^\s:`'"(),]+):(\d+)/.exec(text);
  const where = hit ? `${hit[1]}:${hit[2]}` : '';
  return { where, note: where === text ? '' : `\n\nWhere: ${text}` };
}
