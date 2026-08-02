/**
 * IZI Parser
 * Parses .izi.md files and generates dependency trees
 * 
 * License: MIT (free for commercial use, modification, and distribution)
 */

export interface IziVariable {
  name: string;
  type?: string;
  rules?: string[];
  source: 'input' | 'prompt' | 'step' | 'tool' | 'auto';
  availableFrom: number;
}

export interface IziTool {
  name: string;
  calls: Array<{
    step: number;
    params: Record<string, string>;
    binding?: string;
  }>;
}

export interface IziStep {
  number: number;
  name: string;
  title: string;
  autoVariable: string;
  content: string;
  dependencies: string[];
  tools: string[];
  parent?: string;
  observability: {
    logs: string[];
    metrics: string[];
    debug: string[];
  };
  modelRef?: string;            // From @step('title', 'model')
  modelDirective?: string;      // From @model('ref')
}

export interface IziPrompt {
  number: number;
  name: string;
  title: string;
  autoVariable: string;
  content: string;
  steps: IziStep[];
  dependencies: string[];
  tools: string[];
  config?: IziConfig;
  includes: string[];
  modelRef?: string;            // From @prompt('title', 'model')
  modelDirective?: string;      // From @model('ref')
}

export interface IziSkill {
  number: number;
  name: string;
  title: string;
  autoVariable: string;
  content: string;
  steps: IziStep[];
  dependencies: string[];
  tools: string[];
  includes: string[];
  config?: IziConfig;
  modelRef?: string;            // From @skill('title', 'model')
  modelDirective?: string;      // From @model('ref')
}

export interface IziAgent {
  number: number;
  name: string;
  title: string;
  autoVariable: string;
  content: string;
  skills: string[];             // Skill titles from @use('name') and inline @skill blocks
  promptRefs: string[];         // Prompt titles from @use('prompt:name')
  dependencies: string[];
  tools: string[];
  includes: string[];
  config?: IziConfig;
  modelRef?: string;            // From @agent('Name', 'model')
  modelDirective?: string;      // From @model('ref')
}

export interface IziConfig {
  tools?: string[];
  timeout?: string;
  retry?: number;
  cache?: string;
  [key: string]: any;
}

export interface IziControlFlow {
  type: 'if' | 'foreach' | 'while' | 'try' | 'parallel';
  step: number;
  condition?: string;
  expression?: string;
  branches?: {
    if?: string[];
    else?: string[];
  };
  prompts?: string[];
}

export interface IziInclude {
  path: string;
  usedInStep: number;
}

export interface IziMetadata {
  complexity: number;
  featuresUsed: string[];
  promptCount: number;
  stepCount: number;
  toolCount: number;
  skillCount: number;
  agentCount: number;
}

export interface ParsedIzi {
  metadata: IziMetadata;
  prompts: IziPrompt[];
  skills: IziSkill[];
  agents: IziAgent[];
  variables: IziVariable[];
  tools: IziTool[];
  controlFlow: IziControlFlow[];
  includes: IziInclude[];
}

export interface IziTreeJSON {
  metadata: IziMetadata;
  variables: Array<{
    name: string;
    type?: string;
    source: string;
    availableFrom: number;
  }>;
  flow: Array<{
    step: number;
    type: 'prompt' | 'step';
    name: string;
    autoVariable: string;
    dependencies: string[];
    tools: string[];
    conditional?: {
      type: string;
      expression: string;
      branch?: string;
    };
  }>;
  tools: Array<{
    name: string;
    usedInSteps: number[];
  }>;
  skills?: Array<{
    name: string;
    tools: string[];
    stepCount: number;
  }>;
  agents?: Array<{
    name: string;
    skills: string[];
    tools: string[];
    model?: string;
  }>;
}

