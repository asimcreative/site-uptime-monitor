/**
 * Merges header objects; a later one replaces an earlier one with the same
 * name in any letter case. Without this, fetch() would join "user-agent" and
 * "User-Agent" into one "a, b" value.
 */
export function mergeHeaders(...sources) {
  const merged = new Map();
  for (const source of sources) {
    for (const [name, value] of Object.entries(source ?? {})) merged.set(name.toLowerCase(), [name, value]);
  }
  return Object.fromEntries(merged.values());
}
