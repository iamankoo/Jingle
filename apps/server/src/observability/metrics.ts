/**
 * Prometheus-format metrics (techstack.md §11.2).
 * Client: @prometheus-io/client (the maintained successor of prom-client). One registry per process,
 * exposed on the internal port of the role, never through EdgeFlow or publicly.
 */
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';

export interface Metrics {
  readonly registry: Registry;
  readonly httpRequests: Counter<'route' | 'method' | 'status'>;
  readonly httpDuration: Histogram<'route' | 'method'>;
  readonly outboxDispatched: Counter;
  readonly outboxFailures: Counter<'error'>;
  readonly outboxDead: Counter;
  readonly outboxPending: Gauge;
  readonly outboxOldestPendingSeconds: Gauge;
  /** Dead events right now (the counter above only counts transitions seen by one process). */
  readonly outboxDeadCurrent: Gauge;
  /** Pending events that cannot be claimed because an earlier event of their aggregate is dead. */
  readonly outboxBlockedEvents: Gauge;
  /** Aggregates with at least one dead event (no count of people or identifiers). */
  readonly outboxBlockedAggregates: Gauge;
  /** Detections of an ephemeral-store reset, by runtime role (opens the notification quiet window, with detection lag). */
  readonly storeResets: Counter<'role'>;
  readonly arilHeadroom: Gauge;
  readonly arilRemaining: Gauge<'range'>;
  readonly arilAllocations: Counter<'kind'>;
  readonly authOperations: Counter<'operation' | 'outcome'>;
  readonly wsConnections: Gauge;
  /** Phase 5 (task 5.8). Labels are fixed sets, never user data. */
  readonly wsOpened: Counter<'outcome'>;
  readonly wsRejected: Counter<'reason'>;
  readonly wsEvents: Counter<'event' | 'outcome'>;
  readonly wsDeliveryLatency: Histogram;
  readonly presenceLeases: Gauge;
  readonly notificationsDelivered: Counter;
  readonly notificationsSkipped: Counter<'reason'>;
  readonly busDeliveries: Counter<'kind'>;
  /** Phase 9.6: 1 while the dependency answered its last readiness probe, 0 otherwise. Updated when readiness is probed. */
  readonly dependencyUp: Gauge<'dependency'>;
  readonly dependencyRecoveries: Counter<'dependency'>;
  /** How long a dependency was seen unavailable before it answered again (as seen by readiness probes). */
  readonly dependencyOutageSeconds: Histogram<'dependency'>;
  /** Phase 6 (task 6.12). Fixed label sets only: no user, call or queue content. */
  readonly matchQueueSeekers: Gauge;
  readonly matchJoined: Counter<'kind'>;
  readonly matchReservations: Counter<'outcome'>;
  readonly matchWait: Histogram<'stage'>;
  readonly matchRelaxed: Counter;
  readonly callsEnded: Counter<'reason'>;
  readonly signals: Counter<'kind' | 'outcome'>;
  readonly callPaths: Counter<'path'>;
  readonly callConnectSeconds: Histogram;
  readonly callRttSeconds: Histogram;
  readonly callLossRatio: Histogram;
  readonly enhancementTiers: Counter<'tier'>;
  readonly chatMessages: Counter<'outcome'>;
  readonly requestOutcomes: Counter<'outcome'>;
  /** Lifecycle and retention jobs (Phase 9.2): counts and times only, never a row or an identifier. */
  readonly lifecycleRuns: Counter<'job' | 'result'>;
  readonly lifecycleDuration: Histogram<'job'>;
  readonly lifecycleItems: Counter<'job' | 'kind'>;
  readonly lifecycleLastSuccess: Gauge<'job'>;
  readonly lifecycleBacklog: Gauge<'job'>;
}

