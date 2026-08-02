/**
 * RunSpec v1 — the compiled execution contract between the platform and the runner.
 *
 * Produced by compile() (see index.ts) from an IZI source file per IZI_SPEC.md v1.0.
 * Must remain pure JSON-serializable: a spec snapshot is persisted with each run.
 * Never contains auth material — tools carry a `resolution` slot that stays null
 * until start-run fills it from the running user's tool_connections.
 *
 * This module is Deno-portable: zero dependencies, no DOM/Node APIs.
 */

export const RUNSPEC_VERSION = 1 as const;

/** Artifact kinds per IZI_SPEC.md §3 (mcp/api are deferred grammars but valid ref kinds per §7a). */
export type ArtifactKind = 'prompt' | 'workflow' | 'agent' | 'skill' | 'mcp' | 'api';

/** Ref kinds legal in the §7a `kind:` prefix (workflow is a determination, never a prefix). */
export type RefKind = 'prompt' | 'skill' | 'agent' | 'mcp' | 'api';

/** ref := [kind ':'] owner '/' slug ['@' version] — IZI_SPEC.md §7a. */
export interface RegistryRef {
  /** The reference exactly as written in the source. */
  raw: string;
  /** The `kind:` prefix if present — an assertion checked at resolution time. */
  kindAssertion?: RefKind;
  /** Absent for doc-local refs by title ('Summarize Article') or fragment paths. */
  owner?: string;
  /** Registry slug, doc-local title, or fragment path. */
  slug: string;
  /** `@N` pin; undefined = latest. */
  version?: number;
  /** @use('mcp:https://…') direct-URL form — mutually exclusive with owner/slug. */
  url?: string;
}

/** The verb a ref appeared under — determines which kinds are legal (§7a matrix). */
export type CompositionVerb = 'include' | 'use' | 'run';

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export type DiagnosticCode =
  | 'IZI-E-BAD-REF'          // unparseable reference string
  | 'IZI-E-VERB-KIND'        // kind not legal under this verb (§7a matrix)
  | 'IZI-E-KIND-MISMATCH'    // kind: assertion didn't match the resolved artifact
  | 'IZI-E-CYCLE'            // composition cycle (§7)
  | 'IZI-E-DEPTH'            // composition depth > 3 (§7)
  | 'IZI-E-NOT-FOUND'        // resolver returned null for a required ref
  | 'IZI-E-BLOCK-NESTING'    // malformed block structure (unclosed @if, nested @try, …)
  | 'IZI-E-BAD-DIRECTIVE'    // malformed directive arguments
  | 'IZI-W-UNKNOWN-CONFIG'   // config key outside the §L6 closed set (ignored)
  | 'IZI-W-CUT-DIRECTIVE'    // @while/@metric/@debug/@trace — accepted, ignored
  | 'IZI-W-UNRESOLVED-REF'   // no resolver provided; ref validated syntactically only
  | 'IZI-W-SCHEDULE-ASK'     // schedule: with permissions: ask (§8)
  | 'IZI-W-RESERVED-VAR'     // user declared a reserved variable as input
  | 'IZI-W-BAD-TYPE-RULE'    // unknown type or rule in an inline type annotation
  | 'IZI-W-COMPAT';          // pre-v1.0 laxness accepted with a warning (== op, unclosed blocks at EOF)

export interface Diagnostic {
  severity: DiagnosticSeverity;
  code: DiagnosticCode;
  message: string;
  /** 1-based line in the pre-include source, when known. */
  line?: number;
  /** Title of the @prompt/@skill/@agent block the issue is in, when known. */
  blockTitle?: string;
}

// ---------------------------------------------------------------------------
// Config (closed key set — IZI_SPEC.md §Level 6)
// ---------------------------------------------------------------------------

export interface ResolvedConfig {
  /** Artifact-level default model (per-block refs override). */
  model?: string;
  /** Per-step timeout, seconds. */
  timeoutSeconds?: number;
  /** Per-step retry count on tool/LLM failure. */
  retry?: number;
  /** Cron expression — the file is the source of truth; the UI writes this line. */
  schedule?: string;
  /** Agent memory namespace on = artifact slug (memoryNamespace on RunSpec). */
  memory: boolean;
  budget?: { steps?: number; minutes?: number };
  /** Default 'ask'. 'auto' required for scheduled runs (warning otherwise). */
  permissions: 'ask' | 'auto';
}

// ---------------------------------------------------------------------------
// Inputs (run-form schema — IZI_SPEC.md §Level 7)
// ---------------------------------------------------------------------------

export type InputType = 'string' | 'number' | 'boolean' | 'array' | 'object';

export type InputRule =
  | { rule: 'min' | 'max'; arg: number }
  | { rule: 'email' | 'url' | 'uuid' | 'phone' };

