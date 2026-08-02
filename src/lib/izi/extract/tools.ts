/**
 * %tool[::provider] extraction (IZI_SPEC.md §6) over masked text.
 *
 * The legacy parser's regex drops the ::provider suffix; this one keeps it.
 * Deno-portable: zero dependencies.
 */
import type { ToolRequirement } from '../types';
import { BUILTIN_TOOLS } from '../types';

export interface ToolOccurrence {
  name: string;
  provider?: string;
  /** 1-based line number. */
  line: number;
}

const TOOL_RE = /%([a-zA-Z_][a-zA-Z0-9_]*)(?:::([a-zA-Z_][a-zA-Z0-9_-]*))?/g;

export function extractToolOccurrences(masked: string): ToolOccurrence[] {
  const out: ToolOccurrence[] = [];
  const lines = masked.split('\n');
  for (let i = 0; i < lines.length; i++) {
    TOOL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = TOOL_RE.exec(lines[i])) !== null) {
      out.push({ name: m[1], provider: m[2] || undefined, line: i + 1 });
    }
  }
  return out;
}

/**
 * Dedupe occurrences into ToolRequirements. A name seen both with and without
 * a provider collapses into one requirement carrying the provider (an explicit
 * provider is a narrowing, not a different tool).
 */
export function toToolRequirements(occurrences: ToolOccurrence[]): ToolRequirement[] {
  const byName = new Map<string, ToolRequirement>();
  for (const occ of occurrences) {
    const existing = byName.get(occ.name);
    if (existing) {
      if (!existing.provider && occ.provider) existing.provider = occ.provider;
      continue;
    }
    byName.set(occ.name, {
      name: occ.name,
      provider: occ.provider,
      builtin: (BUILTIN_TOOLS as readonly string[]).includes(occ.name),
      resolution: null,
    });
  }
  return [...byName.values()];
}
