import { getLlmSettings } from '../utils/config';
import { assistAvailable, IZI_CHEAT_SHEET } from '../utils/llm';

describe('assist LLM settings', () => {
  const savedEnv = { ...process.env };
  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('defaults to anthropic / claude-opus-5', () => {
    delete process.env.IZI_LLM_PROVIDER;
    delete process.env.IZI_LLM_MODEL;
    const s = getLlmSettings();
    expect(s.provider).toBe('anthropic');
    expect(s.model).toBe('claude-opus-5');
  });

  it('resolves kimi provider defaults (Moonshot base URL + env key)', () => {
    process.env.IZI_LLM_PROVIDER = 'kimi';
    process.env.MOONSHOT_API_KEY = 'sk-test';
    const s = getLlmSettings();
    expect(s.model).toBe('kimi-latest');
    expect(s.baseUrl).toBe('https://api.moonshot.ai/v1');
    expect(s.apiKey).toBe('sk-test');
    expect(assistAvailable(s)).toBe(true);
  });

  it('env overrides win for model and base URL', () => {
    process.env.IZI_LLM_PROVIDER = 'custom';
    process.env.IZI_LLM_MODEL = 'my-model';
    process.env.IZI_LLM_BASE_URL = 'https://llm.internal/v1';
    process.env.IZI_LLM_API_KEY = 'k';
    const s = getLlmSettings();
    expect(s.model).toBe('my-model');
    expect(s.baseUrl).toBe('https://llm.internal/v1');
  });

  it('assist is unavailable for OpenAI-compatible providers without a key', () => {
    process.env.IZI_LLM_PROVIDER = 'openai';
    delete process.env.OPENAI_API_KEY;
    expect(assistAvailable(getLlmSettings())).toBe(false);
  });

  it('cheat sheet covers the core v1.0 surface', () => {
    for (const token of ['@prompt', '@agent', '@skill', '@run', '@ask', '@config', '%tool']) {
      expect(IZI_CHEAT_SHEET).toContain(token);
    }
  });
});
