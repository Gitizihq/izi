import * as fs from 'fs';
import * as path from 'path';
import chalk from 'chalk';
import { compile, Diagnostic } from '../lib/izi';
import { chooseEmitter, artifactBasename, TargetFlags } from '../emitters';
import { version } from '../../package.json';

interface CompileOptions extends TargetFlags {
  out?: string;
  ir?: string;
  force?: boolean;
  assist?: boolean;
  web?: boolean;
}

export function printDiagnostics(diagnostics: Diagnostic[]): void {
  for (const d of diagnostics) {
    const tag =
      d.severity === 'error'
        ? chalk.red(`error ${d.code}`)
        : d.severity === 'warning'
          ? chalk.yellow(`warning ${d.code}`)
          : chalk.gray(`info ${d.code}`);
    const where = d.line ? chalk.gray(` (line ${d.line})`) : '';
    console.log(`  ${tag}${where}: ${d.message}`);
  }
}

export async function compileCommand(file: string, options: CompileOptions): Promise<void> {
  if (!fs.existsSync(file)) {
    console.error(chalk.red(`File not found: ${file}`));
    process.exit(1);
  }
  const source = fs.readFileSync(file, 'utf8');
  const { spec, diagnostics } = await compile(source);
  printDiagnostics(diagnostics);
  if (options.assist && diagnostics.length) {
    const { runAssist } = await import('./assist');
    await runAssist(
      source,
      diagnostics,
      spec
        ? 'Explain these warnings and whether anything should change.'
        : 'The compile failed. Explain the errors and propose a corrected file.',
      { web: options.web },
    );
  }
  if (!spec) {
    console.error(chalk.red('\nCompile failed.'));
    process.exit(1);
  }

  let emitter;
  try {
    emitter = chooseEmitter(options);
  } catch (err) {
    console.error(chalk.red(String(err instanceof Error ? err.message : err)));
    process.exit(1);
    return;
  }

  const outFile =
    options.out ?? path.join(path.dirname(file), artifactBasename(file) + emitter.extension);
  if (fs.existsSync(outFile) && !options.force) {
    console.error(chalk.red(`Refusing to overwrite ${outFile} (use --force)`));
    process.exit(1);
  }

  const code = emitter.emit({
    spec,
    source,
    sourceFile: path.basename(file),
    cliVersion: version,
  });
  fs.writeFileSync(outFile, code);

  if (options.ir) {
    fs.writeFileSync(options.ir, JSON.stringify({ spec, source }, null, 2));
  }

  const stepCount = countSteps(spec.steps);
  console.log(
    `\n${chalk.green('✔')} ${chalk.bold(spec.title)} ${chalk.gray(`(${spec.type})`)} → ${chalk.cyan(outFile)} ${chalk.gray(`[${emitter.describe}]`)}`,
  );
  const facts: string[] = [];
  if (stepCount) facts.push(`${stepCount} step${stepCount === 1 ? '' : 's'}`);
  if (spec.inputs.length) facts.push(`inputs: ${spec.inputs.map((i) => '$' + i.name).join(', ')}`);
  if (spec.tools.length) facts.push(`tools: ${spec.tools.map((t) => '%' + t.name).join(', ')}`);
  if (spec.refs.length) facts.push(`refs: ${spec.refs.map((r) => r.raw).join(', ')}`);
  if (facts.length) console.log(chalk.gray('  ' + facts.join(' · ')));
  if (options.ir) console.log(chalk.gray(`  IR written to ${options.ir}`));
}

function countSteps(steps: import('../lib/izi').RunStep[]): number {
  let n = 0;
  for (const s of steps) {
    n += 1;
    if (s.kind === 'if') n += countSteps(s.then) + countSteps(s.else ?? []);
    else if (s.kind === 'foreach') n += countSteps(s.body);
    else if (s.kind === 'parallel') n += s.branches.reduce((a, b) => a + countSteps(b), 0);
    else if (s.kind === 'try') n += countSteps(s.body) + countSteps(s.catch);
  }
  return n;
}
