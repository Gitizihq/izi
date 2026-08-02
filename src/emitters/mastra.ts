import type { RunSpec, RunStep, Condition, LlmStep } from '../lib/izi';
import { banner, str, indent, splitModelRef, identifier, Emitter, EmitContext } from './shared';

/**
 * Mastra emitter — TypeScript artifacts on @mastra/core.
 *
 * agent  -> new Agent({...}) with tool stubs
 * prompt/workflow -> createWorkflow with one createStep per top-level IZI step;
 *   nested control flow (@if/@foreach/@try bodies) is emitted inline inside its
 *   step's execute() so every top-level step stays observable in Mastra.
 * @ask   -> suspend()/resume (Mastra human-in-the-loop)
 */
export const mastraEmitter: Emitter = {
  id: 'mastra',
  lang: 'ts',
  framework: 'mastra',
  extension: '.mastra.ts',
  describe: 'TypeScript for the Mastra framework (@mastra/core)',
  emit,
};

function emit(ctx: EmitContext): string {
  const { spec } = ctx;
  const parts = [banner(ctx, '//'), '', header(spec)];
  if (spec.type === 'agent' && spec.agent) parts.push(agentCode(spec));
  else parts.push(workflowCode(spec));
  return parts.join('\n');
}

function modelExpr(ref?: string): string {
  const m = splitModelRef(ref);
  if (!m) return `anthropic('claude-sonnet-4-5')`;
  if (m.provider === 'openai') return `openai(${str(m.model)})`;
  return `anthropic(${str(m.model)})`;
}

function usesOpenAi(spec: RunSpec): boolean {
  const models: (string | undefined)[] = [spec.config.model, spec.agent?.model];
  const walk = (steps: RunStep[]) => {
    for (const s of steps) {
      if (s.kind === 'llm') models.push(s.model);
      if (s.kind === 'if') { walk(s.then); if (s.else) walk(s.else); }
      if (s.kind === 'foreach') walk(s.body);
      if (s.kind === 'parallel') s.branches.forEach(walk);
      if (s.kind === 'try') { walk(s.body); walk(s.catch); }
    }
  };
  walk(spec.steps);
  if (spec.agent) models.push(...spec.agent.procedures.map((p) => p.model));
  return models.some((m) => splitModelRef(m)?.provider === 'openai');
}

function header(spec: RunSpec): string {
  const needsWorkflow = spec.type !== 'agent';
  const openai = usesOpenAi(spec) ? `\nimport { openai } from '@ai-sdk/openai';` : '';
  const toolStubs = spec.tools
    .map(
      (t) => `
export const ${identifier(t.name)}Tool = createTool({
  id: ${str(t.name)},
  description: ${str(`IZI %${t.name}${t.provider ? `::${t.provider}` : ''} tool`)},
  inputSchema: z.object({ input: z.string() }),
  execute: async ({ context }) => {
    // TODO: wire %${t.name} to your ${t.provider ?? t.name} integration
    throw new Error('Tool %${t.name} is not implemented yet');
  },
});`,
    )
    .join('\n');

  return `import { Agent } from '@mastra/core/agent';${
    needsWorkflow ? `\nimport { createWorkflow, createStep } from '@mastra/core/workflows';` : ''
  }
import { createTool } from '@mastra/core/tools';
import { anthropic } from '@ai-sdk/anthropic';${openai}
import { z } from 'zod';

/** $var / $var.path interpolation into prompt templates. */
function interp(template: string, vars: Record<string, unknown>): string {
  return template.replace(/\\$([a-zA-Z_][a-zA-Z0-9_]*(?:\\.[a-zA-Z0-9_]+)*)/g, (m, p) => {
    const v = p.split('.').reduce((o: any, k: string) => (o == null ? undefined : o[k]), vars);
    return v === undefined || v === null ? m : typeof v === 'string' ? v : JSON.stringify(v);
  });
}
${toolStubs}
`;
}

function agentCode(spec: RunSpec): string {
  const agent = spec.agent!;
  const tools = spec.tools.map((t) => `${identifier(t.name)}Tool`).join(', ');
  const skills = spec.skills
    .map((s) => s.inline?.title ?? s.title ?? s.ref?.raw)
    .filter(Boolean)
    .map((s) => ` * - ${s}`)
    .join('\n');
  const procedures = agent.procedures
    .map(
      (p: LlmStep) => `
/** Callable procedure from @prompt('${p.name}') (IZI_SPEC §3). */
export async function ${identifier(p.outputVariable)}(vars: Record<string, unknown>) {
  const res = await ${identifier(spec.title)}Agent.generate(interp(${str(p.prompt)}, vars));
  return res.text;
}`,
    )
    .join('\n');

  return `
/**
 * ${spec.title} — IZI agent.${skills ? `\n * Attached skills (wire via @use refs):\n${skills}` : ''}
 */
export const ${identifier(spec.title)}Agent = new Agent({
  name: ${str(spec.title)},
  instructions: ${str(agent.persona)},
  model: ${modelExpr(agent.model)},
  tools: { ${tools} },${spec.config.memory ? `\n  // memory: on (IZI_SPEC §L6) — add a Mastra Memory instance here` : ''}
});
${procedures}`;
}

function workflowCode(spec: RunSpec): string {
  const wfId = identifier(spec.title);
  const inputFields = spec.inputs
    .map((i) => {
      let t = i.type === 'number' ? 'z.number()' : i.type === 'boolean' ? 'z.boolean()' : i.type === 'array' ? 'z.array(z.any())' : i.type === 'object' ? 'z.record(z.any())' : 'z.string()';
      for (const r of i.rules) {
        if (r.rule === 'email') t += '.email()';
        if (r.rule === 'url') t += '.url()';
        if (r.rule === 'uuid') t += '.uuid()';
        if (r.rule === 'min') t += `.min(${r.arg})`;
        if (r.rule === 'max') t += `.max(${r.arg})`;
      }
      if (!i.required) t += '.optional()';
      return `    ${i.name}: ${t},`;
    })
    .join('\n');

  const llmAgent = `
