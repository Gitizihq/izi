/**
 * Directive scanning over code-fence-masked source.
 *
 * The compiler re-scans raw text for directives the legacy parser drops or
 * flattens (@run, @ask, @use with §7a prefixes, @include). Works line-based:
 * IZI directives are line-anchored in practice and the spec's "one regex-able
 * grammar" guardrail keeps arguments single-line.
 *
 * Deno-portable: zero dependencies.
 */

export interface DirectiveOccurrence {
  /** Directive name without '@' (e.g. 'run'). */
  name: string;
  /** Raw text inside the parentheses, undecoded. */
  argsRaw: string;
  /** 1-based line number in the original source. */
  line: number;
}

export interface DirectiveArg {
  /** Positional quoted/bare value, or the value of a named arg. */
  value: string;
  /** Present for named args like `as: $approved`. */
  name?: string;
}

/**
 * Find every `@name(...)` occurrence in already-masked text.
 * `names` restricts the match (pass e.g. ['run', 'ask', 'use', 'include']).
 */
export function findDirectives(masked: string, names: readonly string[]): DirectiveOccurrence[] {
  const out: DirectiveOccurrence[] = [];
  const nameGroup = names.join('|');
  const re = new RegExp(`@(${nameGroup})\\(([^)]*)\\)`, 'g');
  const lines = masked.split('\n');
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i];
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(lineText)) !== null) {
      out.push({ name: m[1], argsRaw: m[2], line: i + 1 });
    }
    offset += lineText.length + 1;
  }
  void offset;
  return out;
}

/**
 * Split a directive argument list into positional and named args.
 * Handles 'single' and "double" quoted strings, bare tokens, and
 * `name: value` pairs (e.g. `as: $approved`). Commas inside quotes are safe.
 */
export function parseDirectiveArgs(argsRaw: string): DirectiveArg[] {
  const args: DirectiveArg[] = [];
  const parts = splitTopLevel(argsRaw);
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    // Named arg: `name: value` where name is a bare identifier and the colon
    // is outside quotes.
    const named = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.+)$/s.exec(trimmed);
    if (named && !isQuoted(trimmed)) {
      args.push({ name: named[1], value: unquote(named[2].trim()) });
    } else {
      args.push({ value: unquote(trimmed) });
    }
  }
  return args;
}

/** Split on commas not inside quotes. */
function splitTopLevel(s: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (const ch of s) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
    } else if (ch === ',') {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current);
  return parts;
}

function isQuoted(s: string): boolean {
  return (
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2) ||
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2)
  );
}

function unquote(s: string): string {
  return isQuoted(s) ? s.slice(1, -1) : s;
}
