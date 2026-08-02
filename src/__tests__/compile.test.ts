import { compile } from '../lib/izi';
import { chooseEmitter, extractEmbeddedSource, EMITTERS } from '../emitters';

const AGENT_SOURCE = `@agent('Support Bot', 'anthropic/claude-sonnet-4.6')
You are a friendly support agent for ACME.

@use('skill:cpaka/triage-ticket')
You may also use %email and %memory.

@config
memory: on
permissions: ask
@endconfig
@endagent
`;

const WORKFLOW_SOURCE = `@prompt('Fetch Weather', 'openai/gpt-5-mini')
Get weather for $city using %weather
@endprompt

@if($fetch_weather === 'sunny')
@prompt('Celebrate')
Write a sunny-day note.
@endprompt
@endif

@try
@prompt('Send Report')
Email $fetch_weather to $user_email:string:email:required using %email
@endprompt
@catch
@prompt('Notify')
Log $error for the team.
@endprompt
@endtry
`;

describe('IZI_SPEC v1.0 compiler', () => {
  it('detects an agent artifact with tools, skills and config', async () => {
    const { spec, diagnostics } = await compile(AGENT_SOURCE);
    expect(spec).not.toBeNull();
    expect(spec!.type).toBe('agent');
    expect(spec!.title).toBe('Support Bot');
    expect(spec!.agent?.model).toBe('anthropic/claude-sonnet-4.6');
    expect(spec!.tools.map((t) => t.name).sort()).toEqual(['email', 'memory']);
    expect(spec!.config.memory).toBe(true);
    expect(spec!.config.permissions).toBe('ask');
    expect(diagnostics.some((d) => d.severity === 'error')).toBe(false);
  });

  it('detects a workflow with control flow, typed inputs and try/catch', async () => {
    const { spec } = await compile(WORKFLOW_SOURCE);
    expect(spec).not.toBeNull();
    expect(spec!.type).toBe('workflow');
    const kinds = spec!.steps.map((s) => s.kind);
    expect(kinds).toEqual(['llm', 'if', 'try']);
    const email = spec!.inputs.find((i) => i.name === 'user_email');
    expect(email?.rules.some((r) => r.rule === 'email')).toBe(true);
    expect(email?.required).toBe(true);
  });

  it('rejects invalid sources with diagnostics', async () => {
    const { spec, diagnostics } = await compile(`@if($x === 'a')\n@prompt('P')\nHi\n@endprompt\n`);
    expect(spec === null || diagnostics.length > 0).toBe(true);
  });
});

describe('emitters', () => {
  it.each(EMITTERS.map((e) => [e.id] as const))('%s embeds a decompilable source', async (id) => {
    const source = id === 'mastra' ? AGENT_SOURCE : WORKFLOW_SOURCE;
    const { spec } = await compile(source);
    const emitter = EMITTERS.find((e) => e.id === id)!;
    const out = emitter.emit({ spec: spec!, source, sourceFile: 'test.izi.md', cliVersion: '5.0.0' });
    expect(extractEmbeddedSource(out)).toBe(source);
  });

  it('plain js emitter implements the workflow step tree', async () => {
    const { spec } = await compile(WORKFLOW_SOURCE);
    const out = chooseEmitter({ js: true }).emit({
      spec: spec!,
      source: WORKFLOW_SOURCE,
      sourceFile: 'w.izi.md',
      cliVersion: '5.0.0',
    });
    expect(out).toContain("vars[\"fetch_weather\"] = await llm(");
    expect(out).toContain('gpt-5-mini');
    expect(out).toContain('try { // @try');
    expect(out).toContain("vars['error']");
  });

  it('mastra emitter builds an Agent for agent artifacts', async () => {
    const { spec } = await compile(AGENT_SOURCE);
    const out = chooseEmitter({ mastra: true }).emit({
      spec: spec!,
      source: AGENT_SOURCE,
      sourceFile: 'a.izi.md',
      cliVersion: '5.0.0',
    });
    expect(out).toContain('new Agent({');
    expect(out).toContain('anthropic("claude-sonnet-4.6")');
    expect(out).toContain('emailTool');
  });

  it('python emitter produces asyncio workflow code', async () => {
    const { spec } = await compile(WORKFLOW_SOURCE);
    const out = chooseEmitter({ py: true }).emit({
      spec: spec!,
      source: WORKFLOW_SOURCE,
      sourceFile: 'w.izi.md',
      cliVersion: '5.0.0',
    });
    expect(out).toContain('async def run(inputs=None):');
    expect(out).toContain('except Exception as err:');
  });

  it('chooseEmitter rejects unknown targets', () => {
    expect(() => chooseEmitter({ target: 'nope' })).toThrow(/Unknown target/);
  });
});
