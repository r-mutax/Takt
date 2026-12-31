import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertApiKey,
  getPackageVersion,
  loadConfig,
  parseDotEnv,
} from '../src/config.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-config-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('parseDotEnv', () => {
  it('parses KEY=VALUE pairs, ignores comments and blank lines, and strips quotes', () => {
    const input = [
      '# Leading comment',
      '',
      '   # Indented comment',
      'PLAIN=abc123',
      'DOUBLE_QUOTED="hello world"',
      "SINGLE_QUOTED='single value'",
      'WITH_EQUALS=foo=bar=baz',
      '  SPACED_KEY  =  spaced_val  ',
      'INVALID_LINE_WITHOUT_EQUALS',
      '=missing_key',
    ].join('\r\n');

    expect(parseDotEnv(input)).toEqual({
      PLAIN: 'abc123',
      DOUBLE_QUOTED: 'hello world',
      SINGLE_QUOTED: 'single value',
      WITH_EQUALS: 'foo=bar=baz',
      SPACED_KEY: 'spaced_val',
    });
  });

  it('handles empty string and preserves mismatched quotes', () => {
    expect(parseDotEnv('')).toEqual({});
    expect(parseDotEnv('MISMATCH="abc\'')).toEqual({ MISMATCH: '"abc\'' });
  });
});

