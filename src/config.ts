import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { ExecutionMode, TaktConfig } from './types.js';

const DEFAULT_MODEL = 'gemini-2.5-flash';
const DEFAULT_MAX_STEPS = 10;
const DEFAULT_TOKEN_BUDGET = 50000;
const DEFAULT_MAX_OUTPUT_CHARS = 8000;
const DEFAULT_MODE: ExecutionMode = 'default';
const DEFAULT_PRESET = 'default';
const VALID_EXECUTION_MODES: readonly ExecutionMode[] = [
  'default',
  'no-exec',
  'readonly',
];

/**
 * Parse the contents of a `.env` file into key-value pairs.
 * Ignores blank lines and `#` comments, and strips optional matching quotes.
 */
export function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      continue;
    }

    const eqIndex = rawLine.indexOf('=');
    if (eqIndex === -1) {
      continue;
    }

    const key = rawLine.slice(0, eqIndex).trim();
    if (key === '') {
      continue;
    }

    let value = rawLine.slice(eqIndex + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }

    result[key] = value;
  }

  return result;
}

function readDotEnvFile(cwd: string): Record<string, string> {
  const envPath = path.join(cwd, '.env');
  if (!fs.existsSync(envPath)) {
    return {};
  }
  const content = fs.readFileSync(envPath, 'utf8');
  return parseDotEnv(content);
}

function parsePositiveInt(raw: string, flagName: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid value for ${flagName}: "${raw}". Expected a positive integer.`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid value for ${flagName}: "${raw}". Expected a positive integer.`);
  }
  return parsed;
}

function parseNonEmptyString(raw: string, flagName: string): string {
  const trimmed = raw.trim();
  if (trimmed === '') {
    throw new Error(`Invalid value for ${flagName}: expected a non-empty value.`);
  }
  return trimmed;
}

function parseExecutionMode(raw: string, flagName: string): ExecutionMode {
  const trimmed = raw.trim();
  if (trimmed === 'default' || trimmed === 'no-exec' || trimmed === 'readonly') {
    return trimmed;
  }
  throw new Error(
    `Invalid value for ${flagName}: "${raw}". Expected one of: ${VALID_EXECUTION_MODES.join(', ')}.`,
  );
}

function readFlagValue(argv: string[], index: number, flagName: string): string {
  const nextIndex = index + 1;
  if (nextIndex >= argv.length) {
    throw new Error(`Missing value for flag ${flagName}.`);
  }
  return argv[nextIndex];
}

/**
 * Load configuration with precedence: CLI flags > process env > `.env` file > defaults.
 */
