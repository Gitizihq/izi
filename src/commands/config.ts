import chalk from 'chalk';
import {
  getApiUrl,
  setApiUrl,
  getUsername,
  getToken,
  getLlmSettings,
  setLlmProvider,
  setLlmModel,
  setLlmApiKey,
  setLlmBaseUrl,
  LLM_PROVIDERS,
} from '../utils/config';

const SETTABLE_KEYS = 'api-url, llm-provider, llm-model, llm-api-key, llm-base-url';
const READABLE_KEYS = `${SETTABLE_KEYS}, username, token`;

export async function configCommand(
  action: string,
  key?: string,
  value?: string
): Promise<void> {
  try {
    switch (action.toLowerCase()) {
      case 'get':
        if (!key) {
          console.error(chalk.red('Error: Key is required for "get" action'));
          console.log(chalk.dim('Usage: izi config get <key>'));
          process.exit(1);
        }
        handleGet(key);
        break;

      case 'set':
        if (!key || !value) {
          console.error(chalk.red('Error: Key and value are required for "set" action'));
          console.log(chalk.dim('Usage: izi config set <key> <value>'));
          process.exit(1);
        }
        handleSet(key, value);
        break;

      case 'list':
        handleList();
        break;

      default:
        console.error(chalk.red(`Error: Unknown action "${action}"`));
        console.log(chalk.dim('Available actions: get, set, list'));
        process.exit(1);
    }
  } catch (error: any) {
    console.error(chalk.red(`Error: ${error.message}`));
    process.exit(1);
  }
}

const mask = (secret?: string): string =>
  secret ? `${secret.substring(0, 10)}...` : chalk.dim('(not set)');

function handleGet(key: string): void {
  const normalizedKey = key.toLowerCase().replace(/-/g, '');
  const llm = getLlmSettings();

  switch (normalizedKey) {
    case 'apiurl':
    case 'url':
      console.log(getApiUrl());
      break;

    case 'username':
      console.log(getUsername() ?? chalk.dim('(not set)'));
      break;

    case 'token':
      console.log(mask(getToken()));
      break;

    case 'llmprovider':
      console.log(llm.provider);
      break;

    case 'llmmodel':
      console.log(llm.model);
      break;

    case 'llmapikey':
      console.log(mask(llm.apiKey));
      break;

    case 'llmbaseurl':
      console.log(llm.baseUrl ?? chalk.dim('(not set)'));
      break;

    default:
      console.error(chalk.red(`Error: Unknown config key "${key}"`));
      console.log(chalk.dim(`Available keys: ${READABLE_KEYS}`));
      process.exit(1);
  }
}

function handleSet(key: string, value: string): void {
  const normalizedKey = key.toLowerCase().replace(/-/g, '');

  switch (normalizedKey) {
    case 'apiurl':
    case 'url':
      setApiUrl(value);
      console.log(chalk.green(`✓ API URL set to: ${value}`));
      break;

    case 'llmprovider': {
      const provider = value.toLowerCase();
      if (!(LLM_PROVIDERS as string[]).includes(provider)) {
        console.error(chalk.red(`Error: Unknown provider "${value}"`));
        console.log(chalk.dim(`Available providers: ${LLM_PROVIDERS.join(', ')}`));
        process.exit(1);
      }
      setLlmProvider(provider);
      console.log(chalk.green(`✓ Assist LLM provider set to: ${provider}`));
      break;
    }

    case 'llmmodel':
      setLlmModel(value);
      console.log(chalk.green(`✓ Assist LLM model set to: ${value}`));
      break;

    case 'llmapikey':
      setLlmApiKey(value);
      console.log(chalk.green('✓ Assist LLM API key stored'));
      break;

    case 'llmbaseurl':
      setLlmBaseUrl(value);
      console.log(chalk.green(`✓ Assist LLM base URL set to: ${value}`));
      break;

    default:
      console.error(chalk.red(`Error: Cannot set "${key}"`));
      console.log(chalk.dim(`Settable keys: ${SETTABLE_KEYS}`));
      console.log(chalk.dim('Use "izi auth" to set registry credentials'));
      process.exit(1);
  }
}

function handleList(): void {
  console.log(chalk.bold.cyan('\n⚙️  Configuration:\n'));

  console.log(chalk.white(`  API URL: ${getApiUrl()}`));
  console.log(chalk.white(`  Username: ${getUsername() || chalk.dim('(not set)')}`));
  console.log(chalk.white(`  Token: ${mask(getToken())}`));

  const llm = getLlmSettings();
  console.log(chalk.bold.cyan('\n🤖 Assist LLM (izi assist / --assist):\n'));
  console.log(chalk.white(`  llm-provider: ${llm.provider}`));
  console.log(chalk.white(`  llm-model: ${llm.model}`));
  console.log(chalk.white(`  llm-api-key: ${mask(llm.apiKey)}`));
  console.log(chalk.white(`  llm-base-url: ${llm.baseUrl ?? chalk.dim('(provider default)')}`));

  console.log(chalk.dim('\n💡 Use "izi config get <key>" to view a specific setting'));
  console.log(chalk.dim('💡 Use "izi config set <key> <value>" to change a setting'));
}
