import { Emitter } from './shared';
import { plainJsEmitter } from './plainJs';
import { plainPyEmitter } from './plainPy';
import { mastraEmitter } from './mastra';

export * from './shared';

/**
 * Target registry. Adding a language/framework = adding one Emitter here
 * (the CLI flags and help text pick it up automatically).
 */
export const EMITTERS: Emitter[] = [plainJsEmitter, plainPyEmitter, mastraEmitter];

export interface TargetFlags {
  target?: string;
  js?: boolean;
  ts?: boolean;
  py?: boolean;
  mastra?: boolean;
}

/** Resolve --target / shorthand boolean flags to an emitter (default: plain js). */
export function chooseEmitter(flags: TargetFlags): Emitter {
  const wanted =
    flags.target ??
    (flags.mastra ? 'mastra' : flags.py ? 'py' : flags.js || flags.ts ? 'js' : 'js');
  const emitter = EMITTERS.find((e) => e.id === wanted || e.framework === wanted);
  if (!emitter) {
    const known = EMITTERS.map((e) => e.id).join(', ');
    throw new Error(`Unknown target '${wanted}'. Available targets: ${known}`);
  }
  return emitter;
}
