/**
 * Names of a population's individual agents, stored on the population node as
 * `data.agentNames`: entry i names agent i + 1 (its `Index()` in formulas).
 * Read through these helpers because the typed node data comes from the
 * backend bundle, which may predate the field.
 */
export function agentNamesOf(data: unknown): string[] {
  const names = (data as { agentNames?: unknown } | null | undefined)
    ?.agentNames;
  return Array.isArray(names)
    ? names.map((name) => (typeof name === 'string' ? name : ''))
    : [];
}

/**
 * The names list with `name` set for agent `number`, trailing unnamed agents
 * dropped so the stored list only grows as far as names go.
 */
export function withAgentName(
  names: string[],
  number: number,
  name: string,
): string[] {
  const next = [...names];
  while (next.length < number) next.push('');
  next[number - 1] = name.trim();
  return trimTrailingEmpty(next);
}

/**
 * The names list with `lines` (e.g. pasted from a spreadsheet column) filling
 * consecutive agents from agent `number` on, up to `limit` agents.
 */
export function withPastedAgentNames(
  names: string[],
  number: number,
  lines: string[],
  limit: number,
): string[] {
  let next = [...names];
  lines.forEach((line, offset) => {
    if (number + offset <= limit) {
      next = withAgentName(next, number + offset, line);
    }
  });
  return trimTrailingEmpty(next);
}

function trimTrailingEmpty(names: string[]) {
  const next = [...names];
  while (next.length && !next[next.length - 1]) next.pop();
  return next;
}