export function createMetrics(role: string): Metrics {
  const registry = new Registry();
  registry.setDefaultLabels({ role });
  collectDefaultMetrics({ register: registry });
  return {
    registry,
    httpRequests: new Counter({
      name: 'jingle_http_requests_total',
      help: 'HTTP requests handled',
      labelNames: ['route', 'method', 'status'],
      registers: [registry],
    }),
    httpDuration: new Histogram({
      name: 'jingle_http_request_duration_seconds',
      help: 'HTTP request duration',
      labelNames: ['route', 'method'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
      registers: [registry],
    }),
    outboxDispatched: new Counter({
      name: 'jingle_outbox_dispatched_total',
      help: 'Outbox events dispatched',
      registers: [registry],
    }),
    outboxFailures: new Counter({
      name: 'jingle_outbox_handler_failures_total',
      help: 'Outbox handler failures',
      labelNames: ['error'],
      registers: [registry],
    }),
    outboxDead: new Counter({
      name: 'jingle_outbox_dead_total',
      help: 'Outbox events moved to dead',
      registers: [registry],
    }),
    outboxPending: new Gauge({ name: 'jingle_outbox_pending', help: 'Pending outbox events', registers: [registry] }),
    outboxDeadCurrent: new Gauge({
      name: 'jingle_outbox_dead',
      help: 'Outbox events in the dead state right now',
      registers: [registry],
    }),
    outboxBlockedEvents: new Gauge({
      name: 'jingle_outbox_blocked_events',
      help: 'Pending outbox events held back by a dead earlier event of the same aggregate',
      registers: [registry],
    }),
    outboxBlockedAggregates: new Gauge({
      name: 'jingle_outbox_blocked_aggregates',
      help: 'Aggregates blocked by a dead outbox event',
      registers: [registry],
    }),
    storeResets: new Counter({
      name: 'jingle_store_resets_detected_total',
      help: 'Ephemeral-store resets detected (the notification quiet window opens at detection, up to 5 s late in the Gateway and 10 s in the Workers)',
      labelNames: ['role'],
      registers: [registry],
    }),
    outboxOldestPendingSeconds: new Gauge({
      name: 'jingle_outbox_oldest_pending_seconds',
      help: 'Age of the oldest pending outbox event',
      registers: [registry],
    }),
    arilHeadroom: new Gauge({
      name: 'jingle_aril_ceiling_headroom',
      help: 'committed_ceiling minus the last allocated ARIL counter value',
      registers: [registry],
    }),
    arilRemaining: new Gauge({
      name: 'jingle_aril_remaining_capacity',
      help: 'ARIL counter values left before the end of a defined range (OD-01: only the numeric range exists)',
      labelNames: ['range'],
      registers: [registry],
    }),
    arilAllocations: new Counter({
      name: 'jingle_aril_allocations_total',
      help: 'ARIL IDs allocated',
      labelNames: ['kind'],
      registers: [registry],
    }),
    authOperations: new Counter({
      name: 'jingle_auth_operations_total',
      help: 'Identity operations by outcome (never labelled with a user, address or e-mail)',
      labelNames: ['operation', 'outcome'],
      registers: [registry],
    }),
    wsConnections: new Gauge({
      name: 'jingle_ws_connections',
      help: 'Open WebSocket connections',
      registers: [registry],
    }),
    wsOpened: new Counter({
      name: 'jingle_ws_opened_total',
      help: 'WebSocket connections accepted (new, or resumed within the disconnect grace period)',
      labelNames: ['outcome'],
      registers: [registry],
    }),
    wsRejected: new Counter({
      name: 'jingle_ws_rejected_total',
      help: 'WebSocket upgrades refused',
      labelNames: ['reason'],
      registers: [registry],
    }),
    wsEvents: new Counter({
      name: 'jingle_ws_events_total',
      help: 'Client events handled by the gateway',
      labelNames: ['event', 'outcome'],
      registers: [registry],
    }),
    wsDeliveryLatency: new Histogram({
      name: 'jingle_ws_delivery_latency_seconds',
      help: 'Time from publishing a delivery on the bus to writing it on a socket',
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.2, 0.25, 0.5, 1, 2.5],
      registers: [registry],
    }),
    presenceLeases: new Gauge({
      name: 'jingle_presence_live_identities',
      help: 'Distinct identities with a live presence lease (the online counter)',
      registers: [registry],
    }),
    matchQueueSeekers: new Gauge({
      name: 'jingle_match_queue_seekers',
      help: 'Searches seen in the last matching pass',
      registers: [registry],
    }),
    matchJoined: new Counter({
      name: 'jingle_match_joined_total',
      help: 'Queue admissions',
      labelNames: ['kind'],
      registers: [registry],
    }),
    matchReservations: new Counter({
      name: 'jingle_match_reservations_total',
      help: 'Reservation attempts by outcome',
      labelNames: ['outcome'],
      registers: [registry],
    }),
    matchWait: new Histogram({
      name: 'jingle_match_wait_seconds',
      help: 'Time from admission to reservation',
      labelNames: ['stage'],
      buckets: [1, 2, 5, 10, 20, 45, 90, 180, 300],
      registers: [registry],
    }),
    matchRelaxed: new Counter({
      name: 'jingle_match_relaxed_total',
      help: 'Searches moved to the relaxed stage',
      registers: [registry],
    }),
    callPaths: new Counter({
      name: 'jingle_call_paths_total',
      help: 'Calls that connected, by media path (direct or relay): the relay share',
      labelNames: ['path'],
      registers: [registry],
    }),
    callConnectSeconds: new Histogram({
      name: 'jingle_call_connect_seconds',
      help: 'Time from match to media connected, reported by clients (anonymous)',
      buckets: [0.5, 1, 2, 3, 5, 8, 13, 21, 30],
      registers: [registry],
    }),
    callRttSeconds: new Histogram({
      name: 'jingle_call_rtt_seconds',
      help: 'Round-trip time of a call, reported by clients (anonymous)',
      buckets: [0.02, 0.05, 0.1, 0.2, 0.4, 0.8, 1.6],
      registers: [registry],
    }),
    callLossRatio: new Histogram({
      name: 'jingle_call_loss_ratio',
      help: 'Packet loss ratio of a call, reported by clients (anonymous)',
      buckets: [0.001, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5],
      registers: [registry],
    }),
    enhancementTiers: new Counter({
      name: 'jingle_enhancement_tier_total',
      help: 'Calls by the enhancement tier in use when quality was reported (anonymous distribution)',
      labelNames: ['tier'],
      registers: [registry],
    }),
    signals: new Counter({
      name: 'jingle_signals_total',
      help: 'Signaling events by kind and outcome (relayed or rejected); never any payload',
      labelNames: ['kind', 'outcome'],
      registers: [registry],
    }),
    chatMessages: new Counter({
      name: 'jingle_chat_messages_total',
      help: 'Chat messages by outcome; never any content',
      labelNames: ['outcome'],
      registers: [registry],
    }),
    callsEnded: new Counter({
      name: 'jingle_calls_ended_total',
      help: 'Calls and reservations ended, by neutral reason',
      labelNames: ['reason'],
      registers: [registry],
    }),
    requestOutcomes: new Counter({
      name: 'jingle_connection_request_outcomes_total',
      help: 'Connection request outcomes',
      labelNames: ['outcome'],
      registers: [registry],
    }),
    lifecycleRuns: new Counter({
      name: 'jingle_lifecycle_job_runs_total',
      help: 'Runs of retention, purge and reconciliation jobs, by job and result (ok or error)',
      labelNames: ['job', 'result'],
      registers: [registry],
    }),
    lifecycleDuration: new Histogram({
      name: 'jingle_lifecycle_job_duration_seconds',
      help: 'Duration of a retention, purge or reconciliation run',
      labelNames: ['job'],
      buckets: [0.01, 0.05, 0.25, 1, 5, 15, 60, 300],
      registers: [registry],
    }),
    lifecycleItems: new Counter({
      name: 'jingle_lifecycle_job_items_total',
      help: 'Records deleted or repaired by a job, by job and kind; counts only',
      labelNames: ['job', 'kind'],
      registers: [registry],
    }),
    lifecycleLastSuccess: new Gauge({
      name: 'jingle_lifecycle_job_last_success_timestamp_seconds',
      help: 'Unix time of the last successful run of a job (alert when it stops advancing)',
      labelNames: ['job'],
      registers: [registry],
    }),
    lifecycleBacklog: new Gauge({
      name: 'jingle_lifecycle_job_backlog',
      help: 'Candidates a job could not reach in its last run (bounded batches)',
      labelNames: ['job'],
      registers: [registry],
    }),
    notificationsDelivered: new Counter({
      name: 'jingle_notifications_delivered_total',
      help: 'Saved-user online notifications published to a watcher',
      registers: [registry],
    }),
    notificationsSkipped: new Counter({
      name: 'jingle_notifications_skipped_total',
      help: 'Notifications not sent, by reason (duplicates suppressed, not eligible, ...)',
      labelNames: ['reason'],
      registers: [registry],
    }),
    busDeliveries: new Counter({
      name: 'jingle_bus_deliveries_total',
      help: 'Deliveries received from the event bus by a gateway',
      labelNames: ['kind'],
      registers: [registry],
    }),
    dependencyUp: new Gauge({
      name: 'jingle_dependency_up',
      help: 'Whether the dependency answered the last readiness probe',
      labelNames: ['dependency'],
      registers: [registry],
    }),
    dependencyRecoveries: new Counter({
      name: 'jingle_dependency_recoveries_total',
      help: 'Times a dependency answered again after a failed readiness probe',
      labelNames: ['dependency'],
      registers: [registry],
    }),
    dependencyOutageSeconds: new Histogram({
      name: 'jingle_dependency_outage_seconds',
      help: 'Time between the first failed and the first successful readiness probe of a dependency',
      labelNames: ['dependency'],
      buckets: [1, 2, 5, 10, 30, 60, 120, 300, 900, 3600],
      registers: [registry],
    }),
  };
}
