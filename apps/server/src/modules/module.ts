/** Shared shape of a module's public descriptor. */
export interface ModuleDescriptor {
  readonly name: string;
  /** Dependency layer (AD-02): 1 to 5. Layer 0 is the infrastructure in src/infra. */
  readonly layer: 1 | 2 | 3 | 4 | 5;
}
