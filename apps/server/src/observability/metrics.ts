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
  readonly arilHeadroom: Gauge;
  readonly wsConnections: Gauge;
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
    wsConnections: new Gauge({
      name: 'jingle_ws_connections',
      help: 'Open WebSocket connections',
      registers: [registry],
    }),
  };
}
