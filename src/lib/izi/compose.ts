/**
 * Composition (IZI_SPEC.md §7/§7a): edge extraction, @include pasting,
 * cycle detection, and depth limits over the @include/@use/@run graph.
 *
 * Max composition depth 3; cycles are a compile ERROR — the graph UI gets
 * cycle detection for free from these diagnostics.
 *
 * Deno-portable: zero dependencies beyond sibling modules.
 */
import { IziParser } from '../iziParser';
import type { CompositionVerb, RegistryRef } from './types';
import { DiagnosticBag } from './diagnostics';
import { checkResolvedKind, parseRef, refKey } from './ref';
import { findDirectives, parseDirectiveArgs } from './extract/directives';
import type { ArtifactResolver, ResolvedArtifact } from './resolver';

export const MAX_COMPOSITION_DEPTH = 3;

export interface CompositionEdge {
  verb: CompositionVerb;
  ref: RegistryRef;
  line: number;
}

/** Every @include/@use/@run reference in (masked) source, §7a-parsed. */
export function extractCompositionEdges(masked: string, bag: DiagnosticBag): CompositionEdge[] {
  const edges: CompositionEdge[] = [];
  for (const occ of findDirectives(masked, ['include', 'use', 'run'])) {
    const args = parseDirectiveArgs(occ.argsRaw);
    if (args.length === 0 || !args[0].value) {
      bag.error('IZI-E-BAD-DIRECTIVE', `@${occ.name} needs a reference argument`, { line: occ.line });
      continue;
    }
    const verb = occ.name as CompositionVerb;
    const { ref, diagnostic } = parseRef(args[0].value, verb, { line: occ.line });
    if (!ref) {
      if (diagnostic) bag.add(diagnostic);
      continue;
    }
    edges.push({ verb, ref, line: occ.line });
  }
  return edges;
}

/**
 * Paste @include contents textually (compile time, §Level 5), recursively,
 * with its own cycle/depth guard. Without a resolver, @include lines are
 * dropped with a warning (client-side preview mode).
 */
export async function pasteIncludes(
  source: string,
  resolver: ArtifactResolver | undefined,
  bag: DiagnosticBag,
  selfKey?: string,
): Promise<string> {
  return pasteRec(source, resolver, bag, new Set(selfKey ? [selfKey] : []), 0);
}

async function pasteRec(
  source: string,
  resolver: ArtifactResolver | undefined,
  bag: DiagnosticBag,
  stack: Set<string>,
  depth: number,
): Promise<string> {
  const masked = IziParser.maskCodeBlocks(source);
  const sourceLines = source.split('\n');
  const maskedLines = masked.split('\n');
  const out: string[] = [];

  for (let i = 0; i < sourceLines.length; i++) {
    const m = /^\s*@include\s*\(([^)]*)\)\s*$/.exec(maskedLines[i]);
    if (!m) {
      out.push(sourceLines[i]);
      continue;
    }
    const line = i + 1;
    const args = parseDirectiveArgs(m[1]);
    const { ref, diagnostic } = args[0]?.value ? parseRef(args[0].value, 'include', { line }) : { ref: null, diagnostic: undefined };
    if (!ref) {
      if (diagnostic) bag.add(diagnostic);
      else bag.error('IZI-E-BAD-DIRECTIVE', '@include needs a reference argument', { line });
      continue;
    }
    if (!resolver) {
      bag.warning('IZI-W-UNRESOLVED-REF', `@include('${ref.raw}') left unresolved (no resolver)`, { line });
      continue;
    }
    const key = refKey(ref);
    if (stack.has(key)) {
      bag.error('IZI-E-CYCLE', `@include cycle through '${key}'`, { line });
      continue;
    }
    if (depth + 1 > MAX_COMPOSITION_DEPTH) {
      bag.error('IZI-E-DEPTH', `@include('${ref.raw}') exceeds max composition depth ${MAX_COMPOSITION_DEPTH}`, { line });
      continue;
    }
    const resolved = await resolver.resolve(ref);
    if (!resolved) {
      bag.error('IZI-E-NOT-FOUND', `@include('${ref.raw}') not found`, { line });
      continue;
    }
    const kindIssue = checkResolvedKind('include', ref, resolved.kind, { line });
    if (kindIssue) {
      bag.add(kindIssue);
      continue;
    }
    stack.add(key);
    out.push(await pasteRec(resolved.source, resolver, bag, stack, depth + 1));
    stack.delete(key);
  }
  return out.join('\n');
}

/**
 * Validate the @use/@run graph: existence, kind assertions, verb×kind matrix,
 * cycles, and depth. (@include edges are validated during pasting.)
 * No resolver → each edge gets a single IZI-W-UNRESOLVED-REF warning instead.
 */
export async function validateComposition(
  edges: CompositionEdge[],
  resolver: ArtifactResolver | undefined,
  bag: DiagnosticBag,
  selfKey?: string,
): Promise<void> {
  const cache = new Map<string, ResolvedArtifact | null>();
  const stack = new Set<string>(selfKey ? [selfKey] : []);
  await walk(edges, 0);

  async function walk(current: CompositionEdge[], depth: number): Promise<void> {
    for (const edge of current) {
      if (edge.verb === 'include') continue;
      if (edge.ref.url) continue; // direct MCP URLs have nothing to resolve

      if (!resolver) {
        bag.warning(
          'IZI-W-UNRESOLVED-REF',
          `@${edge.verb}('${edge.ref.raw}') validated syntactically only (no resolver)`,
          { line: edge.line },
        );
        continue;
      }

      const key = refKey(edge.ref);
      if (stack.has(key)) {
        bag.error('IZI-E-CYCLE', `Composition cycle through '${key}'`, { line: edge.line });
        continue;
      }
      if (depth + 1 > MAX_COMPOSITION_DEPTH) {
        bag.error('IZI-E-DEPTH', `'${edge.ref.raw}' exceeds max composition depth ${MAX_COMPOSITION_DEPTH}`, { line: edge.line });
        continue;
      }

      const cacheKey = `${key}@${edge.ref.version ?? 'latest'}`;
      let resolved = cache.get(cacheKey);
      if (resolved === undefined) {
        resolved = await resolver.resolve(edge.ref);
        cache.set(cacheKey, resolved);
      }
      if (!resolved) {
        // Doc-local title refs ('Summarize Article') resolve inside the
        // document itself; the registry not knowing them is not an error.
        if (!edge.ref.owner) continue;
        bag.error('IZI-E-NOT-FOUND', `@${edge.verb}('${edge.ref.raw}') not found`, { line: edge.line });
        continue;
      }

      const kindIssue = checkResolvedKind(edge.verb, edge.ref, resolved.kind, { line: edge.line });
      if (kindIssue) {
        bag.add(kindIssue);
        continue;
      }

      const childEdges = extractCompositionEdges(
        IziParser.maskCodeBlocks(resolved.source),
        new DiagnosticBag(), // child parse errors are the child's problem
      );
      stack.add(key);
      await walk(childEdges, depth + 1);
      stack.delete(key);
    }
  }
}
