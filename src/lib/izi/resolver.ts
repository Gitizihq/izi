/**
 * Registry resolution boundary. The compiler is pure — no DB, no fetch.
 * Resolution is injected via ArtifactResolver; a Supabase-backed
 * implementation arrives with Phase C's start-run. Tests use InMemoryResolver.
 *
 * Deno-portable: zero dependencies.
 */
import type { ArtifactKind, RegistryRef } from './types';

export interface ResolvedArtifact {
  kind: ArtifactKind;
  owner: string;
  slug: string;
  version: number;
  /** The artifact's IZI source — needed for @include paste and edge walking. */
  source: string;
}

export interface ArtifactResolver {
  /**
   * Resolve a ref honoring its version pin (undefined = latest).
   * Implementations own the §L5 resolution order (current document →
   * user's artifacts → public registry). Return null when not found.
   */
  resolve(ref: RegistryRef): Promise<ResolvedArtifact | null>;
}

export class InMemoryResolver implements ArtifactResolver {
  private byKey = new Map<string, ResolvedArtifact[]>();

  constructor(artifacts: ResolvedArtifact[] = []) {
    for (const artifact of artifacts) this.add(artifact);
  }

  add(artifact: ResolvedArtifact): void {
    const key = `${artifact.owner}/${artifact.slug}`;
    const versions = this.byKey.get(key) ?? [];
    versions.push(artifact);
    versions.sort((a, b) => a.version - b.version);
    this.byKey.set(key, versions);
  }

  resolve(ref: RegistryRef): Promise<ResolvedArtifact | null> {
    if (ref.url) return Promise.resolve(null);
    const key = ref.owner ? `${ref.owner}/${ref.slug}` : ref.slug;
    const versions = this.byKey.get(key);
    if (!versions || versions.length === 0) return Promise.resolve(null);
    if (ref.version === undefined) {
      return Promise.resolve(versions[versions.length - 1]);
    }
    return Promise.resolve(versions.find((v) => v.version === ref.version) ?? null);
  }
}
