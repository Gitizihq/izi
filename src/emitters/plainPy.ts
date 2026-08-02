import type { RunSpec, RunStep, Condition } from '../lib/izi';
import { banner, str, indent, splitModelRef, identifier, Emitter, EmitContext } from './shared';

/**
 * Plain Python emitter — a self-contained script on the official `anthropic`
 * SDK implementing the artifact's semantics. Tools and @run refs are stubs
 * the customer wires to their own systems.
 */
export const plainPyEmitter: Emitter = {
  id: 'py',
  lang: 'py',
  extension: '.py',
  describe: 'Plain Python (anthropic SDK, no framework)',
  emit,
};

function emit(ctx: EmitContext): string {
  const { spec } = ctx;
  const parts = [banner(ctx, '#'), '', helpers(spec)];
  if (spec.type === 'agent' && spec.agent) parts.push(agentCode(spec));
  else parts.push(workflowCode(spec));
  return parts.join('\n');
}

function helpers(spec: RunSpec): string {
  const defaultModel = splitModelRef(spec.config.model)?.model ?? 'claude-sonnet-4-5';
  const toolDefs = spec.tools
    .map(
      (t) =>
        `def tool_${identifier(t.name)}(input, vars):\n` +
        `    # TODO: wire %${t.name} to your ${t.provider ?? t.name} integration\n` +
        `    raise NotImplementedError("Tool %${t.name} is not implemented yet")\n`,
    )
    .join('\n\n');

  return `"""Runtime helpers implementing IZI_SPEC v1.0 semantics."""
# pip install anthropic
import asyncio
import json
import re
import sys

import anthropic

client = anthropic.AsyncAnthropic()  # uses ANTHROPIC_API_KEY
DEFAULT_MODEL = ${str(defaultModel)}

${toolDefs || '# (no tools referenced)'}

def _get(vars, path):
    cur = vars
    for key in path.split('.'):
        if cur is None:
            return None
        cur = cur.get(key) if isinstance(cur, dict) else getattr(cur, key, None)
    return cur


def interp(template, vars):
    """$var / $var.path interpolation into prompt templates."""
    def repl(m):
        val = _get(vars, m.group(1))
        if val is None:
            return m.group(0)
        return val if isinstance(val, str) else json.dumps(val)
    return re.sub(r"\\$([a-zA-Z_][a-zA-Z0-9_]*(?:\\.[a-zA-Z0-9_]+)*)", repl, template)


def cmp(lhs, op=None, rhs=None):
    """Closed comparison grammar (IZI_SPEC section Level 3)."""
    if op is None:
        return bool(lhs)
    return {
        "===": lambda: lhs == rhs,
        "!==": lambda: lhs != rhs,
        ">": lambda: lhs > rhs,
        "<": lambda: lhs < rhs,
        ">=": lambda: lhs >= rhs,
        "<=": lambda: lhs <= rhs,
    }[op]()


async def llm(prompt, model=None, system=None):
    kwargs = {"system": system} if system else {}
    res = await client.messages.create(
        model=model or DEFAULT_MODEL,
        max_tokens=4096,
        messages=[{"role": "user", "content": prompt}],
        **kwargs,
    )
    return "".join(b.text for b in res.content if b.type == "text")


async def ask(question):
    """@ask - human-in-the-loop pause (IZI_SPEC section 7b). Replace with your own UI hook."""
    return input(question + " ")


async def run_artifact(ref, vars):
    """@run('owner/slug') - sub-run of another IZI artifact (IZI_SPEC section 7)."""
    # TODO: execute the referenced artifact
    raise NotImplementedError(f"Sub-run {ref} is not wired yet")
`;
}

function agentCode(spec: RunSpec): string {
  const agent = spec.agent!;
  const model = splitModelRef(agent.model)?.model;
  const grants = spec.tools.map((t) => `%${t.name}`).join(', ') || '(none)';
  return `
SYSTEM_PROMPT = ${str(agent.persona)}
AGENT_MODEL = ${model ? str(model) : 'DEFAULT_MODEL'}
# Capability allowlist (deny-by-default): ${grants}


async def main():
    """Interactive session with ${spec.title}."""
    messages = []
    print("Agent ready — ${identifier(spec.title)} (ctrl+c to exit)")
    while True:
        user = input("> ")
        messages.append({"role": "user", "content": user})
        res = await client.messages.create(
            model=AGENT_MODEL,
            max_tokens=4096,
            system=SYSTEM_PROMPT,
            messages=messages,
            # TODO: expose the tool_* functions above as Anthropic tool definitions
        )
        text = "".join(b.text for b in res.content if b.type == "text")
        messages.append({"role": "assistant", "content": text})
        print(text)


if __name__ == "__main__":
    asyncio.run(main())
`;
}

function workflowCode(spec: RunSpec): string {
  const inputList = spec.inputs
    .map((i) => `#   $${i.name}: ${i.type}${i.required ? '' : ' (optional)'}`)
    .join('\n');
  return `
# Run inputs (IZI_SPEC section Level 7):
${inputList || '#   (none)'}
async def run(inputs=None):
    vars = dict(inputs or {})
${indent(stepsCode(spec.steps), 4)}
    return vars


if __name__ == "__main__":
    _inputs = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
    print(json.dumps(asyncio.run(run(_inputs)), indent=2, default=str))
`;
}

function stepsCode(steps: RunStep[]): string {
  if (!steps.length) return 'pass';
  return steps.map(stepCode).join('\n');
}

function condCode(c: Condition): string {
  if (!c.op) return `cmp(_get(vars, ${str(c.lhs)}))`;
  const rhs = typeof c.rhs === 'boolean' ? (c.rhs ? 'True' : 'False') : JSON.stringify(c.rhs);
  return `cmp(_get(vars, ${str(c.lhs)}), ${str(c.op)}, ${rhs})`;
}

function stepCode(step: RunStep): string {
  switch (step.kind) {
    case 'llm': {
      const model = splitModelRef(step.model);
      return `vars[${str(step.outputVariable)}] = await llm(interp(${str(step.prompt)}, vars)${
        model ? `, model=${str(model.model)}` : ''
      })  # @prompt('${step.name}')`;
    }
    case 'ask':
      return `vars[${str(step.variable)}] = await ask(interp(${str(step.question)}, vars))  # @ask`;
    case 'run':
      return `vars[${str(step.resultVariable)}] = await run_artifact(${str(step.ref.raw)}, vars)  # @run`;
    case 'if': {
      const elseCode = step.else ? `\nelse:\n${indent(stepsCode(step.else), 4)}` : '';
      return `if ${condCode(step.condition)}:  # @if(${step.condition.raw})\n${indent(stepsCode(step.then), 4)}${elseCode}`;
    }
    case 'foreach':
      return (
        `for item in (_get(vars, ${str(step.collection)}) or []):  # @foreach\n` +
        `    vars[${str(step.itemVariable)}] = item\n${indent(stepsCode(step.body), 4)}`
      );
    case 'parallel': {
      const branchDefs = step.branches
        .map(
          (b, i) =>
            `async def _branch_${i + 1}():\n${indent(stepsCode(b), 4)}`,
        )
        .join('\n');
      const gather = step.branches.map((_, i) => `_branch_${i + 1}()`).join(', ');
      return `# @parallel — barrier at @endparallel\n${branchDefs}\nawait asyncio.gather(${gather})`;
    }
    case 'try':
      return (
        `try:  # @try\n${indent(stepsCode(step.body), 4)}\n` +
        `except Exception as err:  # @catch\n    vars["error"] = str(err)\n${indent(stepsCode(step.catch), 4)}`
      );
  }
}
