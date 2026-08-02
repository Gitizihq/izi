import Anthropic from '@anthropic-ai/sdk';
import axios from 'axios';
import { getLlmSettings, LlmSettings } from './config';

export interface AssistOptions {
  /** Enable live web search (Anthropic provider only) so answers can cite current framework docs. */
  web?: boolean;
}

export function describeLlm(settings: LlmSettings = getLlmSettings()): string {
  return `${settings.provider}/${settings.model}`;
}

/** True when the configured provider has a usable credential. */
export function assistAvailable(settings: LlmSettings = getLlmSettings()): boolean {
  if (settings.provider === 'anthropic') return true; // SDK resolves env/profile creds itself
  return Boolean(settings.apiKey);
}

/**
 * One-shot chat completion against the configured assist LLM.
 * anthropic → official @anthropic-ai/sdk; openai/kimi/custom → OpenAI-compatible
 * chat/completions over HTTP.
 */
export async function assistChat(
  system: string,
  user: string,
  options: AssistOptions = {},
  settings: LlmSettings = getLlmSettings(),
): Promise<string> {
  if (settings.provider === 'anthropic') {
    return anthropicChat(system, user, options, settings);
  }
  return openAiCompatibleChat(system, user, settings);
}

async function anthropicChat(
  system: string,
  user: string,
  options: AssistOptions,
  settings: LlmSettings,
): Promise<string> {
  const client = new Anthropic(settings.apiKey ? { apiKey: settings.apiKey } : {});
  const response = await client.beta.messages.create({
    model: settings.model,
    max_tokens: 8192,
    system,
    messages: [{ role: 'user', content: user }],
    // claude-opus-5 safety classifiers can decline; route declines to the
    // recommended fallback model server-side instead of failing the call.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    ...(options.web ? { tools: [{ type: 'web_search_20260209', name: 'web_search' }] } : {}),
  } as never);

  const message = response as unknown as {
    stop_reason: string;
    content: Array<{ type: string; text?: string }>;
  };
  if (message.stop_reason === 'refusal') {
    throw new Error('The assist model declined this request (safety refusal).');
  }
  return message.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('');
}

async function openAiCompatibleChat(
  system: string,
  user: string,
  settings: LlmSettings,
): Promise<string> {
  if (!settings.apiKey) {
    throw new Error(
      `No API key for provider '${settings.provider}'. Set one with \`izi config set llm-api-key <key>\` or the provider's env var.`,
    );
  }
  if (!settings.baseUrl) {
    throw new Error(
      `No base URL for provider '${settings.provider}'. Set one with \`izi config set llm-base-url <url>\`.`,
    );
  }
  const res = await axios.post(
    `${settings.baseUrl.replace(/\/$/, '')}/chat/completions`,
    {
      model: settings.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    },
    { headers: { Authorization: `Bearer ${settings.apiKey}` }, timeout: 120_000 },
  );
  return res.data?.choices?.[0]?.message?.content ?? '';
}

/**
 * Compact IZI v1.0 reference given to the assist model so any provider can
 * reason accurately about the language.
 */
export const IZI_CHEAT_SHEET = `IZI language v1.0 (IZI_SPEC.md) quick reference:
- .izi.md files are Markdown + directives. Sigils: @ directives, $ variables, %tools, // comments.
- Artifact kind from top-level blocks: one @prompt = prompt; several @prompt/control flow = workflow; @agent = agent; top-level @skill = skill.
- Blocks: @prompt('Name'[, 'provider/model'])…@endprompt · @step('Name')…@endstep · @agent('Name'[, model])…@endagent · @skill('Name')…@endskill.
- Control flow (runner-evaluated, closed grammar: $var/dot access, literals, === !== > < >= <=, truthiness):
  @if(expr)…@else…@endif · @foreach($items as $item)…@endforeach · @parallel…@endparallel · @try…@catch…@endtry ($error binding).
- Composition verbs: @include('owner/slug') pastes text · @use('skill:…'|'agent:…'|'mcp:…') equips · @run('owner/slug') sub-run → $slug_result. Ref grammar: [kind:]owner/slug[@version]. Max depth 3, no cycles.
- Human-in-the-loop: @ask('question?'[, as: $var]) pauses the run; answer lands in $answer by default.
- @config closed keys: model, timeout, retry, schedule (cron), memory (on/off), budget {steps, minutes}, permissions (ask|auto).
- Typed inputs: $name:type:rule… with types string number boolean array object; rules required optional min(n) max(n) email url uuid phone. Undeclared $vars become run inputs.
- Tools: %tool or %tool::provider (e.g. %gmail::composio). Files never contain auth; missing connections pause the run.
- Cut (accepted with warning, ignored): @while, @metric, @debug, @trace, free-form config keys, filesystem includes.
- Diagnostics use codes IZI-E-* (errors) and IZI-W-* (warnings).`;
