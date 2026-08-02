/**
 * Artifact-kind determination (IZI_SPEC.md §3): the file's top-level blocks
 * decide what it is — no front-matter.
 *
 * Deno-portable: zero dependencies.
 */
import type { ParsedIzi } from '../iziParser';

export type RunnableKind = 'prompt' | 'workflow' | 'agent' | 'skill';

export interface KindSignals {
  /** @run/@ask/control-flow present anywhere — forces workflow over prompt. */
  hasOrchestration: boolean;
}

export function determineKind(parsed: ParsedIzi, signals: KindSignals): RunnableKind {
  // An @agent block wins: loose @prompts become its callable procedures (§3).
  if (parsed.agents.length > 0) return 'agent';

  if (parsed.prompts.length >= 2) return 'workflow';
  if (parsed.prompts.length === 1) {
    // §3 sends "one @prompt" down the no-container fast-path (single
    // completion). Anything the fast-path can't do — control flow, sub-runs,
    // pauses — makes the file a workflow even with a single block.
    return signals.hasOrchestration || parsed.controlFlow.length > 0 ? 'workflow' : 'prompt';
  }

  // No prompts, no agent: a top-level @skill block makes it a skill artifact.
  if (parsed.skills.length > 0) return 'skill';

  // Bare markdown: treat as a prompt (the whole document is the prompt body,
  // matching today's behavior for plain documents).
  return 'prompt';
}
