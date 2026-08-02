/**
 * $variable extraction with inline type annotations (IZI_SPEC.md §Level 7):
 *
 *   $email:string:email:required
 *   $age:number:min(18)
 *
 * The legacy parser never captures annotations (its char class excludes ':').
 * A colon chain only counts as an annotation when its first segment is a valid
 * type or rule keyword — so prose like "deadline: $date: tomorrow" stays inert.
 *
 * Deno-portable: zero dependencies.
 */

export const INPUT_TYPES = ['string', 'number', 'boolean', 'array', 'object'] as const;
export const VALUE_RULES = ['min', 'max'] as const;
export const FLAG_RULES = ['required', 'optional', 'email', 'url', 'uuid', 'phone'] as const;

export interface VariableOccurrence {
  /** Base name without '$' or dot path ('order' for $order.total). */
  name: string;
  /** Full path as written ('order.total'). */
  path: string;
  /** From the first annotation segment when it's a type keyword. */
  type?: string;
  /** Raw rule segments ('email', 'min(18)', …). */
  rules: string[];
  /** Segments that looked like an annotation but matched no known keyword. */
  unknownSegments: string[];
  /** 1-based line number. */
  line: number;
}

const VAR_RE = /\$([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*)((?::[a-zA-Z]+(?:\(\d+\))?)*)/g;

export function extractVariableOccurrences(masked: string): VariableOccurrence[] {
  const out: VariableOccurrence[] = [];
  const lines = masked.split('\n');
  for (let i = 0; i < lines.length; i++) {
    VAR_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = VAR_RE.exec(lines[i])) !== null) {
      const path = m[1];
      const name = path.split('.')[0];
      const occ: VariableOccurrence = { name, path, rules: [], unknownSegments: [], line: i + 1 };

      const chain = m[2] ? m[2].split(':').filter(Boolean) : [];
      if (chain.length > 0 && isAnnotationSegment(chain[0])) {
        for (const segment of chain) {
          if ((INPUT_TYPES as readonly string[]).includes(segment)) {
            if (!occ.type) occ.type = segment;
            else occ.unknownSegments.push(segment);
          } else if (isRuleSegment(segment)) {
            occ.rules.push(segment);
          } else {
            occ.unknownSegments.push(segment);
          }
        }
      }
      out.push(occ);
    }
  }
  return out;
}

function isAnnotationSegment(segment: string): boolean {
  return (INPUT_TYPES as readonly string[]).includes(segment) || isRuleSegment(segment);
}

function isRuleSegment(segment: string): boolean {
  if ((FLAG_RULES as readonly string[]).includes(segment)) return true;
  const valueRule = /^([a-z]+)\(\d+\)$/.exec(segment);
  return valueRule !== null && (VALUE_RULES as readonly string[]).includes(valueRule[1]);
}
