import Conf from 'conf';
import { URLS } from './constants';

const config = new Conf({
  projectName: 'izi',
});

export const setToken = (token: string): void => {
  config.set('apiToken', token);
};

export const getToken = (): string | undefined => {
  // Check environment variable first
  return process.env.GITIZI_API_TOKEN || (config.get('apiToken') as string | undefined);
};

export const setUsername = (username: string): void => {
  config.set('username', username);
};

export const getUsername = (): string | undefined => {
  return config.get('username') as string | undefined;
};

export const getApiUrl = (): string => {
  // Check environment variable first
  return process.env.GITIZI_API_URL || (config.get('apiUrl') as string) || URLS.BASE_URL;
};

export const setApiUrl = (url: string): void => {
  config.set('apiUrl', url);
};

export const clearConfig = (): void => {
  config.delete('apiToken');
  config.delete('username');
};

// ---------------------------------------------------------------------------
// LLM assist settings (used by `izi assist` and `--assist` on compile/validate)
// ---------------------------------------------------------------------------

export type LlmProvider = 'anthropic' | 'openai' | 'kimi' | 'custom';

export const LLM_PROVIDERS: LlmProvider[] = ['anthropic', 'openai', 'kimi', 'custom'];

const DEFAULT_MODELS: Record<LlmProvider, string> = {
  anthropic: 'claude-opus-5',
  openai: 'gpt-5-mini',
  kimi: 'kimi-latest',
  custom: '',
};

const DEFAULT_BASE_URLS: Partial<Record<LlmProvider, string>> = {
  openai: 'https://api.openai.com/v1',
  kimi: 'https://api.moonshot.ai/v1',
};

const API_KEY_ENV_VARS: Record<LlmProvider, string[]> = {
  anthropic: ['ANTHROPIC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  kimi: ['MOONSHOT_API_KEY', 'KIMI_API_KEY'],
  custom: ['IZI_LLM_API_KEY'],
};

export interface LlmSettings {
  provider: LlmProvider;
  model: string;
  /** undefined = rely on the provider SDK's own env resolution (anthropic). */
  apiKey?: string;
  /** OpenAI-compatible base URL (openai/kimi/custom). */
  baseUrl?: string;
}

export const setLlmProvider = (provider: string): void => {
  config.set('llmProvider', provider);
};
export const setLlmModel = (model: string): void => {
  config.set('llmModel', model);
};
export const setLlmApiKey = (key: string): void => {
  config.set('llmApiKey', key);
};
export const setLlmBaseUrl = (url: string): void => {
  config.set('llmBaseUrl', url);
};

export const getLlmSettings = (): LlmSettings => {
  const provider =
    (process.env.IZI_LLM_PROVIDER as LlmProvider | undefined) ??
    (config.get('llmProvider') as LlmProvider | undefined) ??
    'anthropic';
  const model =
    process.env.IZI_LLM_MODEL ??
    (config.get('llmModel') as string | undefined) ??
    DEFAULT_MODELS[provider] ??
    DEFAULT_MODELS.anthropic;
  const envKey = API_KEY_ENV_VARS[provider]?.map((v) => process.env[v]).find(Boolean);
  const apiKey = (config.get('llmApiKey') as string | undefined) ?? envKey;
  const baseUrl =
    process.env.IZI_LLM_BASE_URL ??
    (config.get('llmBaseUrl') as string | undefined) ??
    DEFAULT_BASE_URLS[provider];
  return { provider, model, apiKey, baseUrl };
};

export default config;
