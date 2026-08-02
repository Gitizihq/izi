/**
 * Diagnostic construction helpers. Deno-portable: zero dependencies.
 */
import type { Diagnostic, DiagnosticCode } from './types';

interface Where {
  line?: number;
  blockTitle?: string;
}

export function error(code: DiagnosticCode, message: string, where: Where = {}): Diagnostic {
  return { severity: 'error', code, message, ...where };
}

export function warning(code: DiagnosticCode, message: string, where: Where = {}): Diagnostic {
  return { severity: 'warning', code, message, ...where };
}

export function info(code: DiagnosticCode, message: string, where: Where = {}): Diagnostic {
  return { severity: 'info', code, message, ...where };
}

export function hasErrors(diagnostics: Diagnostic[]): boolean {
  return diagnostics.some((d) => d.severity === 'error');
}

/** Collects diagnostics across compiler passes. */
export class DiagnosticBag {
  readonly items: Diagnostic[] = [];

  add(d: Diagnostic): void {
    this.items.push(d);
  }

  error(code: DiagnosticCode, message: string, where: Where = {}): void {
    this.add(error(code, message, where));
  }

  warning(code: DiagnosticCode, message: string, where: Where = {}): void {
    this.add(warning(code, message, where));
  }

  info(code: DiagnosticCode, message: string, where: Where = {}): void {
    this.add(info(code, message, where));
  }

  get hasErrors(): boolean {
    return hasErrors(this.items);
  }
}
