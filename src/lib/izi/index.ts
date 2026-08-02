/**
 * IZI → RunSpec compiler (runtime plan Phase B).
 *
 *   const { spec, diagnostics } = await compile(source, { resolver, self });
 *
 * `spec` is null iff diagnostics contain an error. Without a resolver the
 * compiler still emits a spec, validating references syntactically only
 * (client-side preview mode). The compiler never touches a database and the
 * spec never contains auth material.
 *
 * Deno-portable: zero external dependencies.
 */
import { IziParser } from '../iziParser';
import type {
  AgentSpec,
  CompileResult,
  LlmStep,
  McpAttachment,
  RegistryRef,
  RunSpec,
  SkillAttachment,
} from './types';
import { RUNSPEC_VERSION } from './types';
import { DiagnosticBag } from './diagnostics';
import { determineKind } from './kind';
import { resolveConfig } from './config';
import { deriveInputs } from './inputs';
import { buildStepTree } from './extract/blocks';
import { extractToolOccurrences, toToolRequirements } from './extract/tools';
import { extractVariableOccurrences } from './extract/variables';
import { extractCompositionEdges, pasteIncludes, validateComposition } from './compose';
import type { ArtifactResolver } from './resolver';

export * from './types';
export { IziParser } from '../iziParser';
export type { ParsedIzi } from '../iziParser';
export { DiagnosticBag, hasErrors } from './diagnostics';
export { parseRef, checkResolvedKind, refResultVariable, refKey } from './ref';
export { determineKind } from './kind';
export { resolveConfig } from './config';
export { deriveInputs, isReservedVariable } from './inputs';
export { buildStepTree } from './extract/blocks';
export { extractCompositionEdges, pasteIncludes, validateComposition, MAX_COMPOSITION_DEPTH } from './compose';
export { InMemoryResolver } from './resolver';
export type { ArtifactResolver, ResolvedArtifact } from './resolver';

export interface CompileOptions {
  resolver?: ArtifactResolver;
  /** Identity of the document being compiled — enables self-cycle detection. */
  self?: { owner: string; slug: string };
}

export async function compile(source: string, options: CompileOptions = {}): Promise<CompileResult> {
  const bag = new DiagnosticBag();
  const selfKey = options.self ? `${options.self.owner}/${options.self.slug}` : undefined;

  // 1. Compile-time textual paste (§Level 5) — includes vanish here.
  const pasted = await pasteIncludes(source, options.resolver, bag, selfKey);

  // 2. Legacy parse (frozen contract) + masking for the new scanners.
  const parsed = IziParser.parse(pasted);
  const masked = IziParser.maskCodeBlocks(pasted);

  // 3. Composition graph: refs, kind assertions, cycles, depth (§7/§7a).
  const edges = extractCompositionEdges(masked, bag);
  await validateComposition(edges, options.resolver, bag, selfKey);

  // 4. Step tree (@run/@ask/control flow — §Levels 3/8/9, §7, §7b).
  const tree = buildStepTree(masked, parsed, bag);

  // 5. Artifact kind (§3).
  const kind = determineKind(parsed, { hasOrchestration: tree.hasOrchestration });

  // 6. Config: the agent's when there is one, else the first block that has one (§L6).
  const rawConfig =
    parsed.agents.find((a) => a.config)?.config ??
    parsed.prompts.find((p) => p.config)?.config ??
    parsed.skills.find((s) => s.config)?.config;
  const config = resolveConfig(rawConfig, bag);

  // 7. Run-input schema (§L7) — workflows/prompts only; agents converse and
  //    skills equip, so neither takes a run form.
  const inputs =
    kind === 'prompt' || kind === 'workflow'
      ? deriveInputs(
          extractVariableOccurrences(maskAttachmentBlocks(masked)),
          tree.produced,
          bag,
        )
      : [];

  // 8. Tools — whole document (%grants in agent bodies count), unresolved.
  const tools = toToolRequirements(extractToolOccurrences(masked));

  // 9. Attachments from @use edges + inline @skill blocks.
  const useEdges = edges.filter((e) => e.verb === 'use');
  const skills: SkillAttachment[] = [
    ...parsed.skills.map((s) => ({ inline: { title: s.title, body: s.content } })),
    ...useEdges
      .filter((e) => e.ref.kindAssertion === 'skill')
      .map((e) => ({ ref: e.ref })),
    ...useEdges
      .filter((e) => !e.ref.kindAssertion && !e.ref.owner && !e.ref.url)
      .map((e) => ({ title: e.ref.slug })),
  ];
  const mcpServers: McpAttachment[] = useEdges
    .filter((e) => e.ref.kindAssertion === 'mcp')
    .map((e) => (e.ref.url ? { url: e.ref.url } : { ref: e.ref }));

  const title =
    parsed.agents[0]?.title ?? parsed.prompts[0]?.title ?? parsed.skills[0]?.title ?? 'Untitled';

  const agent: AgentSpec | undefined =
    kind === 'agent'
      ? {
          persona: extractPersona(parsed.agents[0]?.content ?? ''),
          model: parsed.agents[0]?.modelRef ?? parsed.agents[0]?.modelDirective ?? config.model,
          procedures: tree.steps.filter((s): s is LlmStep => s.kind === 'llm'),
          delegates: useEdges.filter((e) => e.ref.kindAssertion === 'agent').map((e) => e.ref),
        }
      : undefined;

  const refs: RegistryRef[] = edges.map((e) => e.ref);

  const spec: RunSpec = {
    specVersion: RUNSPEC_VERSION,
    type: kind,
    title,
    inputs,
    steps: kind === 'agent' || kind === 'skill' ? [] : tree.steps,
    ...(agent ? { agent } : {}),
    skills,
    tools,
    mcpServers,
    refs,
    config,
    ...(config.memory
      ? { memoryNamespace: options.self?.slug ?? IziParser.titleToVariable(title) }
      : {}),
  };

  return { spec: bag.hasErrors ? null : spec, diagnostics: bag.items };
}

/**
 * Blank out @skill/@agent block bodies so their $vars don't become run
 * inputs of the surrounding workflow (skills equip; agents converse).
 */
function maskAttachmentBlocks(masked: string): string {
  const lines = masked.split('\n');
  let skipUntil: RegExp | null = null;
  return lines
    .map((raw) => {
      const line = raw.trim();
      if (skipUntil) {
        if (skipUntil.test(line)) skipUntil = null;
        return '';
      }
      if (/^@skill\s*\(/.test(line)) {
        skipUntil = /^@endskill\b/;
        return '';
      }
      if (/^@agent\s*\(/.test(line)) {
        skipUntil = /^@endagent\b/;
        return '';
      }
      return raw;
    })
    .join('\n');
}

/** Agent body minus capability/config plumbing = the system prompt. */
function extractPersona(content: string): string {
  const lines = content.split('\n');
  const out: string[] = [];
  let skipUntil: RegExp | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (skipUntil) {
      if (skipUntil.test(line)) skipUntil = null;
      continue;
    }
    if (/^@config\b/.test(line)) { skipUntil = /^@endconfig\b/; continue; }
    if (/^@skill\s*\(/.test(line)) { skipUntil = /^@endskill\b/; continue; }
    if (/^@use\s*\(/.test(line)) continue;
    out.push(raw);
  }
  return out.join('\n').trim();
}
