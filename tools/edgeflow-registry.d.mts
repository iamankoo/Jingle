export declare const API_SERVICE: 'api';

export declare class RegistryError extends Error {
  readonly status: number;
}

export interface RegistryInstance {
  readonly instance_id: string;
  readonly host: string;
  readonly port: number;
  readonly status: 'active' | 'draining' | 'disabled';
  readonly health_status: 'unknown' | 'healthy' | 'unhealthy';
  readonly connection_count: number;
}

export interface RegistryClient {
  list(): Promise<RegistryInstance[]>;
  register(instance: { id: string; host: string; port: number | string; version?: string }): Promise<RegistryInstance>;
  drain(id: string): Promise<RegistryInstance>;
  activate(id: string): Promise<RegistryInstance>;
  deregister(id: string): Promise<boolean>;
  prune(): Promise<string[]>;
}

export declare function createRegistryClient(options: {
  baseUrl: string;
  token: string | undefined;
  fetchImpl?: typeof fetch;
  service?: string;
}): RegistryClient;
