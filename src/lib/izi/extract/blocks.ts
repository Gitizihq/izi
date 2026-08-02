/**
 * Document-level step-tree scanner — the compiler's core.
 *
 * Walks the code-fence-masked source line by line, building the nested
 * RunStep tree the legacy parser never produced (its controlFlow[] is flat
 * with empty branches). Handles, per IZI_SPEC.md:
 *
 *   @prompt(...)…@endprompt         → LlmStep(s) (one per @step if present)
 *   @run('ref')                     → SubRunStep (doc level or inside a body,
 *                                     hoisted before that body's LlmStep)
 *   @ask('q' [, as: $x])            → AskStep (same hoisting rule)
 *   @if/@else/@endif                → IfStep with real branches
 *   @foreach($items as $item)       → ForeachStep
 *   @parallel/@endparallel          → ParallelStep (each child = a branch)
 *   @try/@catch/@endtry             → TryStep (flat — nesting is an error)
 *   @while, @metric, @debug, @trace → IZI-W-CUT-DIRECTIVE, ignored
 *   @skill/@agent/@config blocks    → skipped (not steps)
 *
 * Deno-portable: zero dependencies beyond sibling modules.
 */
import type { ParsedIzi, IziPrompt } from '../../iziParser';
import type { AskStep, Condition, RegistryRef, RunStep, SubRunStep } from '../types';
import { DiagnosticBag } from '../diagnostics';
import { parseRef, refResultVariable } from '../ref';
import { parseDirectiveArgs } from './directives';
import { extractToolOccurrences } from './tools';

export interface StepTreeResult {
  steps: RunStep[];
  /** Variables produced by execution (never run inputs). */
  produced: Set<string>;
  /** @run composition edges found during the scan. */
  runRefs: RegistryRef[];
  /** True when @run/@ask/control flow exists — forces the workflow kind. */
  hasOrchestration: boolean;
}

type Frame =
  | { kind: 'root'; steps: RunStep[]; line: number }
  | { kind: 'if'; condition: Condition; then: RunStep[]; else?: RunStep[]; inElse: boolean; line: number }
  | { kind: 'foreach'; collection: string; itemVariable: string; steps: RunStep[]; line: number }
  | { kind: 'parallel'; steps: RunStep[]; line: number }
  | { kind: 'try'; body: RunStep[]; catch?: RunStep[]; inCatch: boolean; line: number };

const CUT_DIRECTIVES = /^@(metric|debug|trace)\b/;