export interface InputField {
  name: string;
  /** Defaults to 'string' for undeclared bare $vars. */
  type: InputType;
  /** Default true unless the `optional` rule is present. */
  required: boolean;
  rules: InputRule[];
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

export type RunStep =
  | LlmStep
  | SubRunStep
  | AskStep
  | IfStep
  | ForeachStep
  | ParallelStep
  | TryStep;

/** Stable within a spec: 's1', 's2', nested as 's2.1', parallel branches 's3.b1.1'. */
interface BaseStep {
  id: string;
}

export interface LlmStep extends BaseStep {
  kind: 'llm';
  name: string;
  /** $its_snake_case_name — receives the block's output. */
  outputVariable: string;
  /** Body template with $vars intact; @include already pasted. */
  prompt: string;
  /** Per-step model hint → routed through the OpenRouter llm tool. */
  model?: string;
  /** Names of ToolRequirements referenced in this step's body. */
  tools: string[];
}

/** @run('user/slug') — executes another artifact as a sub-run (§7). */
export interface SubRunStep extends BaseStep {
  kind: 'run';
  ref: RegistryRef;
  /** `${slug_snake}_result` */
  resultVariable: string;
  /** Owner decision 2026-08-02: failure fails the parent; @try position handles catch. */
  onError: 'fail';
}

/** @ask('question?' [, as: $var]) — human-in-the-loop pause (§7b). */
export interface AskStep extends BaseStep {
  kind: 'ask';
  /** Template with $vars intact. */
  question: string;
  /** 'answer' unless `as: $x` was given. */
  variable: string;
}

/** Closed expression grammar (§Level 3): $var/dot access, literal, one comparator. */
export interface Condition {
  /** Left-hand side, always a $variable path (without the $). */
  lhs: string;
  op?: '===' | '!==' | '>' | '<' | '>=' | '<=';
  /** Parsed literal; absent for bare truthiness checks. */
  rhs?: string | number | boolean;
  /** Original text inside @if(...). */
  raw: string;
}

export interface IfStep extends BaseStep {
  kind: 'if';
  condition: Condition;
  then: RunStep[];
  else?: RunStep[];
}

export interface ForeachStep extends BaseStep {
  kind: 'foreach';
  /** $variable path being iterated (without the $). */
  collection: string;
  /** Loop variable name (without the $). */
  itemVariable: string;
  body: RunStep[];
}

export interface ParallelStep extends BaseStep {
  kind: 'parallel';
  /** Each branch is an independent sequence; barrier at the end (§Level 9). */
  branches: RunStep[][];
}

export interface TryStep extends BaseStep {
  kind: 'try';
  body: RunStep[];
  catch: RunStep[];
  /** $error is the only binding (§Level 8). */
  errorVariable: 'error';
}

// ---------------------------------------------------------------------------
// Tools & attachments
// ---------------------------------------------------------------------------

export const BUILTIN_TOOLS = ['memory', 'storage', 'llm', 'web_fetch', 'webhook'] as const;

export interface ToolRequirement {
  /** e.g. 'gmail' */
  name: string;
  /** e.g. 'composio' from %gmail::composio */
  provider?: string;
  builtin: boolean;
  /**
   * ALWAYS null at compile time (the file never contains auth — §6).
   * start-run fills it from the running user's tool_connections.
   */
  resolution: null | ResolvedToolBinding;
}

/** Shape matches what run-with-mcp-tools consumes today (see toolResolverService). */
export interface ResolvedToolBinding {
  toolId: string;
  slug: string;
  provider: string;
  mcpServerUrl?: string;
  actions: Array<{ id: string; name: string; slug: string; method?: string }>;
}

export interface SkillAttachment {
  /** Registry/doc-external skill. */
  ref?: RegistryRef;
  /** Doc-local reference by title. */
  title?: string;
  /** Inline @skill block hoisted from this document. */
  inline?: { title: string; body: string };
}

export interface McpAttachment {
  ref?: RegistryRef;
  url?: string;
}

export interface AgentSpec {
  /** The @agent block body = system prompt. */
  persona: string;
  model?: string;
  /** Loose @prompt blocks in an agent file become callable procedures (§3). */
  procedures: LlmStep[];
  /** @use('agent:…') — callable delegates, one level (§5). */
  delegates: RegistryRef[];
}

// ---------------------------------------------------------------------------
// RunSpec
// ---------------------------------------------------------------------------

export interface RunSpec {
  specVersion: typeof RUNSPEC_VERSION;
  /** §3 determination (mcp/api artifacts have no runnable grammar yet). */
  type: 'prompt' | 'workflow' | 'agent' | 'skill';
  title: string;
  /** Run-form schema: typed $vars + undeclared bare vars. Reserved names excluded. */
  inputs: InputField[];
  /** prompt → single llm step (fast-path); workflow → tree. Empty for agents/skills. */
  steps: RunStep[];
  /** Present iff type === 'agent'. */
  agent?: AgentSpec;
  skills: SkillAttachment[];
  /** Unresolved — see ToolRequirement.resolution. */
  tools: ToolRequirement[];
  mcpServers: McpAttachment[];
  /** Every composition edge in the document — feeds the graph UI and the resolver. */
  refs: RegistryRef[];
  config: ResolvedConfig;
  /** Artifact slug when config.memory is on. */
  memoryNamespace?: string;
}

export interface CompileResult {
  /** null iff diagnostics contain at least one error. */
  spec: RunSpec | null;
  diagnostics: Diagnostic[];
}
