import type { RunStep, RunSpec, Condition } from '../lib/izi';
import { banner, str, indent, splitModelRef, identifier, Emitter, EmitContext } from './shared';

/**
 * Plain JavaScript emitter — a dependency-light Node script implementing the
 * artifact's semantics with the official Anthropic SDK. Tools and @run refs
 * are generated as explicit stubs the customer wires to their own systems.
 */
export const plainJsEmitter: Emitter = {
  id: 'js',
  lang: 'js',
  extension: '.js',
  describe: 'Plain Node.js (@anthropic-ai/sdk, no framework)',
  emit,
};

function emit(ctx: EmitContext): string {
  const { spec } = ctx;
  const parts: string[] = [banner(ctx, '//'), '', RUNTIME_HELPERS(spec)];

  if (spec.type === 'agent' && spec.agent) {
    parts.push(agentCode(spec));
  } else {
    parts.push(workflowCode(spec));
  }
  return parts.join('\n');
}

function RUNTIME_HELPERS(spec: RunSpec): string {
  const defaultModel = splitModelRef(spec.config.model)?.model ?? 'claude-sonnet-4-5';
  const toolNames = spec.tools.map((t) => t.name);
  const toolStubs = toolNames
    .map(
      (n) =>
        `  ${str(n)}: async (input, vars) => {\n` +
        `    // TODO: wire %${n} to your ${n} integration\n` +
        `    throw new Error('Tool %${n} is not implemented yet');\n  },`,
    )
    .join('\n');

  return `'use strict';
// npm install @anthropic-ai/sdk
const Anthropic = require('@anthropic-ai/sdk');
const readline = require('readline/promises');

const anthropic = new Anthropic(); // uses ANTHROPIC_API_KEY
const DEFAULT_MODEL = ${str(defaultModel)};

/** %tool implementations — deny-by-default, wire each one explicitly (IZI_SPEC §6). */
const tools = {
${toolStubs || '  // (no tools referenced)'}
};

/** $var / $var.path interpolation into prompt templates. */
function interp(template, vars) {
  return template.replace(/\\$([a-zA-Z_][a-zA-Z0-9_]*(?:\\.[a-zA-Z0-9_]+)*)/g, (m, p) => {
    const v = get(vars, p);
    return v === undefined || v === null ? m : typeof v === 'string' ? v : JSON.stringify(v);
  });
}

function get(vars, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), vars);
}

/** Closed comparison grammar (IZI_SPEC §Level 3). */
function cmp(lhs, op, rhs) {
  switch (op) {
    case '===': return lhs === rhs;
    case '!==': return lhs !== rhs;
    case '>': return lhs > rhs;
    case '<': return lhs < rhs;
    case '>=': return lhs >= rhs;
    case '<=': return lhs <= rhs;
    default: return Boolean(lhs);
  }
}

async function llm(prompt, model, system) {
  const res = await anthropic.messages.create({
    model: model || DEFAULT_MODEL,
    max_tokens: 4096,
    ...(system ? { system } : {}),
    messages: [{ role: 'user', content: prompt }],
  });
  return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
}

/** @ask — human-in-the-loop pause (IZI_SPEC §7b). Replace with your own UI hook. */
async function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(question + ' ');
  rl.close();
  return answer;
}

/** @run('owner/slug') — sub-run of another IZI artifact (IZI_SPEC §7). */
async function runArtifact(ref, vars) {
  // TODO: execute the referenced artifact (e.g. a sibling compiled file or a registry call)
  throw new Error('Sub-run ' + ref + ' is not wired yet');
}
`;
}

