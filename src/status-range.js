/**
 * Parses an "expected status" specification into a matcher.
 *
 * Accepted forms (alone or mixed in an array):
 *   200            a single status code
 *   "301"          a single status code as a string
 *   "200-399"      an inclusive range
 *   "2xx"          a whole class of codes
 */

function parsePart(part) {
  if (typeof part === 'number') {
    if (!Number.isInteger(part) || part < 100 || part > 599) {
      throw new Error(`invalid status code ${part} (must be 100-599)`);
    }
    return { min: part, max: part, label: String(part) };
  }

  if (typeof part !== 'string') {
    throw new Error(`invalid status spec ${JSON.stringify(part)}`);
  }

  const text = part.trim().toLowerCase();

  let m = /^([1-5])xx$/.exec(text);
  if (m) {
    const base = Number(m[1]) * 100;
    return { min: base, max: base + 99, label: text };
  }

  m = /^(\d{3})\s*-\s*(\d{3})$/.exec(text);
  if (m) {
    const min = Number(m[1]);
    const max = Number(m[2]);
    if (min < 100 || max > 599 || min > max) {
      throw new Error(`invalid status range "${part}"`);
    }
    return { min, max, label: `${min}-${max}` };
  }

  if (/^\d{3}$/.test(text)) return parsePart(Number(text));

  throw new Error(`invalid status spec "${part}" (use 200, "200-399" or "2xx")`);
}

/**
 * @param {number|string|Array<number|string>} spec
 * @returns {{ label: string, ranges: Array<{min:number,max:number}>, matches: (code:number) => boolean }}
 */
export function parseExpectedStatus(spec) {
  const parts = Array.isArray(spec) ? spec : [spec];
  if (parts.length === 0) throw new Error('expected status list is empty');

  const ranges = parts.map(parsePart);
  return {
    label: ranges.map((r) => r.label).join(', '),
    ranges: ranges.map(({ min, max }) => ({ min, max })),
    matches(code) {
      return ranges.some((r) => code >= r.min && code <= r.max);
    },
  };
}
