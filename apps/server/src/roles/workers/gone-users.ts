/**
 * What happens to users whose presence leases expired: their searches and calls end at once (task 6.11), and any
 * reservation hint left behind (for example by a process that died) is repaired instead of waiting for its TTL.
 */
import type { ComposedServices } from '../compose.js';

export async function releaseGoneUsers(
  services: Pick<ComposedServices, 'matchmaking' | 'orchestrator'>,
  removed: readonly string[],
): Promise<void> {
  // Only registered identities (numeric ids) search and call.
  const gone = removed.filter((id) => /^[1-9][0-9]{0,17}$/.test(id)).map(Number);
  if (gone.length === 0) return;
  await services.matchmaking.removeSearchesOf(gone);
  await services.orchestrator.endCallsOfGoneUsers(gone);
  await services.orchestrator.reconcileHints(gone);
}