export function buildStepTree(masked: string, parsed: ParsedIzi, bag: DiagnosticBag): StepTreeResult {
  const lines = masked.split('\n');
  const produced = new Set<string>();
  const runRefs: RegistryRef[] = [];
  let hasOrchestration = false;

  const root: Frame = { kind: 'root', steps: [], line: 0 };
  const stack: Frame[] = [root];
  const top = () => stack[stack.length - 1];
  const currentSteps = (): RunStep[] => {
    const f = top();
    switch (f.kind) {
      case 'if':
        return f.inElse ? (f.else as RunStep[]) : f.then;
      case 'try':
        return f.inCatch ? (f.catch as RunStep[]) : f.body;
      case 'foreach':
      case 'parallel':
      case 'root':
        return f.steps;
    }
  };

  let promptIndex = 0;
  let skipUntil: RegExp | null = null;
  let whileDepth = 0;

  const makeRun = (argsRaw: string, line: number): SubRunStep | null => {
    const args = parseDirectiveArgs(argsRaw);
    if (args.length === 0 || !args[0].value) {
      bag.error('IZI-E-BAD-DIRECTIVE', '@run needs a reference argument', { line });
      return null;
    }
    const { ref, diagnostic } = parseRef(args[0].value, 'run', { line });
    if (!ref) {
      if (diagnostic) bag.add(diagnostic);
      return null;
    }
    runRefs.push(ref);
    const resultVariable = refResultVariable(ref);
    produced.add(resultVariable);
    hasOrchestration = true;
    return { id: '', kind: 'run', ref, resultVariable, onError: 'fail' };
  };

  const makeAsk = (argsRaw: string, line: number): AskStep | null => {
    const args = parseDirectiveArgs(argsRaw);
    if (args.length === 0 || !args[0].value) {
      bag.error('IZI-E-BAD-DIRECTIVE', '@ask needs a question argument', { line });
      return null;
    }
    const asArg = args.find((a) => a.name === 'as');
    const variable = asArg ? asArg.value.replace(/^\$/, '') : 'answer';
    produced.add(variable);
    hasOrchestration = true;
    return { id: '', kind: 'ask', question: args[0].value, variable };
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const lineNo = i + 1;

    if (skipUntil) {
      // Keep promptIndex aligned: the legacy parser counts @prompt blocks
      // everywhere, including regions this scanner skips.
      if (/^@prompt\s*\(/.test(line)) promptIndex++;
      if (skipUntil.test(line)) skipUntil = null;
      continue;
    }
    if (whileDepth > 0) {
      if (/^@endwhile\b/.test(line)) whileDepth--;
      else if (/^@while\b/.test(line)) whileDepth++;
      else if (/^@prompt\s*\(/.test(line)) promptIndex++;
      continue;
    }

    if (!line.startsWith('@')) continue;

    // Non-step blocks: skip bodies entirely.
    if (/^@skill\s*\(/.test(line)) { skipUntil = /^@endskill\b/; continue; }
    if (/^@agent\s*\(/.test(line)) { skipUntil = /^@endagent\b/; continue; }
    if (/^@config\b/.test(line)) { skipUntil = /^@endconfig\b/; continue; }

    if (/^@while\b/.test(line)) {
      bag.warning('IZI-W-CUT-DIRECTIVE', '@while was cut from IZI v1.0 — block ignored (make it an @agent instead)', { line: lineNo });
      whileDepth = 1;
      hasOrchestration = true;
      continue;
    }
    if (CUT_DIRECTIVES.test(line)) {
      bag.warning('IZI-W-CUT-DIRECTIVE', `${line.split('(')[0]} was cut from IZI v1.0 — ignored`, { line: lineNo });
      continue;
    }

    // @prompt block: consume through @endprompt, emit hoisted steps + LlmStep(s).
    const promptOpen = /^@prompt\s*\(/.exec(line);
    if (promptOpen) {
      const bodyLines: string[] = [];
      let closed = false;
      let j = i + 1;
      for (; j < lines.length; j++) {
        if (/^@endprompt\b/.test(lines[j].trim())) { closed = true; break; }
        bodyLines.push(lines[j]);
      }
      if (!closed) {
        // The legacy parser ignores an unterminated @prompt entirely; match
        // that with a warning rather than failing the document.
        bag.warning('IZI-W-COMPAT', `@prompt at line ${lineNo} is never closed — block ignored`, { line: lineNo });
        i = j;
        continue;
      }
      const prompt = parsed.prompts[promptIndex++];
      emitPromptSteps(prompt, bodyLines, i + 1, currentSteps(), makeRun, makeAsk, bag, produced);
      i = j;
      continue;
    }

    const runMatch = /^@run\s*\(([^)]*)\)/.exec(line);
    if (runMatch) {
      const step = makeRun(runMatch[1], lineNo);
      if (step) currentSteps().push(step);
      continue;
    }

    const askMatch = /^@ask\s*\(([^)]*)\)/.exec(line);
    if (askMatch) {
      const step = makeAsk(askMatch[1], lineNo);
      if (step) currentSteps().push(step);
      continue;
    }

    const ifMatch = /^@if\s*\((.*)\)\s*$/.exec(line);
    if (ifMatch) {
      hasOrchestration = true;
      stack.push({ kind: 'if', condition: parseCondition(ifMatch[1], bag, lineNo), then: [], inElse: false, line: lineNo });
      continue;
    }
    if (/^@else\b/.test(line)) {
      const f = top();
      if (f.kind !== 'if' || f.inElse) {
        bag.error('IZI-E-BLOCK-NESTING', '@else without a matching @if', { line: lineNo });
      } else {
        f.inElse = true;
        f.else = [];
      }
      continue;
    }
    if (/^@endif\b/.test(line)) {
      const f = stack.pop();
      if (!f || f.kind !== 'if') {
        bag.error('IZI-E-BLOCK-NESTING', '@endif without a matching @if', { line: lineNo });
        if (f) stack.push(f);
      } else {
        currentSteps().push({ id: '', kind: 'if', condition: f.condition, then: f.then, else: f.else });
      }
      continue;
    }

    const foreachMatch = /^@foreach\s*\((.*)\)\s*$/.exec(line);
    if (foreachMatch) {
      hasOrchestration = true;
      const parsed_ = parseForeach(foreachMatch[1], bag, lineNo);
      produced.add(parsed_.itemVariable);
      stack.push({ kind: 'foreach', ...parsed_, steps: [], line: lineNo });
      continue;
    }
    if (/^@endforeach\b/.test(line)) {
      const f = stack.pop();
      if (!f || f.kind !== 'foreach') {
        bag.error('IZI-E-BLOCK-NESTING', '@endforeach without a matching @foreach', { line: lineNo });
        if (f) stack.push(f);
      } else {
        currentSteps().push({ id: '', kind: 'foreach', collection: f.collection, itemVariable: f.itemVariable, body: f.steps });
      }
      continue;
    }

    if (/^@parallel\b/.test(line)) {
      hasOrchestration = true;
      stack.push({ kind: 'parallel', steps: [], line: lineNo });
      continue;
    }
    if (/^@endparallel\b/.test(line)) {
      const f = stack.pop();
      if (!f || f.kind !== 'parallel') {
        bag.error('IZI-E-BLOCK-NESTING', '@endparallel without a matching @parallel', { line: lineNo });
        if (f) stack.push(f);
      } else {
        currentSteps().push({ id: '', kind: 'parallel', branches: f.steps.map((s) => [s]) });
      }
      continue;
    }

    if (/^@try\b/.test(line)) {
      hasOrchestration = true;
      if (stack.some((f) => f.kind === 'try')) {
        bag.error('IZI-E-BLOCK-NESTING', 'Nested @try is not allowed (§Level 8)', { line: lineNo });
        continue;
      }
      stack.push({ kind: 'try', body: [], inCatch: false, line: lineNo });
      continue;
    }
    if (/^@catch\b/.test(line)) {
      const f = top();
      if (f.kind !== 'try' || f.inCatch) {
        bag.error('IZI-E-BLOCK-NESTING', '@catch without a matching @try', { line: lineNo });
      } else {
        f.inCatch = true;
        f.catch = [];
      }
      continue;
    }
    if (/^@endtry\b/.test(line)) {
      const f = stack.pop();
      if (!f || f.kind !== 'try') {
        bag.error('IZI-E-BLOCK-NESTING', '@endtry without a matching @try', { line: lineNo });
        if (f) stack.push(f);
      } else {
        currentSteps().push({ id: '', kind: 'try', body: f.body, catch: f.catch ?? [], errorVariable: 'error' });
      }
      continue;
    }
  }

  // Pre-v1.0 documents routinely leave blocks unclosed at EOF. Auto-close
  // them innermost-first with a compat warning instead of failing the compile.
  while (stack.length > 1) {
    const f = stack.pop() as Frame;
    bag.warning('IZI-W-COMPAT', `@${f.kind} at line ${f.line} is never closed — auto-closed at end of file`, { line: f.line });
    switch (f.kind) {
      case 'if':
        currentSteps().push({ id: '', kind: 'if', condition: f.condition, then: f.then, else: f.else });
        break;
      case 'foreach':
        currentSteps().push({ id: '', kind: 'foreach', collection: f.collection, itemVariable: f.itemVariable, body: f.steps });
        break;
      case 'parallel':
        currentSteps().push({ id: '', kind: 'parallel', branches: f.steps.map((s) => [s]) });
        break;
      case 'try':
        currentSteps().push({ id: '', kind: 'try', body: f.body, catch: f.catch ?? [], errorVariable: 'error' });
        break;
      default:
        break;
    }
  }

  assignIds(root.steps, 's');
  return { steps: root.steps, produced, runRefs, hasOrchestration };
}

/**
 * Emit a prompt block's steps: @run/@ask found in the body are hoisted, in
 * source order, before the LlmStep(s); their lines are stripped from the
 * prompt text. A prompt with @step sub-blocks emits one LlmStep per step
 * (the legacy parser already split them); otherwise one LlmStep for the body.
 */
function emitPromptSteps(
  prompt: IziPrompt | undefined,
  bodyLines: string[],
  bodyStartIndex: number,
  target: RunStep[],
  makeRun: (argsRaw: string, line: number) => SubRunStep | null,
  makeAsk: (argsRaw: string, line: number) => AskStep | null,
  bag: DiagnosticBag,
  produced: Set<string>,
): void {
  const kept: string[] = [];
  for (let k = 0; k < bodyLines.length; k++) {
    const line = bodyLines[k].trim();
    const lineNo = bodyStartIndex + k + 1;
    const runMatch = /^@run\s*\(([^)]*)\)/.exec(line);
    if (runMatch) {
      const step = makeRun(runMatch[1], lineNo);
      if (step) target.push(step);
      continue;
    }
    const askMatch = /^@ask\s*\(([^)]*)\)/.exec(line);
    if (askMatch) {
      const step = makeAsk(askMatch[1], lineNo);
      if (step) target.push(step);
      continue;
    }
    if (CUT_DIRECTIVES.test(line)) {
      bag.warning('IZI-W-CUT-DIRECTIVE', `${line.split('(')[0]} was cut from IZI v1.0 — ignored`, { line: lineNo });
      continue;
    }
    kept.push(bodyLines[k]);
  }

  if (!prompt) return; // parser/scanner disagreement — nothing sane to emit

  if (prompt.steps.length > 0) {
    // The block's own auto-variable exists regardless (§L0-2) — the runner
    // aliases it to the final step's output.
    produced.add(prompt.autoVariable);
    for (const step of prompt.steps) {
      produced.add(step.autoVariable);
      target.push({
        id: '',
        kind: 'llm',
        name: step.title,
        outputVariable: step.autoVariable,
        prompt: step.content.trim(),
        model: step.modelRef ?? step.modelDirective ?? prompt.modelRef ?? prompt.modelDirective,
        tools: uniqueToolNames(step.content),
      });
    }
    return;
  }

  const text = stripDirectiveLines(kept).join('\n').trim();
  if (!text) return; // body was only directives — nothing for the model to do
  produced.add(prompt.autoVariable);
  target.push({
    id: '',
    kind: 'llm',
    name: prompt.title,
    outputVariable: prompt.autoVariable,
    prompt: text,
    model: prompt.modelRef ?? prompt.modelDirective,
    tools: uniqueToolNames(text),
  });
}

/** Drop @step/@endstep markers, @model and @config blocks from prompt text. */
function stripDirectiveLines(lines: string[]): string[] {
  const out: string[] = [];
  let inConfig = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (inConfig) {
      if (/^@endconfig\b/.test(line)) inConfig = false;
      continue;
    }
    if (/^@config\b/.test(line)) { inConfig = true; continue; }
    if (/^@(step\s*\(|endstep\b|model\s*\()/.test(line)) continue;
    out.push(raw);
  }
  return out;
}

function uniqueToolNames(text: string): string[] {
  return [...new Set(extractToolOccurrences(text).map((t) => t.name))];
}

/** Closed §Level 3 grammar: $var[.path] [op literal]. `==`/`!=` accepted as pre-v1.0 aliases. */
export function parseCondition(raw: string, bag: DiagnosticBag, line: number): Condition {
  const trimmed = raw.trim();
  const m = /^\$([a-zA-Z_][\w]*(?:\.[a-zA-Z_][\w]*)*)\s*(===|!==|==|!=|>=|<=|>|<)?\s*(.*)$/.exec(trimmed);
  if (!m) {
    bag.error('IZI-E-BAD-DIRECTIVE', `@if condition must start with a $variable, got '${trimmed}'`, { line });
    return { lhs: trimmed, raw: trimmed };
  }
  const [, lhs, opRaw, rhsRaw] = m;
  let op = opRaw;
  if (op === '==' || op === '!=') {
    bag.warning('IZI-W-COMPAT', `'${op}' is pre-v1.0 — use '${op}=' (accepted as ${op}=)`, { line });
    op = `${op}=`;
  }
  if (!op) {
    if (rhsRaw.trim()) {
      bag.error('IZI-E-BAD-DIRECTIVE', `Unexpected text after $${lhs} in @if condition: '${rhsRaw.trim()}'`, { line });
    }
    return { lhs, raw: trimmed };
  }
  return { lhs, op: op as Condition['op'], rhs: parseLiteral(rhsRaw.trim()), raw: trimmed };
}

function parseLiteral(s: string): string | number | boolean {
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1);
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  const n = Number(s);
  if (s !== '' && Number.isFinite(n)) return n;
  return s; // includes $other_var comparisons — runner interprets
}

/** `$items as $item` or bare `$items` (item variable defaults to 'item'). */
function parseForeach(raw: string, bag: DiagnosticBag, line: number): { collection: string; itemVariable: string } {
  const asMatch = /^\s*\$([\w.]+)\s+as\s+\$([a-zA-Z_]\w*)\s*$/.exec(raw);
  if (asMatch) return { collection: asMatch[1], itemVariable: asMatch[2] };
  const bare = /^\s*\$([\w.]+)\s*$/.exec(raw);
  if (bare) return { collection: bare[1], itemVariable: 'item' };
  bag.error('IZI-E-BAD-DIRECTIVE', `@foreach expects $collection [as $item], got '${raw.trim()}'`, { line });
  return { collection: raw.trim(), itemVariable: 'item' };
}

/** Stable ids: root s1, s2…; nested s2.1; else-branch s2.e1; parallel s3.b1.1; catch s4.c1. */
function assignIds(steps: RunStep[], prefix: string): void {
  steps.forEach((step, idx) => {
    const id = `${prefix}${idx + 1}`;
    step.id = id;
    switch (step.kind) {
      case 'if':
        assignIds(step.then, `${id}.`);
        if (step.else) assignIds(step.else, `${id}.e`);
        break;
      case 'foreach':
        assignIds(step.body, `${id}.`);
        break;
      case 'parallel':
        step.branches.forEach((branch, b) => assignIds(branch, `${id}.b${b + 1}.`));
        break;
      case 'try':
        assignIds(step.body, `${id}.`);
        assignIds(step.catch, `${id}.c`);
        break;
      default:
        break;
    }
  });
}
