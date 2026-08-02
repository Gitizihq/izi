import * as fs from 'fs';
import chalk from 'chalk';
import { compile } from '../lib/izi';
import { printDiagnostics } from './compile';

interface ValidateOptions {
  json?: boolean;
  assist?: boolean;
  web?: boolean;
}

/** Parse + compile an .izi.md file and report IZI_SPEC v1.0 diagnostics. */
export async function validateCommand(file: string, options: ValidateOptions): Promise<void> {
  if (!fs.existsSync(file)) {
    console.error(chalk.red(`File not found: ${file}`));
    process.exit(1);
  }
  const source = fs.readFileSync(file, 'utf8');
  const { spec, diagnostics } = await compile(source);

  if (options.json) {
    console.log(JSON.stringify({ spec, diagnostics }, null, 2));
    process.exit(spec ? 0 : 1);
  }

  printDiagnostics(diagnostics);
  if (options.assist && diagnostics.length) {
    const { runAssist } = await import('./assist');
    await runAssist(
      source,
      diagnostics,
      spec
        ? 'Explain these warnings and whether anything should change.'
        : 'Validation failed. Explain the errors and propose a corrected file.',
      { web: options.web },
    );
  }
  if (!spec) {
    console.error(chalk.red('\n✖ Invalid IZI artifact.'));
    process.exit(1);
  }
  const warnings = diagnostics.filter((d) => d.severity === 'warning').length;
  console.log(
    `${chalk.green('✔')} ${chalk.bold(spec.title)} is a valid ${chalk.cyan(spec.type)}` +
      (warnings ? chalk.yellow(` (${warnings} warning${warnings === 1 ? '' : 's'})`) : ''),
  );
}
