/**
 * §7a unified registry reference grammar (IZI_SPEC.md):
 *
 *   ref := [kind ':'] owner '/' slug ['@' version]
 *   kind ∈ prompt | skill | agent | mcp | api
 *
 * Plus the direct-URL form @use('mcp:https://…').
 * Bare `owner/slug` is legal everywhere; the kind prefix is an assertion.
 * Doc-local refs by title ('Summarize Article') have no owner.
 *
 * Deno-portable: zero dependencies.
 */
import type {
  ArtifactKind,
  CompositionVerb,
  Diagnostic,
  RefKind,
  RegistryRef,
} from './types';
import { error } from './diagnostics';

const REF_KINDS: readonly RefKind[] = ['prompt', 'skill', 'agent', 'mcp', 'api'];

/**
 * §7a verb×kind matrix, in terms of RESOLVED artifact kinds.
 * 'workflow' never appears as a kind: prefix (it's a §3 determination of a
 * prompt-family artifact), but a resolved artifact can be one: legal to @run
 * and to @include (textual), never to @use.
 */
const VERB_ALLOWED_KINDS: Record<CompositionVerb, readonly ArtifactKind[]> = {
  include: ['prompt', 'workflow', 'skill'],
  use: ['skill', 'agent', 'mcp', 'api'],
  run: ['prompt', 'workflow', 'skill', 'agent'],
};

/** Kind prefixes acceptable per verb (checkable without a resolver). */
const VERB_ALLOWED_PREFIXES: Record<CompositionVerb, readonly RefKind[]> = {
  include: ['prompt', 'skill'],
  use: ['skill', 'agent', 'mcp', 'api'],
  run: ['prompt', 'skill', 'agent'],
};

export interface ParseRefResult {
  ref: RegistryRef | null;
  diagnostic?: Diagnostic;
}

/**
 * Parse one reference string. `verb` enables the compile-time half of the
 * §7a matrix (prefix vs verb); resolved-kind checks happen in compose.ts.
 */
export function parseRef(
  raw: string,
  verb?: CompositionVerb,
  where: { line?: number; blockTitle?: string } = {},
): ParseRefResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ref: null, diagnostic: error('IZI-E-BAD-REF', 'Empty reference', where) };
  }

  let rest = trimmed;
  let kindAssertion: RefKind | undefined;

  const prefixMatch = /^([a-z]+):(.*)$/s.exec(rest);
  if (prefixMatch && REF_KINDS.includes(prefixMatch[1] as RefKind)) {
    kindAssertion = prefixMatch[1] as RefKind;
    rest = prefixMatch[2];
    if (!rest) {
      return {
        ref: null,
        diagnostic: error('IZI-E-BAD-REF', `Reference '${trimmed}' has a kind prefix but no target`, where),
      };
    }
  }

  // Direct-URL form: only legal for mcp.
  if (/^https?:\/\//.test(rest)) {
    if (kindAssertion !== 'mcp') {
      return {
        ref: null,
        diagnostic: error(
          'IZI-E-BAD-REF',
          `URL references are only legal with the mcp: prefix, got '${trimmed}'`,
          where,
        ),
      };
    }
    return { ref: { raw: trimmed, kindAssertion, slug: rest, url: rest } };
  }

  if (verb && kindAssertion && !VERB_ALLOWED_PREFIXES[verb].includes(kindAssertion)) {
    return {
      ref: null,
      diagnostic: error(
        'IZI-E-VERB-KIND',
        `@${verb} does not accept ${kindAssertion}: references — ${verbHint(verb, kindAssertion)}`,
        where,
      ),
    };
  }

  // Version pin: '@N' suffix.
  let version: number | undefined;
  const versionMatch = /^(.*)@(\d+)$/s.exec(rest);
  if (versionMatch) {
    rest = versionMatch[1];
    version = Number(versionMatch[2]);
  }

  if (!rest || rest.endsWith('/') || rest.startsWith('/')) {
    return {
      ref: null,
      diagnostic: error('IZI-E-BAD-REF', `Malformed reference '${trimmed}'`, where),
    };
  }

  const slash = rest.indexOf('/');
  if (slash === -1) {
    // Doc-local reference by title (e.g. @use('Summarize Article')).
    return { ref: { raw: trimmed, kindAssertion, slug: rest, version } };
  }

  return {
    ref: {
      raw: trimmed,
      kindAssertion,
      owner: rest.slice(0, slash),
      slug: rest.slice(slash + 1),
      version,
    },
  };
}

/** Resolution-time half of the §7a matrix. Returns a diagnostic or null if legal. */
export function checkResolvedKind(
  verb: CompositionVerb,
  ref: RegistryRef,
  resolvedKind: ArtifactKind,
  where: { line?: number; blockTitle?: string } = {},
): Diagnostic | null {
  if (ref.kindAssertion && !kindMatchesAssertion(ref.kindAssertion, resolvedKind)) {
    return error(
      'IZI-E-KIND-MISMATCH',
      `'${ref.raw}' asserts ${ref.kindAssertion} but resolved to a ${resolvedKind}`,
      where,
    );
  }
  if (!VERB_ALLOWED_KINDS[verb].includes(resolvedKind)) {
    return error(
      'IZI-E-VERB-KIND',
      `@${verb} cannot take a ${resolvedKind} — ${verbHint(verb, resolvedKind)}`,
      where,
    );
  }
  return null;
}

/** 'prompt:' asserts the prompt family, which includes the workflow determination. */
function kindMatchesAssertion(assertion: RefKind, resolved: ArtifactKind): boolean {
  if (assertion === 'prompt') return resolved === 'prompt' || resolved === 'workflow';
  return assertion === resolved;
}

function verbHint(verb: CompositionVerb, kind: ArtifactKind | RefKind): string {
  if (verb === 'use' && (kind === 'prompt' || kind === 'workflow')) {
    return 'a prompt is invoked, not equipped — use @run';
  }
  if (verb === 'run' && (kind === 'mcp' || kind === 'api')) {
    return "capabilities can't be executed — use @use";
  }
  if (verb === 'include' && (kind === 'agent' || kind === 'mcp' || kind === 'api')) {
    return 'only textual artifacts can be pasted';
  }
  return 'see IZI spec §7a';
}

/** '@run(cpaka/fetch-metrics)' → 'fetch_metrics_result' (§7). */
export function refResultVariable(ref: RegistryRef): string {
  const base = ref.slug.split('/').pop() ?? ref.slug;
  const snake = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${snake}_result`;
}

/** Canonical registry key for cycle detection: 'owner/slug' or doc-local 'slug'. */
export function refKey(ref: RegistryRef): string {
  if (ref.url) return ref.url;
  return ref.owner ? `${ref.owner}/${ref.slug}` : ref.slug;
}