export class IziParser {
  /**
   * Remove markdown code blocks from content before parsing
   */
  static removeCodeBlocks(content: string): string {
    let cleaned = content;
    
    // First, remove fenced code blocks (```code``` or ~~~code~~~)
    // This handles multi-line code blocks with language specifiers
    cleaned = cleaned.replace(/```[\s\S]*?```/g, '');
    cleaned = cleaned.replace(/~~~[\s\S]*?~~~/g, '');
    
    // Then remove inline code (`code`) - can contain newlines
    // Use non-greedy matching and handle escaped backticks
    cleaned = cleaned.replace(/(?<!\\)`(?!`)[\s\S]*?(?<!\\)`(?!`)/g, '');
    
    // Also handle double backticks (``code``) - can contain newlines
    cleaned = cleaned.replace(/``[\s\S]*?``/g, '');
    
    return cleaned;
  }

  /**
   * Compute ranges of code blocks so we can ignore matches inside them
   */
  static getCodeBlockRanges(content: string): Array<[number, number]> {
    const ranges: Array<[number, number]> = [];
    const addRanges = (regex: RegExp) => {
      regex.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(content)) !== null) {
        ranges.push([m.index, m.index + m[0].length]);
      }
    };

    // Fenced blocks
    addRanges(/```[\s\S]*?```/g);
    addRanges(/~~~[\s\S]*?~~~/g);

    // Inline code (single and double backticks) - can contain newlines
    addRanges(/``[\s\S]*?``/g);
    addRanges(/`[\s\S]*?`/g);

    // Sort ranges to enable fast checks
    ranges.sort((a, b) => a[0] - b[0]);
    return ranges;
  }

  static isInRanges(index: number, ranges: Array<[number, number]>): boolean {
    // Binary search could be used; linear is fine for typical sizes
    for (const [start, end] of ranges) {
      if (index < start) break;
      if (index >= start && index < end) return true;
    }
    return false;
  }

  /**
   * Mask (replace with spaces) all characters inside code blocks.
   * Preserves string length so regex indices map to original text.
   */
  static maskCodeBlocks(content: string): string {
    const ranges = this.getCodeBlockRanges(content);
    if (ranges.length === 0) return content;
    const chars = Array.from(content);
    for (const [start, end] of ranges) {
      for (let i = start; i < end; i++) chars[i] = ' ';
    }
    return chars.join('');
  }

  /**
   * Parse izi markdown and return structured data
   */
  static parse(iziText: string): ParsedIzi {
    const result: ParsedIzi = {
      metadata: {
        complexity: 0,
        featuresUsed: [],
        promptCount: 0,
        stepCount: 0,
        toolCount: 0,
        skillCount: 0,
        agentCount: 0
      },
      prompts: [],
      skills: [],
      agents: [],
      variables: [],
      tools: [],
      controlFlow: [],
      includes: []
    };

    let currentStep = 0;

    // Use masked text to avoid matching directives inside code blocks
    const maskedText = this.maskCodeBlocks(iziText);

    // Level 0-1: Parse prompts
    // Updated regex to capture optional second argument: @prompt('title', 'model')
    const promptRegex = /@prompt\(['"]([^'\"]+)['"](?:\s*,\s*['"]([^'\"]+)['"]\s*)?\)([\s\S]*?)@endprompt/g;
    let match;

    while ((match = promptRegex.exec(maskedText)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      const segmentOriginal = iziText.slice(start, end);

      // Extract title, optional model, and inner content from the original segment
      const headerMatch = segmentOriginal.match(/^@prompt\(['"]([^'\"]+)['"](?:\s*,\s*['"]([^'\"]+)['"]\s*)?\)/);
      if (!headerMatch) continue;
      const title = headerMatch[1];
      const modelRef = headerMatch[2]; // Optional model from second argument
      const autoVariable = this.titleToVariable(title);

      const innerContent = segmentOriginal.slice(headerMatch[0].length, segmentOriginal.length - '@endprompt'.length);

      // Remove code blocks before extracting dependencies/tools
      const contentWithoutCodeBlocks = this.removeCodeBlocks(innerContent);

      // Extract @model() directive from content
      const modelDirective = this.extractModelDirective(innerContent);

      const prompt: IziPrompt = {
        number: ++currentStep,
        name: title,
        title,
        autoVariable,
        content: innerContent.trim(),
        steps: [],
        dependencies: this.extractVariables(contentWithoutCodeBlocks),
        tools: this.extractTools(contentWithoutCodeBlocks),
        includes: this.extractIncludes(contentWithoutCodeBlocks),
        modelRef: modelRef,              // From @prompt('title', 'model')
        modelDirective: modelDirective   // From @model('ref')
      };

      // Level 4: Parse steps within prompt content (masked)
      const maskedPromptContent = this.maskCodeBlocks(innerContent);
      // Updated regex to capture optional second argument: @step('title', 'model')
      const stepRegex = /@step\(['"]([^'\"]+)['"](?:\s*,\s*['"]([^'\"]+)['"]\s*)?\)([\s\S]*?)@endstep/g;
      let stepMatch;
      let stepNumber = 1;

      while ((stepMatch = stepRegex.exec(maskedPromptContent)) !== null) {
        const sStart = stepMatch.index;
        const sEnd = sStart + stepMatch[0].length;
        const stepSegmentOriginal = innerContent.slice(sStart, sEnd);

        const stepHeader = stepSegmentOriginal.match(/^@step\(['"]([^'\"]+)['"](?:\s*,\s*['"]([^'\"]+)['"]\s*)?\)/);
        if (!stepHeader) continue;
        const stepTitle = stepHeader[1];
        const stepModelRef = stepHeader[2]; // Optional model from second argument
        const stepAutoVar = this.titleToVariable(stepTitle);

        const stepInnerContent = stepSegmentOriginal.slice(stepHeader[0].length, stepSegmentOriginal.length - '@endstep'.length);
        const stepContentWithoutCodeBlocks = this.removeCodeBlocks(stepInnerContent);

        // Extract @model() directive from step content
        const stepModelDirective = this.extractModelDirective(stepInnerContent);

        prompt.steps.push({
          number: stepNumber++,
          name: stepTitle,
          title: stepTitle,
          autoVariable: stepAutoVar,
          content: stepInnerContent.trim(),
          dependencies: this.extractVariables(stepContentWithoutCodeBlocks),
          tools: this.extractTools(stepContentWithoutCodeBlocks),
          parent: title,
          observability: {
            logs: this.extractLogs(stepContentWithoutCodeBlocks),
            metrics: this.extractMetrics(stepContentWithoutCodeBlocks),
            debug: this.extractDebug(stepContentWithoutCodeBlocks)
          },
          modelRef: stepModelRef,              // From @step('title', 'model')
          modelDirective: stepModelDirective   // From @model('ref')
        });
        
        result.metadata.stepCount++;
      }

      // Level 6: Parse config
      const configMatch = innerContent.match(/@config([\s\S]*?)@endconfig/);
      if (configMatch) {
        prompt.config = this.parseConfig(configMatch[1]);
      }

      result.prompts.push(prompt);
      result.metadata.promptCount++;
    }

    // Parse @skill blocks
    result.skills = this.parseSkills(iziText, maskedText);
    result.metadata.skillCount = result.skills.length;
    result.metadata.stepCount += result.skills.reduce((n, s) => n + s.steps.length, 0);

    // Parse @agent blocks
    result.agents = this.parseAgents(iziText, maskedText);
    result.metadata.agentCount = result.agents.length;

    // Extract all variables
    result.variables = this.buildVariableMap(result.prompts);

    // Extract all tools
    result.tools = this.buildToolMap(result.prompts, result.skills, result.agents);
    result.metadata.toolCount = result.tools.length;

    // Level 3: Parse control flow
    result.controlFlow = this.parseControlFlow(iziText);

    // Level 5: Extract includes
    result.includes = this.extractAllIncludes(iziText);

    // Detect complexity level
    result.metadata.complexity = this.detectComplexity(result);
    result.metadata.featuresUsed = this.detectFeatures(result);

    return result;
  }

  /**
   * Convert prompt/step title to variable name
   * "Fetch User Data" -> "fetch_user_data"
   */
  static titleToVariable(title: string): string {
    return title
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, '')
      .trim()
      .replace(/\s+/g, '_');
  }

  /**
   * Extract @<keyword>('Title'[, 'model']) ... @end<keyword> blocks.
   * Matching runs on masked text (code blocks blanked out) while content is
   * sliced from the original text, mirroring the @prompt parsing above.
   */
  static extractNamedBlocks(
    originalText: string,
    maskedText: string,
    keyword: string
  ): Array<{ title: string; modelRef?: string; content: string }> {
    const header = `@${keyword}\\(['"]([^'"]+)['"](?:\\s*,\\s*['"]([^'"]+)['"]\\s*)?\\)`;
    const blockRegex = new RegExp(`${header}([\\s\\S]*?)@end${keyword}`, 'g');
    const headerRegex = new RegExp(`^${header}`);
    const blocks: Array<{ title: string; modelRef?: string; content: string }> = [];
    let match: RegExpExecArray | null;

    while ((match = blockRegex.exec(maskedText)) !== null) {
      const segment = originalText.slice(match.index, match.index + match[0].length);
      const headerMatch = segment.match(headerRegex);
      if (!headerMatch) continue;
      blocks.push({
        title: headerMatch[1],
        modelRef: headerMatch[2],
        content: segment.slice(headerMatch[0].length, segment.length - `@end${keyword}`.length)
      });
    }

    return blocks;
  }

  /**
   * Parse @step blocks inside a container block (used by @skill parsing;
   * @prompt keeps its original inline step loop above).
   */
  static parseStepsIn(innerContent: string, parentTitle: string): IziStep[] {
    const steps: IziStep[] = [];
    const stepBlocks = this.extractNamedBlocks(innerContent, this.maskCodeBlocks(innerContent), 'step');

    stepBlocks.forEach((block, idx) => {
      const clean = this.removeCodeBlocks(block.content);
      steps.push({
        number: idx + 1,
        name: block.title,
        title: block.title,
        autoVariable: this.titleToVariable(block.title),
        content: block.content.trim(),
        dependencies: this.extractVariables(clean),
        tools: this.extractTools(clean),
        parent: parentTitle,
        observability: {
          logs: this.extractLogs(clean),
          metrics: this.extractMetrics(clean),
          debug: this.extractDebug(clean)
        },
        modelRef: block.modelRef,
        modelDirective: this.extractModelDirective(block.content)
      });
    });

    return steps;
  }

  /**
   * Parse @skill('Title'[, 'model']) ... @endskill blocks
   */
  static parseSkills(iziText: string, maskedText?: string): IziSkill[] {
    const masked = maskedText ?? this.maskCodeBlocks(iziText);

    return this.extractNamedBlocks(iziText, masked, 'skill').map((block, idx) => {
      const clean = this.removeCodeBlocks(block.content);
      const configMatch = block.content.match(/@config([\s\S]*?)@endconfig/);

      return {
        number: idx + 1,
        name: block.title,
        title: block.title,
        autoVariable: this.titleToVariable(block.title),
        content: block.content.trim(),
        steps: this.parseStepsIn(block.content, block.title),
        dependencies: this.extractVariables(clean),
        tools: this.extractTools(clean),
        includes: this.extractIncludes(clean),
        config: configMatch ? this.parseConfig(configMatch[1]) : undefined,
        modelRef: block.modelRef,
        modelDirective: this.extractModelDirective(block.content)
      };
    });
  }

  /**
   * Parse @agent('Name'[, 'model']) ... @endagent blocks.
   * Agents reference skills via @use('Skill Name') / @use('skill:Name'),
   * prompts via @use('prompt:Name'), and may define skills inline
   * (inline skills are hoisted to the document's skill list too).
   */
  static parseAgents(iziText: string, maskedText?: string): IziAgent[] {
    const masked = maskedText ?? this.maskCodeBlocks(iziText);

    return this.extractNamedBlocks(iziText, masked, 'agent').map((block, idx) => {
      const clean = this.removeCodeBlocks(block.content);
      const uses = this.extractUses(clean);
      const inlineSkills = this.extractNamedBlocks(
        block.content,
        this.maskCodeBlocks(block.content),
        'skill'
      ).map(b => b.title);

      const skills = [...new Set([
        ...uses.filter(u => !u.includes(':')),
        ...uses.filter(u => u.startsWith('skill:')).map(u => u.slice('skill:'.length)),
        ...inlineSkills
      ])];
      const promptRefs = uses
        .filter(u => u.startsWith('prompt:'))
        .map(u => u.slice('prompt:'.length));

      const configMatch = block.content.match(/@config([\s\S]*?)@endconfig/);

      return {
        number: idx + 1,
        name: block.title,
        title: block.title,
        autoVariable: this.titleToVariable(block.title),
        content: block.content.trim(),
        skills,
        promptRefs,
        dependencies: this.extractVariables(clean),
        tools: this.extractTools(clean),
        includes: this.extractIncludes(clean),
        config: configMatch ? this.parseConfig(configMatch[1]) : undefined,
        modelRef: block.modelRef,
        modelDirective: this.extractModelDirective(block.content)
      };
    });
  }

  /**
   * Extract @use('ref') directives.
   * Refs may be namespaced: 'skill:Name', 'prompt:Name'; bare refs mean skills.
   */
  static extractUses(content: string): string[] {
    const matches = content.matchAll(/@use\(['"]([^'"]+)['"]\)/g);
    return [...new Set([...matches].map(m => m[1]))];
  }

  /**
   * Extract variables from content ($variable)
   * Ignores escaped variables ($variable::) and variables inside code blocks
   */
  static extractVariables(content: string): string[] {
    const masked = this.maskCodeBlocks(content);
    const codeRanges = this.getCodeBlockRanges(content);
    
    // Match $variable but not $variable:: on masked content
    const regex = /\$([a-zA-Z_][a-zA-Z0-9_\.]*)(?!::)/g;
    const variables: string[] = [];
    let match;
    
    while ((match = regex.exec(masked)) !== null) {
      // Double-check this match is not in a code block
      if (!this.isInRanges(match.index, codeRanges)) {
        variables.push(match[1].split('.')[0]);
      }
    }
    
    return [...new Set(variables)];
  }

  /**
   * Extract tool calls from content (%tool)
   * Ignores tools inside code blocks
   */
  static extractTools(content: string): string[] {
    const masked = this.maskCodeBlocks(content);
    const codeRanges = this.getCodeBlockRanges(content);
    
    const regex = /%([a-zA-Z_][a-zA-Z0-9_]*)/g;
    const tools: string[] = [];
    let match;
    
    while ((match = regex.exec(masked)) !== null) {
      // Double-check this match is not in a code block
      if (!this.isInRanges(match.index, codeRanges)) {
        tools.push(match[1]);
      }
    }
    
    return [...new Set(tools)];
  }

  /**
   * Extract includes
   */
  static extractIncludes(content: string): string[] {
    const matches = content.matchAll(/@include\(['"]([^'"]+)['"]\)/g);
    return [...matches].map(m => m[1]);
  }

  /**
   * Extract model directive from content (@model('ref'))
   * Returns the first @model() directive found
   */
  static extractModelDirective(content: string): string | undefined {
    const masked = this.maskCodeBlocks(content);
    const match = masked.match(/@model\(['"]([^'"]+)['"]\)/);
    return match ? match[1] : undefined;
  }

  /**
   * Extract all includes with step info
   */
  static extractAllIncludes(iziText: string): IziInclude[] {
    const includes: IziInclude[] = [];
    // Ignore includes inside code blocks
    const text = this.removeCodeBlocks(iziText);
    const matches = text.matchAll(/@include\(['"]([^'\"]+)['"]\)/g);
    
    for (const match of matches) {
      includes.push({
        path: match[1],
        usedInStep: 0
      });
    }
    
    return includes;
  }

  /**
   * Parse config block
   */
  static parseConfig(configContent: string): IziConfig {
    const config: IziConfig = {};
    const lines = configContent.trim().split('\n');
    
    for (const line of lines) {
      const match = line.match(/(\w+):\s*(.+)/);
      if (match) {
        const [, key, value] = match;
        
        if (value.startsWith('[')) {
          config[key] = JSON.parse(value.replace(/'/g, '"'));
        } else if (!isNaN(Number(value))) {
          config[key] = Number(value);
        } else {
          config[key] = value.trim();
        }
      }
    }
    
    return config;
  }

  /**
   * Build complete variable map with availability tracking
   */
  static buildVariableMap(prompts: IziPrompt[]): IziVariable[] {
    const variables: IziVariable[] = [];
    const seen = new Set<string>();

    prompts.forEach((prompt) => {
      if (!seen.has(prompt.autoVariable)) {
        variables.push({
          name: prompt.autoVariable,
          source: 'prompt',
          availableFrom: prompt.number
        });
        seen.add(prompt.autoVariable);
      }

      prompt.steps.forEach(step => {
        if (!seen.has(step.autoVariable)) {
          variables.push({
            name: step.autoVariable,
            source: 'step',
            availableFrom: prompt.number
          });
          seen.add(step.autoVariable);
        }
      });

      prompt.dependencies.forEach(dep => {
        if (!seen.has(dep)) {
          const typeMatch = dep.match(/^(\w+):(\w+)(?::(.+))?$/);
          if (typeMatch) {
            variables.push({
              name: typeMatch[1],
              type: typeMatch[2],
              rules: typeMatch[3]?.split(':'),
              source: 'input',
              availableFrom: 0
            });
          } else {
            variables.push({
              name: dep,
              source: 'auto',
              availableFrom: 0
            });
          }
          seen.add(dep);
        }
      });
    });

    return variables;
  }

  /**
   * Build tool usage map
   */
  static buildToolMap(prompts: IziPrompt[], skills: IziSkill[] = [], agents: IziAgent[] = []): IziTool[] {
    const toolMap = new Map<string, IziTool>();

    // Skills and agents are not part of the numbered prompt flow, so their
    // tool usage is recorded with step 0.
    [...skills, ...agents].forEach(block => {
      block.tools.forEach(toolName => {
        if (!toolMap.has(toolName)) {
          toolMap.set(toolName, { name: toolName, calls: [] });
        }
        toolMap.get(toolName)!.calls.push({ step: 0, params: {}, binding: undefined });
      });
    });

    prompts.forEach(prompt => {
      prompt.tools.forEach(toolName => {
        if (!toolMap.has(toolName)) {
          toolMap.set(toolName, {
            name: toolName,
            calls: []
          });
        }
        
        toolMap.get(toolName)!.calls.push({
          step: prompt.number,
          params: {},
          binding: undefined
        });
      });

      prompt.steps.forEach(step => {
        step.tools.forEach(toolName => {
          if (!toolMap.has(toolName)) {
            toolMap.set(toolName, {
              name: toolName,
              calls: []
            });
          }
          
          toolMap.get(toolName)!.calls.push({
            step: prompt.number,
            params: {},
            binding: undefined
          });
        });
      });
    });

    return Array.from(toolMap.values());
  }

  /**
   * Parse control flow structures
   */
  static parseControlFlow(iziText: string): IziControlFlow[] {
    const controlFlow: IziControlFlow[] = [];
    
    // Ignore directives inside code blocks
    const text = this.removeCodeBlocks(iziText);
    
    const ifRegex = /@if\(([^)]+)\)([\s\S]*?)(?:@else([\s\S]*?))?@endif/g;
    let match;
    
    while ((match = ifRegex.exec(text)) !== null) {
      controlFlow.push({
        type: 'if',
        step: 0,
        condition: match[1],
        branches: {
          if: [],
          else: []
        }
      });
    }

    const foreachRegex = /@foreach\(([^)]+)\)/g;
    while ((match = foreachRegex.exec(text)) !== null) {
      controlFlow.push({
        type: 'foreach',
        step: 0,
        expression: match[1]
      });
    }

    const parallelRegex = /@parallel([\s\S]*?)@endparallel/g;
    while ((match = parallelRegex.exec(text)) !== null) {
      const prompts = [...match[1].matchAll(/@prompt\(['"]([^'\"]+)['"]\)/g)]
        .map(m => m[1]);
      
      controlFlow.push({
        type: 'parallel',
        step: 0,
        prompts
      });
    }

    const tryRegex = /@try([\s\S]*?)@catch/g;
    while ((match = tryRegex.exec(text)) !== null) {
      controlFlow.push({
        type: 'try',
        step: 0
      });
    }

    return controlFlow;
  }

  /**
   * Extract @log directives
   */
  static extractLogs(content: string): string[] {
    const matches = content.matchAll(/@log\(([^)]+)\)/g);
    return [...matches].map(m => m[1]);
  }

  /**
   * Extract @metric directives
   */
  static extractMetrics(content: string): string[] {
    const matches = content.matchAll(/@metric\(([^)]+)\)/g);
    return [...matches].map(m => m[1]);
  }

  /**
   * Extract @debug directives
   */
  static extractDebug(content: string): string[] {
    const matches = content.matchAll(/@debug\(([^)]+)\)/g);
    return [...matches].map(m => m[1]);
  }

  /**
   * Detect complexity level (0-10)
   */
  static detectComplexity(parsed: ParsedIzi): number {
    let level = 0;

    if (parsed.prompts.length > 0) level = Math.max(level, 0);
    if (parsed.prompts.length > 1) level = Math.max(level, 1);
    if (parsed.tools.length > 0) level = Math.max(level, 2);
    if (parsed.controlFlow.length > 0) level = Math.max(level, 3);
    if (parsed.prompts.some(p => p.steps.length > 0)) level = Math.max(level, 4);
    if (parsed.includes.length > 0) level = Math.max(level, 5);
    if (parsed.prompts.some(p => p.config)) level = Math.max(level, 6);
    if (parsed.variables.some(v => v.type)) level = Math.max(level, 7);
    if (parsed.controlFlow.some(cf => cf.type === 'try')) level = Math.max(level, 8);
    if (parsed.controlFlow.some(cf => cf.type === 'parallel')) level = Math.max(level, 9);
    if (parsed.prompts.some(p => 
      p.steps.some(s => 
        s.observability.logs.length > 0 ||
        s.observability.metrics.length > 0 ||
        s.observability.debug.length > 0
      )
    )) level = Math.max(level, 10);

    return level;
  }

  /**
   * Detect which features are used
   */
  static detectFeatures(parsed: ParsedIzi): string[] {
    const features: string[] = [];

    if (parsed.prompts.length > 0) features.push('prompts');
    if (parsed.prompts.length > 1) features.push('multi-step');
    if (parsed.tools.length > 0) features.push('tools');
    if (parsed.controlFlow.some(cf => cf.type === 'if')) features.push('conditionals');
    if (parsed.controlFlow.some(cf => cf.type === 'foreach')) features.push('loops');
    if (parsed.prompts.some(p => p.steps.length > 0)) features.push('steps');
    if (parsed.includes.length > 0) features.push('includes');
    if (parsed.prompts.some(p => p.config)) features.push('config');
    if (parsed.variables.some(v => v.type)) features.push('types');
    if (parsed.controlFlow.some(cf => cf.type === 'try')) features.push('error-handling');
    if (parsed.controlFlow.some(cf => cf.type === 'parallel')) features.push('parallel');
    if (parsed.prompts.some(p => p.steps.some(s =>
      s.observability.logs.length > 0
    ))) features.push('observability');

    if (parsed.skills.length > 0) features.push('skills');
    if (parsed.agents.length > 0) features.push('agents');

    return features;
  }

  /**
   * Generate ASCII dependency tree
   */
  static generateTreeASCII(parsed: ParsedIzi): string {
    let tree = '';
    
    tree += `IZI WORKFLOW (Level ${parsed.metadata.complexity})\n`;
    tree += `Features: ${parsed.metadata.featuresUsed.join(', ')}\n`;
    tree += '='.repeat(50) + '\n\n';

    if (parsed.variables.length > 0) {
      tree += 'VARIABLES:\n';
      parsed.variables.forEach((v, idx) => {
        const isLast = idx === parsed.variables.length - 1;
        const prefix = isLast ? '└─' : '├─';
        const typeInfo = v.type ? ` (${v.type}${v.rules ? ':' + v.rules.join(':') : ''})` : '';
        tree += `${prefix} $${v.name}${typeInfo} [${v.source}]\n`;
      });
      tree += '\n';
    }

    if (parsed.tools.length > 0) {
      tree += 'TOOLS:\n';
      parsed.tools.forEach((tool, idx) => {
        const isLast = idx === parsed.tools.length - 1;
        const prefix = isLast ? '└─' : '├─';
        tree += `${prefix} %${tool.name} (${tool.calls.length} calls)\n`;
      });
      tree += '\n';
    }

    if (parsed.skills.length > 0) {
      tree += 'SKILLS:\n';
      parsed.skills.forEach((skill, idx) => {
        const isLast = idx === parsed.skills.length - 1;
        const prefix = isLast ? '└─' : '├─';
        const toolInfo = skill.tools.length > 0 ? ` tools: ${skill.tools.map(t => `%${t}`).join(', ')}` : '';
        tree += `${prefix} @skill('${skill.name}')${toolInfo}\n`;
      });
      tree += '\n';
    }

    if (parsed.agents.length > 0) {
      tree += 'AGENTS:\n';
      parsed.agents.forEach((agent, idx) => {
        const isLast = idx === parsed.agents.length - 1;
        const prefix = isLast ? '└─' : '├─';
        const model = agent.modelRef || agent.modelDirective;
        tree += `${prefix} @agent('${agent.name}')${model ? ` [${model}]` : ''}\n`;
        const pad = isLast ? '   ' : '│  ';
        if (agent.skills.length > 0) {
          tree += `${pad}Skills: ${agent.skills.join(', ')}\n`;
        }
        if (agent.promptRefs.length > 0) {
          tree += `${pad}Prompts: ${agent.promptRefs.join(', ')}\n`;
        }
        if (agent.tools.length > 0) {
          tree += `${pad}Tools: ${agent.tools.map(t => `%${t}`).join(', ')}\n`;
        }
      });
      tree += '\n';
    }

    tree += 'FLOW:\n';

    parsed.prompts.forEach((prompt, idx) => {
      tree += `\nSTEP ${prompt.number}: @prompt('${prompt.name}')\n`;
      tree += `  Auto-variable: $${prompt.autoVariable}\n`;
      
      if (prompt.dependencies.length > 0) {
        tree += `  Uses: ${prompt.dependencies.map(d => `$${d}`).join(', ')}\n`;
      }
      
      if (prompt.tools.length > 0) {
        tree += `  Tools: ${prompt.tools.map(t => `%${t}`).join(', ')}\n`;
      }

      if (prompt.steps.length > 0) {
        prompt.steps.forEach((step, stepIdx) => {
          const isLastStep = stepIdx === prompt.steps.length - 1;
          const stepPrefix = isLastStep ? '  └─' : '  ├─';
          tree += `${stepPrefix} @step('${step.name}')\n`;
          tree += `     Auto-variable: $${step.autoVariable}\n`;
          
          if (step.dependencies.length > 0) {
            tree += `     Uses: ${step.dependencies.map(d => `$${d}`).join(', ')}\n`;
          }

          if (step.observability.logs.length > 0) {
            tree += `     Logs: ${step.observability.logs.length}\n`;
          }
        });
      }

      if (idx < parsed.prompts.length - 1) {
        tree += '  ↓\n';
      }
    });

    return tree;
  }

  /**
   * Generate JSON dependency tree
   */
  static generateTreeJSON(parsed: ParsedIzi): IziTreeJSON {
    return {
      metadata: parsed.metadata,
      variables: parsed.variables.map(v => ({
        name: v.name,
        type: v.type,
        source: v.source,
        availableFrom: v.availableFrom
      })),
      flow: [
        ...parsed.prompts.flatMap(prompt => [
          {
            step: prompt.number,
            type: 'prompt' as const,
            name: prompt.name,
            autoVariable: prompt.autoVariable,
            dependencies: prompt.dependencies,
            tools: prompt.tools,
            conditional: undefined
          },
          ...prompt.steps.map(step => ({
            step: prompt.number,
            type: 'step' as const,
            name: step.name,
            autoVariable: step.autoVariable,
            dependencies: step.dependencies,
            tools: step.tools,
            conditional: undefined
          }))
        ])
      ],
      tools: parsed.tools.map(tool => ({
        name: tool.name,
        usedInSteps: tool.calls.map(c => c.step)
      })),
      ...(parsed.skills.length > 0 ? {
        skills: parsed.skills.map(skill => ({
          name: skill.name,
          tools: skill.tools,
          stepCount: skill.steps.length
        }))
      } : {}),
      ...(parsed.agents.length > 0 ? {
        agents: parsed.agents.map(agent => ({
          name: agent.name,
          skills: agent.skills,
          tools: agent.tools,
          model: agent.modelRef || agent.modelDirective
        }))
      } : {})
    };
  }

  /**
   * Generate Mermaid flowchart
   */
  static generateTreeMermaid(parsed: ParsedIzi): string {
    let mermaid = 'graph TD\n';
    
    mermaid += '    START([Start Workflow])\n';
    mermaid += `    START -.Level ${parsed.metadata.complexity}.->\n\n`;

    if (parsed.variables.length > 0) {
      mermaid += '    subgraph VARS [Variables]\n';
      parsed.variables.forEach(v => {
        const typeInfo = v.type ? `:${v.type}` : '';
        mermaid += `        VAR_${v.name}[$${v.name}${typeInfo}]\n`;
      });
      mermaid += '    end\n\n';
    }

    if (parsed.tools.length > 0) {
      mermaid += '    subgraph TOOLS [External Tools]\n';
      parsed.tools.forEach(tool => {
        mermaid += `        TOOL_${tool.name}[%${tool.name}]\n`;
      });
      mermaid += '    end\n\n';
    }

    if (parsed.skills.length > 0) {
      mermaid += '    subgraph SKILLS [Skills]\n';
      parsed.skills.forEach(skill => {
        mermaid += `        SKILL_${skill.number}[@skill: ${skill.name}]\n`;
        skill.tools.forEach(tool => {
          mermaid += `        SKILL_${skill.number} -.uses.-> TOOL_${tool}\n`;
        });
      });
      mermaid += '    end\n\n';
    }

    if (parsed.agents.length > 0) {
      mermaid += '    subgraph AGENTS [Agents]\n';
      parsed.agents.forEach(agent => {
        mermaid += `        AGENT_${agent.number}[@agent: ${agent.name}]\n`;
        agent.skills.forEach(skillName => {
          const skill = parsed.skills.find(s => s.title === skillName);
          if (skill) {
            mermaid += `        AGENT_${agent.number} --> SKILL_${skill.number}\n`;
          }
        });
        agent.tools.forEach(tool => {
          mermaid += `        AGENT_${agent.number} -.uses.-> TOOL_${tool}\n`;
        });
      });
      mermaid += '    end\n\n';
    }

    mermaid += '    subgraph FLOW [Execution Flow]\n';
    
    parsed.prompts.forEach((prompt, idx) => {
      const promptId = `P${prompt.number}`;
      mermaid += `        ${promptId}[@prompt: ${prompt.name}]\n`;
      
      prompt.dependencies.forEach(dep => {
        mermaid += `        VAR_${dep} --> ${promptId}\n`;
      });

      prompt.tools.forEach(tool => {
        mermaid += `        ${promptId} -.uses.-> TOOL_${tool}\n`;
      });

      if (prompt.steps.length > 0) {
        mermaid += `        subgraph STEPS_${prompt.number} [Steps]\n`;
        prompt.steps.forEach((step, stepIdx) => {
          const stepId = `S${prompt.number}_${stepIdx + 1}`;
          mermaid += `            ${stepId}[@step: ${step.name}]\n`;
          
          step.dependencies.forEach(dep => {
            mermaid += `            VAR_${dep} --> ${stepId}\n`;
          });

          step.tools.forEach(tool => {
            mermaid += `            ${stepId} -.uses.-> TOOL_${tool}\n`;
          });

          if (stepIdx > 0) {
            const prevStepId = `S${prompt.number}_${stepIdx}`;
            mermaid += `            ${prevStepId} --> ${stepId}\n`;
          }
        });
        mermaid += '        end\n';
      }

      if (idx > 0) {
        const prevPromptId = `P${parsed.prompts[idx - 1].number}`;
        mermaid += `        ${prevPromptId} --> ${promptId}\n`;
      } else {
        mermaid += `        START --> ${promptId}\n`;
      }

      mermaid += `        ${promptId} -.creates.-> VAR_${prompt.autoVariable}\n`;
    });

    mermaid += '    end\n\n';

    if (parsed.controlFlow.length > 0) {
      mermaid += '    subgraph CONTROL [Control Flow]\n';
      parsed.controlFlow.forEach((cf, idx) => {
        const cfId = `CF${idx + 1}`;
        
        if (cf.type === 'if') {
          mermaid += `        ${cfId}{if: ${cf.condition}}\n`;
        } else if (cf.type === 'foreach') {
          mermaid += `        ${cfId}{{foreach: ${cf.expression}}}\n`;
        } else if (cf.type === 'parallel') {
          mermaid += `        ${cfId}[[parallel execution]]\n`;
        } else if (cf.type === 'try') {
          mermaid += `        ${cfId}[/try-catch/]\n`;
        }
      });
      mermaid += '    end\n\n';
    }

    const lastPrompt = parsed.prompts[parsed.prompts.length - 1];
    if (lastPrompt) {
      mermaid += `    P${lastPrompt.number} --> END([End])\n`;
    }

    mermaid += '\n    classDef promptClass fill:#e1f5ff,stroke:#01579b,stroke-width:2px\n';
    mermaid += '    classDef stepClass fill:#f3e5f5,stroke:#4a148c,stroke-width:2px\n';
    mermaid += '    classDef toolClass fill:#fff3e0,stroke:#e65100,stroke-width:2px\n';
    mermaid += '    classDef varClass fill:#e8f5e9,stroke:#1b5e20,stroke-width:2px\n';
    
    parsed.prompts.forEach(p => {
      mermaid += `    class P${p.number} promptClass\n`;
    });
    
    parsed.tools.forEach(t => {
      mermaid += `    class TOOL_${t.name} toolClass\n`;
    });

    parsed.skills.forEach(s => {
      mermaid += `    class SKILL_${s.number} stepClass\n`;
    });

    parsed.agents.forEach(a => {
      mermaid += `    class AGENT_${a.number} promptClass\n`;
    });

    return mermaid;
  }

  /**
   * Generate HTML visualization
   */
  static generateTreeHTML(parsed: ParsedIzi): string {
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>IZI Workflow Visualization</title>
    <script src="https://cdn.jsdelivr.net/npm/mermaid@10/dist/mermaid.min.js"></script>
    <style>
        body {
            font-family: system-ui, -apple-system, sans-serif;
            max-width: 1200px;
            margin: 0 auto;
            padding: 2rem;
            background: #f5f5f5;
        }
        .header {
            background: white;
            padding: 2rem;
            border-radius: 8px;
            margin-bottom: 2rem;
            box-shadow: 0 2px 4px rgba(0,0,0,0.1);
        }
        .level-badge {
            display: inline-block;
            padding: 0.5rem 1rem;
            background: #2196f3;
            color: white;
            border-radius: 20px;
            font-weight: bold;
            margin-bottom: 1rem;
        }
        .features {
            display: flex;
            flex-wrap: wrap;
            gap: 0.5rem;
            margin-top: 1rem;
        }
        .feature-tag {
            padding: 0.25rem 0.75rem;
            background: #e3f2fd;
            color: #1565c0;
            border-radius: 12px;
            font-size: 0.875rem;
        }
        .section {
            background: white;
            padding: 1.5rem;
            border-radius: 8px;
            margin-bottom: 1.5rem;
            box-shadow: 0 2px 4px rgba(0,0,0,0.1);
        }
        .section h2 {
            margin-top: 0;
            color: #333;
            border-bottom: 2px solid #2196f3;
            padding-bottom: 0.5rem;
        }
        .stats {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
            gap: 1rem;
            margin-top: 1rem;
        }
        .stat {
            text-align: center;
            padding: 1rem;
            background: #f5f5f5;
            border-radius: 8px;
        }
        .stat-value {
            font-size: 2rem;
            font-weight: bold;
            color: #2196f3;
        }
        .stat-label {
            color: #666;
            font-size: 0.875rem;
            margin-top: 0.5rem;
        }
        .variable-list, .tool-list {
            list-style: none;
            padding: 0;
        }
        .variable-list li, .tool-list li {
            padding: 0.75rem;
            background: #f9f9f9;
            border-left: 4px solid #4caf50;
            margin-bottom: 0.5rem;
            border-radius: 4px;
        }
        .tool-list li {
            border-left-color: #ff9800;
        }
        .code {
            font-family: 'Monaco', 'Courier New', monospace;
            background: #263238;
            color: #aed581;
            padding: 0.25rem 0.5rem;
            border-radius: 4px;
            font-size: 0.875rem;
        }
        .mermaid {
            background: white;
            padding: 2rem;
            border-radius: 8px;
            box-shadow: 0 2px 4px rgba(0,0,0,0.1);
        }
    </style>
</head>
<body>
    <div class="header">
        <h1>IZI Workflow Analysis</h1>
        <div class="level-badge">Level ${parsed.metadata.complexity}</div>
        <div class="features">
            ${parsed.metadata.featuresUsed.map(f => `<span class="feature-tag">${f}</span>`).join('')}
        </div>
    </div>

    <div class="section">
        <h2>Statistics</h2>
        <div class="stats">
            <div class="stat">
                <div class="stat-value">${parsed.metadata.promptCount}</div>
                <div class="stat-label">Prompts</div>
            </div>
            <div class="stat">
                <div class="stat-value">${parsed.metadata.stepCount}</div>
                <div class="stat-label">Steps</div>
            </div>
            <div class="stat">
                <div class="stat-value">${parsed.tools.length}</div>
                <div class="stat-label">Tools</div>
            </div>
            <div class="stat">
                <div class="stat-value">${parsed.variables.length}</div>
                <div class="stat-label">Variables</div>
            </div>
        </div>
    </div>

    <div class="section">
        <h2>Variables</h2>
        <ul class="variable-list">
            ${parsed.variables.map(v => `
                <li>
                    <span class="code">$${v.name}</span>
                    ${v.type ? `<span class="code">${v.type}</span>` : ''}
                    <span style="color: #666; font-size: 0.875rem;">
                        [${v.source}] available from step ${v.availableFrom}
                    </span>
                </li>
            `).join('')}
        </ul>
    </div>

    <div class="section">
        <h2>Tools</h2>
        <ul class="tool-list">
            ${parsed.tools.map(tool => `
                <li>
                    <span class="code">%${tool.name}</span>
                    <span style="color: #666; font-size: 0.875rem;">
                        ${tool.calls.length} call${tool.calls.length !== 1 ? 's' : ''}
                    </span>
                </li>
            `).join('')}
        </ul>
    </div>

    <div class="section">
        <h2>Flow Diagram</h2>
        <div class="mermaid">
${this.generateTreeMermaid(parsed)}
        </div>
    </div>

    <script>
        mermaid.initialize({ 
            startOnLoad: true,
            theme: 'default',
            flowchart: {
                useMaxWidth: true,
                htmlLabels: true,
                curve: 'basis'
            }
        });
    </script>
</body>
</html>`;

    return html;
  }

  /**
   * Validate izi workflow
   */
  static validate(parsed: ParsedIzi): { valid: boolean; errors: string[]; warnings: string[] } {
    const errors: string[] = [];
    const warnings: string[] = [];

    const definedVars = new Set(parsed.variables.map(v => v.name));
    
    parsed.prompts.forEach(prompt => {
      prompt.dependencies.forEach(dep => {
        if (!definedVars.has(dep) && !dep.includes(':')) {
          warnings.push(`Variable $${dep} used in prompt "${prompt.name}" but not defined`);
        }
      });

      prompt.steps.forEach(step => {
        step.dependencies.forEach(dep => {
          if (!definedVars.has(dep) && !dep.includes(':')) {
            warnings.push(`Variable $${dep} used in step "${step.name}" but not defined`);
          }
        });
      });
    });

    const usedVars = new Set<string>();
    parsed.prompts.forEach(prompt => {
      prompt.dependencies.forEach(dep => usedVars.add(dep));
      prompt.steps.forEach(step => {
        step.dependencies.forEach(dep => usedVars.add(dep));
      });
    });

    parsed.variables.forEach(v => {
      if (v.source !== 'prompt' && v.source !== 'step' && !usedVars.has(v.name)) {
        warnings.push(`Variable $${v.name} is defined but never used`);
      }
    });

    // Skills: duplicate titles are ambiguous for @use() resolution
    const skillTitles = new Map<string, number>();
    parsed.skills.forEach(skill => {
      skillTitles.set(skill.title, (skillTitles.get(skill.title) || 0) + 1);
    });
    skillTitles.forEach((count, title) => {
      if (count > 1) {
        errors.push(`Skill "${title}" is defined ${count} times; titles must be unique`);
      }
    });

    // Agents: warn when an agent has no capabilities at all
    parsed.agents.forEach(agent => {
      if (agent.skills.length === 0 && agent.tools.length === 0 && agent.promptRefs.length === 0) {
        warnings.push(`Agent "${agent.name}" has no skills, tools, or prompts`);
      }
    });

    return {
      valid: errors.length === 0,
      errors,
      warnings
    };
  }

  /**
   * Generate complexity report
   */
  static generateComplexityReport(parsed: ParsedIzi): string {
    let report = 'IZI COMPLEXITY REPORT\n';
    report += '='.repeat(50) + '\n\n';

    report += `Current Level: ${parsed.metadata.complexity}/10\n`;
    report += `Features Used: ${parsed.metadata.featuresUsed.join(', ')}\n\n`;

    const levelDescriptions = [
      'Level 0: Single prompt',
      'Level 1: Multi-step workflow',
      'Level 2: Tool integration',
      'Level 3: Control flow (if/foreach/while)',
      'Level 4: Step organization',
      'Level 5: Template includes',
      'Level 6: Configuration',
      'Level 7: Type validation',
      'Level 8: Error handling',
      'Level 9: Parallel execution',
      'Level 10: Observability'
    ];

    report += 'LEVEL BREAKDOWN:\n';
    levelDescriptions.forEach((desc, idx) => {
      const achieved = idx <= parsed.metadata.complexity;
      const marker = achieved ? '✓' : '○';
      report += `${marker} ${desc}\n`;
    });

    report += '\nSTATISTICS:\n';
    report += `- Prompts: ${parsed.metadata.promptCount}\n`;
    report += `- Steps: ${parsed.metadata.stepCount}\n`;
    report += `- Variables: ${parsed.variables.length}\n`;
    report += `- Tools: ${parsed.tools.length}\n`;
    report += `- Control Flow: ${parsed.controlFlow.length}\n`;

    report += '\nRECOMMENDATIONS:\n';
    
    if (parsed.metadata.complexity === 0) {
      report += '- Consider breaking into multiple prompts for better organization\n';
    }
    
    if (parsed.metadata.complexity >= 1 && parsed.tools.length === 0) {
      report += '- Add tool integration to connect to external services\n';
    }

    if (parsed.metadata.complexity >= 3 && parsed.metadata.stepCount === 0) {
      report += '- Consider using @step for better organization of complex prompts\n';
    }

    if (parsed.metadata.complexity >= 6 && !parsed.variables.some(v => v.type)) {
      report += '- Add type validation for better data quality\n';
    }

    if (parsed.metadata.complexity >= 7 && parsed.controlFlow.every(cf => cf.type !== 'try')) {
      report += '- Add error handling for critical operations\n';
    }

    if (parsed.metadata.complexity >= 8 && parsed.prompts.every(p => 
      p.steps.every(s => s.observability.logs.length === 0)
    )) {
      report += '- Add logging for production monitoring\n';
    }

    return report;
  }
}

export const iziUtils = {
  parseAndVisualize(iziText: string): {
    parsed: ParsedIzi;
    ascii: string;
    json: IziTreeJSON;
    mermaid: string;
    html: string;
    validation: ReturnType<typeof IziParser.validate>;
    report: string;
  } {
    const parsed = IziParser.parse(iziText);
    
    return {
      parsed,
      ascii: IziParser.generateTreeASCII(parsed),
      json: IziParser.generateTreeJSON(parsed),
      mermaid: IziParser.generateTreeMermaid(parsed),
      html: IziParser.generateTreeHTML(parsed),
      validation: IziParser.validate(parsed),
      report: IziParser.generateComplexityReport(parsed)
    };
  },

  compare(izi1: string, izi2: string): {
    complexityChange: number;
    featuresAdded: string[];
    featuresRemoved: string[];
    promptsAdded: number;
    promptsRemoved: number;
  } {
    const parsed1 = IziParser.parse(izi1);
    const parsed2 = IziParser.parse(izi2);

    const features1 = new Set(parsed1.metadata.featuresUsed);
    const features2 = new Set(parsed2.metadata.featuresUsed);

    return {
      complexityChange: parsed2.metadata.complexity - parsed1.metadata.complexity,
      featuresAdded: parsed2.metadata.featuresUsed.filter(f => !features1.has(f)),
      featuresRemoved: parsed1.metadata.featuresUsed.filter(f => !features2.has(f)),
      promptsAdded: parsed2.metadata.promptCount - parsed1.metadata.promptCount,
      promptsRemoved: parsed1.metadata.promptCount - parsed2.metadata.promptCount
    };
  }
};