export function loadConfig(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): TaktConfig {
  const workspaceRoot = path.resolve(cwd);
  const dotEnv = readDotEnvFile(workspaceRoot);

  const getEnvValue = (key: string): string | undefined => {
    const processValue = env[key];
    if (processValue !== undefined) {
      return processValue;
    }
    return dotEnv[key];
  };

  const apiKey = getEnvValue('GEMINI_API_KEY') ?? '';
  let model = getEnvValue('TAKT_MODEL') || DEFAULT_MODEL;
  let maxSteps = DEFAULT_MAX_STEPS;
  let tokenBudget = DEFAULT_TOKEN_BUDGET;
  let maxOutputChars = DEFAULT_MAX_OUTPUT_CHARS;
  let autoApprove = false;
  let mode: ExecutionMode = DEFAULT_MODE;
  let preset = getEnvValue('TAKT_PRESET')?.trim() || DEFAULT_PRESET;
  let noContext = false;
  let webSearch = false;
  let webFetch = false;
  let showHelp = false;
  let noColor = false;
  let showVersion = false;
  let prompt: string | undefined;
  let resume: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '-h' || arg === '--help') {
      showHelp = true;
      continue;
    }

    if (arg === '-v' || arg === '--version') {
      showVersion = true;
      continue;
    }

    if (arg === '--no-color') {
      noColor = true;
      continue;
    }

    if (arg === '-y' || arg === '--yes') {
      autoApprove = true;
      continue;
    }

    if (arg === '-m' || arg === '--model') {
      model = parseNonEmptyString(readFlagValue(argv, i, arg), arg);
      i++;
      continue;
    }

    if (arg.startsWith('--model=')) {
      model = parseNonEmptyString(arg.slice('--model='.length), '--model');
      continue;
    }

    if (arg === '-p' || arg === '--prompt') {
      prompt = readFlagValue(argv, i, arg);
      i++;
      continue;
    }

    if (arg.startsWith('--prompt=')) {
      prompt = arg.slice('--prompt='.length);
      continue;
    }

    if (arg === '--max-steps') {
      maxSteps = parsePositiveInt(readFlagValue(argv, i, arg), arg);
      i++;
      continue;
    }

    if (arg.startsWith('--max-steps=')) {
      maxSteps = parsePositiveInt(arg.slice('--max-steps='.length), '--max-steps');
      continue;
    }

    if (arg === '--token-budget') {
      tokenBudget = parsePositiveInt(readFlagValue(argv, i, arg), arg);
      i++;
      continue;
    }

    if (arg.startsWith('--token-budget=')) {
      tokenBudget = parsePositiveInt(arg.slice('--token-budget='.length), '--token-budget');
      continue;
    }

    if (arg === '--max-output-chars') {
      maxOutputChars = parsePositiveInt(readFlagValue(argv, i, arg), arg);
      i++;
      continue;
    }

    if (arg.startsWith('--max-output-chars=')) {
      maxOutputChars = parsePositiveInt(
        arg.slice('--max-output-chars='.length),
        '--max-output-chars',
      );
      continue;
    }

    if (arg === '--mode') {
      mode = parseExecutionMode(readFlagValue(argv, i, arg), arg);
      i++;
      continue;
    }

    if (arg.startsWith('--mode=')) {
      mode = parseExecutionMode(arg.slice('--mode='.length), '--mode');
      continue;
    }

    if (arg === '--preset') {
      preset = parseNonEmptyString(readFlagValue(argv, i, arg), arg);
      i++;
      continue;
    }

    if (arg.startsWith('--preset=')) {
      preset = parseNonEmptyString(arg.slice('--preset='.length), '--preset');
      continue;
    }

    if (arg === '--no-context') {
      noContext = true;
      continue;
    }

    if (arg === '--web-search') {
      webSearch = true;
      continue;
    }

    if (arg === '--web-fetch') {
      webFetch = true;
      continue;
    }

    if (arg === '--resume') {
      resume = parseNonEmptyString(readFlagValue(argv, i, arg), arg);
      i++;
      continue;
    }

    if (arg.startsWith('--resume=')) {
      resume = parseNonEmptyString(arg.slice('--resume='.length), '--resume');
      continue;
    }

    if (arg.startsWith('-')) {
      throw new Error(`Unknown flag: ${arg}`);
    }

    throw new Error(
      `Unexpected argument: "${arg}". Use -p/--prompt to pass a prompt.`,
    );
  }

  const config: TaktConfig = {
    apiKey,
    model,
    maxSteps,
    tokenBudget,
    maxOutputChars,
    workspaceRoot,
    autoApprove,
    mode,
    preset,
    noContext,
    webSearch,
    webFetch,
    showHelp,
    noColor,
    showVersion,
  };

  if (prompt !== undefined) {
    config.prompt = prompt;
  }

  if (resume !== undefined) {
    config.resume = resume;
  }

  return config;
}

/**
 * Validate that an API key is configured before making LLM calls.
 */
export function assertApiKey(config: TaktConfig): void {
  if (!config.apiKey || config.apiKey.trim() === '') {
    throw new Error(
      'Missing GEMINI_API_KEY. Set GEMINI_API_KEY in your environment or .env file.',
    );
  }
}

/**
 * Resolve package version from `package.json`, falling back safely on error.
 */
export function getPackageVersion(): string {
  try {
    const require = createRequire(import.meta.url);
    const pkg: unknown = require('../package.json');
    if (
      typeof pkg === 'object' &&
      pkg !== null &&
      'version' in pkg &&
      typeof pkg.version === 'string' &&
      pkg.version.trim() !== ''
    ) {
      return pkg.version;
    }
    return '0.0.0';
  } catch {
    return '0.0.0';
  }
}