describe('loadConfig', () => {
  it('returns default values when no flags, env vars, or .env file exist', () => {
    const dir = createTempDir();
    const config = loadConfig([], {}, dir);

    expect(config).toEqual({
      apiKey: '',
      model: 'gemini-2.5-flash',
      maxSteps: 10,
      tokenBudget: 50000,
      maxOutputChars: 8000,
      workspaceRoot: path.resolve(dir),
      autoApprove: false,
      mode: 'default',
      preset: 'default',
      noContext: false,
      webSearch: false,
      webFetch: false,
      showHelp: false,
      noColor: false,
      showVersion: false,
    });
    expect(config.prompt).toBeUndefined();
    expect(config.resume).toBeUndefined();
  });

  it('loads values from .env file in cwd', () => {
    const dir = createTempDir();
    fs.writeFileSync(
      path.join(dir, '.env'),
      'GEMINI_API_KEY="dotenv-key"\nTAKT_MODEL=gemini-2.5-pro\n',
      'utf8',
    );

    const config = loadConfig([], {}, dir);

    expect(config.apiKey).toBe('dotenv-key');
    expect(config.model).toBe('gemini-2.5-pro');
  });

  it('enforces precedence: CLI > process env > .env > defaults', () => {
    const dir = createTempDir();
    fs.writeFileSync(
      path.join(dir, '.env'),
      'GEMINI_API_KEY=dotenv-key\nTAKT_MODEL=dotenv-model\n',
      'utf8',
    );

    const env: NodeJS.ProcessEnv = {
      GEMINI_API_KEY: 'env-key',
      TAKT_MODEL: 'env-model',
    };

    const configFromEnv = loadConfig([], env, dir);
    expect(configFromEnv.apiKey).toBe('env-key');
    expect(configFromEnv.model).toBe('env-model');

    const configFromCli = loadConfig(['--model', 'cli-model'], env, dir);
    expect(configFromCli.apiKey).toBe('env-key');
    expect(configFromCli.model).toBe('cli-model');
  });

  it('parses all supported CLI flags (short, long, and = forms)', () => {
    const dir = createTempDir();
    const config = loadConfig(
      [
        '-h',
        '-m',
        'gemini-2.5-flash',
        '-p',
        'explain src/types.ts',
        '--max-steps',
        '25',
        '--token-budget=120000',
        '--max-output-chars',
        '4096',
        '-y',
      ],
      {},
      dir,
    );

    expect(config.showHelp).toBe(true);
    expect(config.model).toBe('gemini-2.5-flash');
    expect(config.prompt).toBe('explain src/types.ts');
    expect(config.maxSteps).toBe(25);
    expect(config.tokenBudget).toBe(120000);
    expect(config.maxOutputChars).toBe(4096);
    expect(config.autoApprove).toBe(true);
  });

  it('parses long boolean flags --help and --yes and allows empty apiKey when showHelp is true', () => {
    const dir = createTempDir();
    const config = loadConfig(['--help', '--yes', '--prompt=hello'], {}, dir);

    expect(config.showHelp).toBe(true);
    expect(config.autoApprove).toBe(true);
    expect(config.prompt).toBe('hello');
    expect(config.apiKey).toBe('');
  });

  it('parses --no-color, -v, and --version flags', () => {
    const dir = createTempDir();

    const shortVersion = loadConfig(['-v'], {}, dir);
    expect(shortVersion.showVersion).toBe(true);
    expect(shortVersion.noColor).toBe(false);

    const longFlags = loadConfig(['--version', '--no-color'], {}, dir);
    expect(longFlags.showVersion).toBe(true);
    expect(longFlags.noColor).toBe(true);
  });

  it('throws clear errors on invalid numeric flags or missing flag values', () => {
    const dir = createTempDir();

    expect(() => loadConfig(['--max-steps', '0'], {}, dir)).toThrow(/max-steps/i);
    expect(() => loadConfig(['--max-steps', '-5'], {}, dir)).toThrow(/max-steps/i);
    expect(() => loadConfig(['--token-budget', 'abc'], {}, dir)).toThrow(/token-budget/i);
    expect(() => loadConfig(['--max-output-chars=1.5'], {}, dir)).toThrow(
      /max-output-chars/i,
    );
    expect(() => loadConfig(['--model'], {}, dir)).toThrow(/Missing value/i);
    expect(() => loadConfig(['--model='], {}, dir)).toThrow(/--model/i);
    expect(() => loadConfig(['-m', '   '], {}, dir)).toThrow(/-m/i);
    expect(() => loadConfig(['-p'], {}, dir)).toThrow(/Missing value/i);
    expect(() => loadConfig(['--unknown'], {}, dir)).toThrow(/Unknown flag/i);
    expect(() => loadConfig(['unexpected-arg'], {}, dir)).toThrow(/Unexpected argument/i);
  });

  it('parses --mode and --mode= with valid execution modes and defaults to default', () => {
    const dir = createTempDir();

    expect(loadConfig([], {}, dir).mode).toBe('default');
    expect(loadConfig(['--mode', 'readonly'], {}, dir).mode).toBe('readonly');
    expect(loadConfig(['--mode=no-exec'], {}, dir).mode).toBe('no-exec');
    expect(loadConfig(['--mode', 'readonly', '--mode', 'default'], {}, dir).mode).toBe(
      'default',
    );
  });

  it('throws clear errors on invalid or missing --mode values', () => {
    const dir = createTempDir();

    expect(() => loadConfig(['--mode'], {}, dir)).toThrow(/Missing value/i);
    expect(() => loadConfig(['--mode', 'unsafe'], {}, dir)).toThrow(
      /default, no-exec, readonly/,
    );
    expect(() => loadConfig(['--mode='], {}, dir)).toThrow(/--mode/);
    expect(() => loadConfig(['--mode', '   '], {}, dir)).toThrow(/--mode/);
  });

  it('parses --preset, --preset=, TAKT_PRESET precedence, and --no-context', () => {
    const dir = createTempDir();
    fs.writeFileSync(
      path.join(dir, '.env'),
      'TAKT_PRESET=explain\n',
      'utf8',
    );

    expect(loadConfig([], {}, dir).preset).toBe('explain');
    expect(loadConfig([], { TAKT_PRESET: 'review' }, dir).preset).toBe('review');
    expect(loadConfig([], { TAKT_PRESET: '   ' }, dir).preset).toBe('default');
    expect(
      loadConfig(['--preset', 'custom'], { TAKT_PRESET: 'review' }, dir).preset,
    ).toBe('custom');
    expect(loadConfig(['--preset=review'], {}, dir).preset).toBe('review');

    expect(loadConfig([], {}, dir).noContext).toBe(false);
    expect(loadConfig(['--no-context'], {}, dir).noContext).toBe(true);
    expect(loadConfig([], {}, dir).webSearch).toBe(false);
    expect(loadConfig(['--web-search'], {}, dir).webSearch).toBe(true);
    expect(loadConfig([], {}, dir).webFetch).toBe(false);
    expect(loadConfig(['--web-fetch'], {}, dir).webFetch).toBe(true);
  });

  it('throws clear errors on invalid or missing --preset values', () => {
    const dir = createTempDir();

    expect(() => loadConfig(['--preset'], {}, dir)).toThrow(/Missing value/i);
    expect(() => loadConfig(['--preset='], {}, dir)).toThrow(/--preset/);
    expect(() => loadConfig(['--preset', '   '], {}, dir)).toThrow(/--preset/);
  });

  it('parses --resume and --resume= and defaults to undefined', () => {
    const dir = createTempDir();

    expect(loadConfig([], {}, dir).resume).toBeUndefined();
    expect(loadConfig(['--resume', 'latest'], {}, dir).resume).toBe('latest');
    expect(loadConfig(['--resume=my-session'], {}, dir).resume).toBe('my-session');
    expect(loadConfig(['--resume', '  trimmed-name  '], {}, dir).resume).toBe(
      'trimmed-name',
    );
  });

  it('throws clear errors on missing, empty, or whitespace-only --resume values', () => {
    const dir = createTempDir();

    expect(() => loadConfig(['--resume'], {}, dir)).toThrow(/Missing value/i);
    expect(() => loadConfig(['--resume', ''], {}, dir)).toThrow(/--resume/);
    expect(() => loadConfig(['--resume='], {}, dir)).toThrow(/--resume/);
    expect(() => loadConfig(['--resume', '   '], {}, dir)).toThrow(/--resume/);
    expect(() => loadConfig(['--resume=   '], {}, dir)).toThrow(/--resume/);
  });
});

describe('assertApiKey', () => {
  it('throws when apiKey is empty or whitespace, and passes when set', () => {
    const dir = createTempDir();
    const emptyConfig = loadConfig([], {}, dir);
    expect(() => assertApiKey(emptyConfig)).toThrow(/GEMINI_API_KEY/);

    const whitespaceConfig = loadConfig([], { GEMINI_API_KEY: '   ' }, dir);
    expect(() => assertApiKey(whitespaceConfig)).toThrow(/GEMINI_API_KEY/);

    const validConfig = loadConfig([], { GEMINI_API_KEY: 'test-key' }, dir);
    expect(() => assertApiKey(validConfig)).not.toThrow();
  });
});

describe('getPackageVersion', () => {
  it('resolves the package version string from package.json', () => {
    expect(getPackageVersion()).toBe('0.1.0');
  });
});