function agentCode(spec: RunSpec): string {
  const agent = spec.agent!;
  const model = splitModelRef(agent.model)?.model ?? null;
  const grants = spec.tools.map((t) => `%${t.name}`).join(', ') || '(none)';
  return `
const SYSTEM_PROMPT = ${str(agent.persona)};
const AGENT_MODEL = ${model ? str(model) : 'DEFAULT_MODEL'};
// Capability allowlist (deny-by-default): ${grants}

/** Interactive session with ${str(spec.title)}. */
async function main() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const messages = [];
  console.log('Agent ready — ${identifier(spec.title)} (ctrl+c to exit)');
  for (;;) {
    const user = await rl.question('> ');
    messages.push({ role: 'user', content: user });
    const res = await anthropic.messages.create({
      model: AGENT_MODEL,
      max_tokens: 4096,
      system: SYSTEM_PROMPT,
      messages,
      // TODO: expose \`tools\` above as Anthropic tool definitions for real capability use
    });
    const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    messages.push({ role: 'assistant', content: text });
    console.log(text);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
`;
}

function workflowCode(spec: RunSpec): string {
  const inputList = spec.inputs.map((i) => `  //   $${i.name}: ${i.type}${i.required ? '' : ' (optional)'}`).join('\n');
  return `
/**
 * Run inputs (IZI_SPEC §Level 7):
${inputList || '  //   (none)'}
 */
async function run(inputs = {}) {
  const vars = { ...inputs };
${indent(stepsCode(spec.steps), 2)}
  return vars;
}

module.exports = { run };

if (require.main === module) {
  const inputs = JSON.parse(process.argv[2] || '{}');
  run(inputs)
    .then((vars) => console.log(JSON.stringify(vars, null, 2)))
    .catch((err) => { console.error(err); process.exit(1); });
}
`;
}

export function stepsCode(steps: RunStep[]): string {
  return steps.map(stepCode).join('\n');
}

function condCode(c: Condition): string {
  if (!c.op) return `cmp(get(vars, ${str(c.lhs)}))`;
  return `cmp(get(vars, ${str(c.lhs)}), ${str(c.op)}, ${JSON.stringify(c.rhs)})`;
}

function stepCode(step: RunStep): string {
  switch (step.kind) {
    case 'llm': {
      const model = splitModelRef(step.model);
      const toolNote = step.tools.length
        ? `// uses tools: ${step.tools.map((t) => '%' + t).join(', ')}\n`
        : '';
      return (
        toolNote +
        `vars[${str(step.outputVariable)}] = await llm(interp(${str(step.prompt)}, vars)${
          model ? `, ${str(model.model)}` : ''
        }); // @prompt('${step.name}')`
      );
    }
    case 'ask':
      return `vars[${str(step.variable)}] = await ask(interp(${str(step.question)}, vars)); // @ask`;
    case 'run':
      return `vars[${str(step.resultVariable)}] = await runArtifact(${str(step.ref.raw)}, vars); // @run`;
    case 'if': {
      const elseCode = step.else ? ` else {\n${indent(stepsCode(step.else), 2)}\n}` : '';
      return `if (${condCode(step.condition)}) { // @if(${step.condition.raw})\n${indent(
        stepsCode(step.then),
        2,
      )}\n}${elseCode}`;
    }
    case 'foreach':
      return (
        `for (const item of get(vars, ${str(step.collection)}) || []) { // @foreach($${step.collection} as $${step.itemVariable})\n` +
        `  vars[${str(step.itemVariable)}] = item;\n${indent(stepsCode(step.body), 2)}\n}`
      );
    case 'parallel': {
      const branches = step.branches
        .map((b) => `(async () => {\n${indent(stepsCode(b), 2)}\n})()`)
        .join(',\n');
      return `await Promise.all([ // @parallel — barrier at @endparallel\n${indent(branches, 2)}\n]);`;
    }
    case 'try':
      return (
        `try { // @try\n${indent(stepsCode(step.body), 2)}\n} catch (err) { // @catch\n` +
        `  vars['error'] = String(err && err.message ? err.message : err);\n${indent(
          stepsCode(step.catch),
          2,
        )}\n}`
      );
  }
}
