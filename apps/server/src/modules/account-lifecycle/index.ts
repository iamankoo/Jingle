/**
 * Account Lifecycle: layer 2 module (AD-02; Phase 4, task 4.6). Orchestrates the deletion state
 * machine ACTIVE -> DELETION_PENDING -> PURGED with the 30-day recovery period (AD-21):
 * RequestAccountDeletion, RestoreAccount and the purge job. The state itself lives on the identity
 * row (Identity & Access owns it and exposes the conditional transitions); this module decides
 * WHICH effects other modules contribute to each transition, as hooks that run in the SAME
 * transaction, so a transition and its side effects commit or roll back together.
 *
 * Later phases register their own effects (X-1): queue removal, presence withdrawal, call
 * termination, request cancellation. They add to `AccountLifecycleHooks`; nothing here changes.
 * Other modules may import this file and nothing else inside this directory.
 */
import type { Queryable } from '../../infra/durable/durable-store.js';
import type { ModuleDescriptor } from '../module.js';

export const accountLifecycleModule: ModuleDescriptor = {
  name: 'account-lifecycle',
  layer: 2,
};

/** One module's contribution to the transitions. Every function runs inside the transition's transaction. */
export interface LifecycleParticipant {
  readonly name: string;
  readonly onDeletionRequested?: (tx: Queryable, userId: number) => Promise<void>;
  readonly onRestored?: (tx: Queryable, userId: number) => Promise<void>;
  readonly onPurged?: (tx: Queryable, userId: number) => Promise<void>;
}

export interface MergedHooks {
  readonly onDeletionRequested: (tx: Queryable, userId: number) => Promise<void>;
  readonly onRestored: (tx: Queryable, userId: number) => Promise<void>;
  readonly onPurged: (tx: Queryable, userId: number) => Promise<void>;
}

/** Combines the participants in registration order. A failing participant fails the whole transition (it rolls back). */
export function mergeParticipants(participants: readonly LifecycleParticipant[]): MergedHooks {
  const run =
    (pick: (p: LifecycleParticipant) => ((tx: Queryable, userId: number) => Promise<void>) | undefined) =>
    async (tx: Queryable, userId: number): Promise<void> => {
      for (const p of participants) {
        const fn = pick(p);
        if (fn) await fn(tx, userId);
      }
    };
  return {
    onDeletionRequested: run((p) => p.onDeletionRequested),
    onRestored: run((p) => p.onRestored),
    onPurged: run((p) => p.onPurged),
  };
}

/** Days after which a pending account is purged. Owner-approved (requirement 3.12, AD-21): never configurable. */
export { RECOVERY_PERIOD_DAYS } from '../identity-access/index.js';
