import * as fs from 'fs';
import * as path from 'path';
import chalk from 'chalk';
import { compile, Diagnostic } from '../lib/izi';
import { assistChat, assistAvailable, describeLlm, IZI_CHEAT_SHEET } from '../utils/llm';
import { getLlmSettings } from '../utils/config';

interface AssistCommandOptions {
  web?: boolean;
}

export function formatDiagnosticsForLlm(diagnostics: Diagnostic[]): string {
  if (!diagnostics.length) return '(no diagnostics)';
  return diagnostics
    .map((d) => `- [${d.severity}] ${d.code}${d.line ? ` (line ${d.line})` : ''}: ${d.message}`)
    .join('\n');
}

/**
 * Run the configured assist LLM over an IZI source + diagnostics and print
 * its explanation / proposed fix. Shared by `izi assist` and `--assist`.
 */
export async function runAssist(
  source: string,
  diagnostics: Diagnostic[],
  question: string,
  options: AssistCommandOptions = {},
): Promise<void> {
  const settings = getLlmSettings();
  if (!assistAvailable(settings)) {
    console.error(
      chalk.red(`No credentials for assist provider '${settings.provider}'.`) +
        chalk.dim(
          '\nConfigure with: izi config set llm-provider <anthropic|openai|kimi|custom>' +
            '\n                izi config set llm-api-key <key>   (or use the provider env var)',
        ),
    );
    process.exit(1);
  }
  if (options.web && settings.provider !== 'anthropic') {
    console.log(chalk.yellow('--web is only supported with the anthropic provider; continuing without live search.'));
    options = { ...options, web: false };
  }

  const system = `You are the assistant built into the \`izi\` CLI, the compiler for the IZI AI-orchestration language.
${IZI_CHEAT_SHEET}

Help the user with their .izi.md artifact: explain compiler diagnostics in plain language, propose corrected IZI source when there are errors, and answer questions about compiling to target frameworks (plain Node.js, plain Python, Mastra). Frameworks evolve — if you are unsure about a framework's current API, say so${options.web ? ' or search the web for its latest docs' : ''}. Keep answers focused; when proposing fixed IZI source, show the complete corrected file in a \`\`\`markdown fence.`;

  const user = `IZI source:
\`\`\`markdown
${source}
\`\`\`

Compiler diagnostics:
${formatDiagnosticsForLlm(diagnostics)}

${question}`;

  console.log(chalk.dim(`\n🤖 asking ${describeLlm(settings)}${options.web ? ' (web search on)' : ''}…\n`));
  try {
    const answer = await assistChat(system, user, { web: options.web }, settings);
    console.log(answer.trim());
  } catch (err) {
    console.error(chalk.red(`Assist failed: ${err instanceof Error ? err.message : err}`));
    process.exit(1);
  }
}

/** `izi assist <file> [question…]` */
export async function assistCommand(
  file: string,
  questionWords: string[],
  options: AssistCommandOptions,
): Promise<void> {
  if (!fs.existsSync(file)) {
    console.error(chalk.red(`File not found: ${file}`));
    process.exit(1);
  }
  const source = fs.readFileSync(file, 'utf8');
  const { diagnostics } = await compile(source);
  const question =
    questionWords.join(' ').trim() ||
    (diagnostics.length
      ? 'Explain these diagnostics and propose a corrected file if anything is wrong.'
      : `Review this artifact (${path.basename(file)}): is it idiomatic IZI v1.0, and how would it best map to the available compile targets?`);
  await runAssist(source, diagnostics, question, options);
}
