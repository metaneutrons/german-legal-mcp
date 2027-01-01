export type Location = { source: string; id: string };
export type Located = Location & { alternatives?: Location[] };

export function addLocation(hit: Located, { source, id }: Location) {
  if (hit.source === source && hit.id === id) return;
  const alternatives = hit.alternatives ??= [];
  if (!alternatives.some(other => other.source === source && other.id === id)) {
    alternatives.push({ source, id });
  }
}

export function alternatives(hit: Located) {
  return hit.alternatives?.map(other => other.source + ':' + other.id).join(', ');
}

export function isPortalTimeout(error: unknown): boolean {
  return error instanceof Error && 'code' in error
    && (error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED' || error.code === 'TIMEOUT_ERROR')
    && !('response' in error && error.response);
}

export function unavailable({ source, error }: { source: string; error: unknown }) {
  // Avoid exposing request URLs or upstream error bodies.
  if (isPortalTimeout(error) || (error instanceof Error && /timeout|timed out/i.test(error.message))) return source + ' (timeout)';
  return error instanceof Error && /rate limit|\b429\b/i.test(error.message)
    ? source + ' (rate limited)' : source;
}

/**
 * Fill `limit` slots by taking from each source in turn, so a single prolific
 * source cannot consume the whole page.
 *
 * Ranking still decides the order *within* a source, and the interleave walks
 * sources in descending order of their best-ranked hit, so the top result overall
 * is preserved. Only the tail changes: instead of 25 federal decisions, a
 * consolidated search returns the strongest few from each portal that matched.
 */
export function allocateFairly<T extends { source: string }>(
  ranked: readonly T[],
  limit: number,
): T[] {
  const bySource = new Map<string, T[]>();
  for (const result of ranked) {
    const bucket = bySource.get(result.source);
    if (bucket) bucket.push(result);
    else bySource.set(result.source, [result]);
  }

  // Map iteration follows insertion order, which here is descending rank of each
  // source's best hit — so round one emits the overall winner first.
  const queues = [...bySource.values()];
  const allocated: T[] = [];
  for (let round = 0; allocated.length < limit; round++) {
    let progressed = false;
    for (const queue of queues) {
      const next = queue[round];
      if (next === undefined) continue;
      allocated.push(next);
      progressed = true;
      if (allocated.length === limit) return allocated;
    }
    if (!progressed) break;
  }
  return allocated;
}
