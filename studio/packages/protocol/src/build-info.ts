/** Immutable identity of compiled inputs; a package version alone cannot identify a development build. */
export interface BuildIdentity {
  commit: string | null;
  dirty: boolean;
  sourceHash: string;
  builtAt: string;
  artifactHash?: string;
}
export interface RunningBuild {
  startedAt: string;
  host: BuildIdentity | null;
  disk: BuildIdentity | null;
  /** Absent on older Hosts that returned disk metadata without checking the compiled files. */
  diskVerified?: boolean;
  reason?: string;
}
