/**
 * Run-input schema derivation (IZI_SPEC.md §Level 7 + Level 0-2):
 * undeclared $variables become run inputs; inline annotations type them.
 * Reserved names ($answer, $error, $input, *_result) are never inputs.
 *
 * Deno-portable: zero dependencies.
 */
import type { InputField, InputRule, InputType } from './types';
import { DiagnosticBag } from './diagnostics';
import type { VariableOccurrence } from './extract/variables';
import { INPUT_TYPES } from './extract/variables';

const RESERVED_EXACT = new Set(['answer', 'error', 'input']);

export function isReservedVariable(name: string): boolean {
  return RESERVED_EXACT.has(name) || name.endsWith('_result');
}

/**
 * @param occurrences every $var occurrence in the document
 * @param produced    names produced by execution (step auto-vars, @ask
 *                    bindings, @run results, @foreach item vars)
 */
export function deriveInputs(
  occurrences: VariableOccurrence[],
  produced: ReadonlySet<string>,
  bag: DiagnosticBag,
): InputField[] {
  const fields = new Map<string, InputField>();

  for (const occ of occurrences) {
    if (produced.has(occ.name) || isReservedVariable(occ.name)) continue;

    let field = fields.get(occ.name);
    if (!field) {
      field = { name: occ.name, type: 'string', required: true, rules: [] };
      fields.set(occ.name, field);
    }

    if (occ.type && (INPUT_TYPES as readonly string[]).includes(occ.type)) {
      field.type = occ.type as InputType;
    }
    for (const ruleRaw of occ.rules) {
      if (ruleRaw === 'required') {
        field.required = true;
      } else if (ruleRaw === 'optional') {
        field.required = false;
      } else {
        const rule = parseRule(ruleRaw);
        if (rule && !field.rules.some((r) => r.rule === rule.rule)) {
          field.rules.push(rule);
        }
      }
    }
    for (const unknown of occ.unknownSegments) {
      bag.warning(
        'IZI-W-BAD-TYPE-RULE',
        `Unknown type/rule '${unknown}' on $${occ.name} — ignored`,
        { line: occ.line },
      );
    }
  }

  return [...fields.values()];
}

function parseRule(raw: string): InputRule | null {
  const valueRule = /^(min|max)\((\d+)\)$/.exec(raw);
  if (valueRule) return { rule: valueRule[1] as 'min' | 'max', arg: Number(valueRule[2]) };
  if (raw === 'email' || raw === 'url' || raw === 'uuid' || raw === 'phone') return { rule: raw };
  return null;
}
