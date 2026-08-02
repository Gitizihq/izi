/**
 * @config validation against the CLOSED key set (IZI_SPEC.md §Level 6):
 * model, timeout, retry, schedule, memory, budget, permissions.
 * Unknown keys are a validation WARNING and ignored — never an error
 * (backward compat: legacy free-form configs must keep compiling).
 *
 * Deno-portable: zero dependencies.
 */
import type { ResolvedConfig } from './types';
import { DiagnosticBag } from './diagnostics';

const KNOWN_KEYS = ['model', 'timeout', 'retry', 'schedule', 'memory', 'budget', 'permissions'] as const;

export function resolveConfig(
  raw: Record<string, unknown> | undefined,
  bag: DiagnosticBag,
  where: { blockTitle?: string } = {},
): ResolvedConfig {
  const config: ResolvedConfig = { memory: false, permissions: 'ask' };
  if (!raw) return config;

  for (const [key, value] of Object.entries(raw)) {
    switch (key) {
      case 'model':
        config.model = stripQuotes(String(value));
        break;
      case 'timeout': {
        const n = toNumber(value);
        if (n === null) bag.warning('IZI-W-UNKNOWN-CONFIG', `timeout: expected a number, got '${value}'`, where);
        else config.timeoutSeconds = n;
        break;
      }
      case 'retry': {
        const n = toNumber(value);
        if (n === null) bag.warning('IZI-W-UNKNOWN-CONFIG', `retry: expected a number, got '${value}'`, where);
        else config.retry = n;
        break;
      }
      case 'schedule':
        config.schedule = stripQuotes(String(value));
        break;
      case 'memory':
        config.memory = value === 'on' || value === true || value === 'true';
        break;
      case 'budget': {
        const budget = parseBudget(value);
        if (budget === null) {
          bag.warning('IZI-W-UNKNOWN-CONFIG', `budget: expected { steps: N, minutes: N }, got '${value}'`, where);
        } else {
          config.budget = budget;
        }
        break;
      }
      case 'permissions':
        if (value === 'ask' || value === 'auto') config.permissions = value;
        else bag.warning('IZI-W-UNKNOWN-CONFIG', `permissions: expected ask|auto, got '${value}'`, where);
        break;
      default:
        bag.warning(
          'IZI-W-UNKNOWN-CONFIG',
          `Unknown @config key '${key}' — ignored (closed set: ${KNOWN_KEYS.join(', ')})`,
          where,
        );
    }
  }

  // §8: enabling schedule: with permissions: ask can't run unattended.
  if (config.schedule && config.permissions === 'ask') {
    bag.warning(
      'IZI-W-SCHEDULE-ASK',
      "schedule: with permissions: ask — scheduled runs pause on every side-effect; set permissions: auto to run unattended",
      where,
    );
  }

  return config;
}

function toNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isFinite(n) ? n : null;
}

function stripQuotes(s: string): string {
  const t = s.trim();
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
    return t.slice(1, -1);
  }
  return t;
}

/** Accepts `{ steps: 50, minutes: 30 }` (loose, non-JSON) or an object. */
function parseBudget(value: unknown): { steps?: number; minutes?: number } | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const v = value as Record<string, unknown>;
    const out: { steps?: number; minutes?: number } = {};
    if (v.steps !== undefined) {
      const n = toNumber(v.steps);
      if (n === null) return null;
      out.steps = n;
    }
    if (v.minutes !== undefined) {
      const n = toNumber(v.minutes);
      if (n === null) return null;
      out.minutes = n;
    }
    return out;
  }
  if (typeof value === 'string') {
    const steps = /steps\s*:\s*(\d+)/.exec(value);
    const minutes = /minutes\s*:\s*(\d+)/.exec(value);
    if (!steps && !minutes) return null;
    const out: { steps?: number; minutes?: number } = {};
    if (steps) out.steps = Number(steps[1]);
    if (minutes) out.minutes = Number(minutes[1]);
    return out;
  }
  return null;
}
