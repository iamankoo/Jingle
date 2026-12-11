import { z } from 'zod';

export const RUNTIME_ROLES = ['http-api', 'realtime-gateway', 'workers'] as const;
export type RuntimeRole = (typeof RUNTIME_ROLES)[number];

export const DependencyStatusSchema = z.object({
  name: z.string(),
  ok: z.boolean(),
  /** Error class only, never a message that could carry personal data. */
  error: z.string().optional(),
});

export const ReadinessReportSchema = z.object({
  role: z.enum(RUNTIME_ROLES),
  status: z.enum(['ready', 'not_ready', 'draining']),
  checks: z.array(DependencyStatusSchema),
});

export type DependencyStatus = z.infer<typeof DependencyStatusSchema>;
export type ReadinessReport = z.infer<typeof ReadinessReportSchema>;

/**
 * The uniform readiness path answered by every role (AD-26: EdgeFlow health
 * checks use it with `type: http`). Liveness is `/livez`.
 */
export const READINESS_PATH = '/readyz';
export const LIVENESS_PATH = '/livez';
