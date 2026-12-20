/**
 * Presence lives only in the shared store, so a restarted (empty) store makes every user look disconnected until the
 * gateways have rebuilt it. Cleanup that acts on ABSENT presence (ending calls, removing searches) must wait that out.
 */
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';

/** Longer than the 15-second client heartbeat, which restores whatever the gateways' own rebuild missed. */
export const PRESENCE_REBUILD_MS = 30_000;

/** Returns a check that is true only once absent presence can be believed again. */
export function createRebuildGuard(
  ephemeral: Pick<EphemeralStore, 'storeEpoch'>,
  now: () => number = Date.now,
): () => Promise<boolean> {
  let known: string | undefined;
  let holdUntil = 0;
  return async () => {
    const current = await ephemeral.storeEpoch();
    // Also on the first check: this process may have started just after a reset it did not see.
    if (known === undefined || current.reset || current.epoch !== known) holdUntil = now() + PRESENCE_REBUILD_MS;
    known = current.epoch;
    return now() >= holdUntil;
  };
}