/** Shared LLM used by the workflow's steps. */
const llmAgent = new Agent({
  name: ${str(`${spec.title} llm`)},
  instructions: 'Execute the given instruction and reply with the result only.',
  model: ${modelExpr(spec.config.model)},
});

async function llm(prompt: string, model?: string): Promise<string> {
  // Per-block models (IZI_SPEC §L0-2) can be routed here.
  const res = await llmAgent.generate(prompt);
  return res.text;
}
`;

  const stepDefs: string[] = [];
  const chain: string[] = [];
  spec.steps.forEach((step, i) => {
    const id = `step${i + 1}`;
    stepDefs.push(topLevelStep(id, step));
    chain.push(`.then(${id})`);
  });

  return `${llmAgent}
type Vars = Record<string, any>;
${stepDefs.join('\n')}
export const ${wfId}Workflow = createWorkflow({
  id: ${str(wfId)},
  inputSchema: z.object({
${inputFields || '    // (no run inputs)'}
  }),
  outputSchema: z.record(z.any()),
})
${chain.join('\n')}
  .commit();
`;
}

/** One IZI top-level step -> one observable Mastra step; nested flow stays inline. */
function topLevelStep(id: string, step: RunStep): string {
  const label = stepLabel(step);
  const needsSuspend = containsAsk(step);
  const suspendSig = needsSuspend ? ', suspend, resumeData' : '';
  return `
const ${id} = createStep({
  id: ${str(label)},
  inputSchema: z.record(z.any()),
  outputSchema: z.record(z.any()),${needsSuspend ? `\n  suspendSchema: z.object({ question: z.string() }),\n  resumeSchema: z.object({ answer: z.string() }),` : ''}
  execute: async ({ inputData${suspendSig} }) => {
    const vars: Vars = { ...inputData };
${indent(inlineStep(step), 4)}
    return vars;
  },
});`;
}

function stepLabel(step: RunStep): string {
  switch (step.kind) {
    case 'llm': return step.name;
    case 'ask': return 'ask';
    case 'run': return `run ${step.ref.raw}`;
    case 'if': return `if ${step.condition.raw}`;
    case 'foreach': return `foreach ${step.collection}`;
    case 'parallel': return 'parallel';
    case 'try': return 'try';
  }
}

function containsAsk(step: RunStep): boolean {
  switch (step.kind) {
    case 'ask': return true;
    case 'if': return step.then.some(containsAsk) || (step.else ?? []).some(containsAsk);
    case 'foreach': return step.body.some(containsAsk);
    case 'parallel': return step.branches.some((b) => b.some(containsAsk));
    case 'try': return step.body.some(containsAsk) || step.catch.some(containsAsk);
    default: return false;
  }
}

function condCode(c: Condition): string {
  const lhs = `String(${str(c.lhs)}).split('.').reduce((o: any, k) => (o == null ? undefined : o[k]), vars)`;
  if (!c.op) return `Boolean(${lhs})`;
  return `(${lhs}) ${c.op} ${JSON.stringify(c.rhs)}`;
}

function inlineSteps(steps: RunStep[]): string {
  return steps.map(inlineStep).join('\n');
}

function inlineStep(step: RunStep): string {
  switch (step.kind) {
    case 'llm': {
      const model = splitModelRef(step.model);
      return `vars[${str(step.outputVariable)}] = await llm(interp(${str(step.prompt)}, vars)${
        model ? `, ${str(model.model)}` : ''
      }); // @prompt('${step.name}')`;
    }
    case 'ask':
      return (
        `// @ask (IZI_SPEC §7b) — Mastra suspend/resume\n` +
        `if (!resumeData?.answer) {\n  await suspend({ question: interp(${str(step.question)}, vars) });\n  return vars;\n}\n` +
        `vars[${str(step.variable)}] = resumeData.answer;`
      );
    case 'run':
      return (
        `// @run('${step.ref.raw}') — sub-run of another IZI artifact (IZI_SPEC §7)\n` +
        `// TODO: invoke the compiled workflow for ${step.ref.raw}\n` +
        `vars[${str(step.resultVariable)}] = undefined as any;`
      );
    case 'if': {
      const elseCode = step.else ? ` else {\n${indent(inlineSteps(step.else), 2)}\n}` : '';
      return `if (${condCode(step.condition)}) { // @if(${step.condition.raw})\n${indent(inlineSteps(step.then), 2)}\n}${elseCode}`;
    }
    case 'foreach':
      return (
        `for (const item of ((vars[${str(step.collection)}] as any[]) || [])) { // @foreach\n` +
        `  vars[${str(step.itemVariable)}] = item;\n${indent(inlineSteps(step.body), 2)}\n}`
      );
    case 'parallel': {
      const branches = step.branches
        .map((b) => `(async () => {\n${indent(inlineSteps(b), 2)}\n})()`)
        .join(',\n');
      return `await Promise.all([ // @parallel\n${indent(branches, 2)}\n]);`;
    }
    case 'try':
      return (
        `try { // @try\n${indent(inlineSteps(step.body), 2)}\n} catch (err: any) { // @catch\n` +
        `  vars['error'] = String(err?.message ?? err);\n${indent(inlineSteps(step.catch), 2)}\n}`
      );
  }
}
