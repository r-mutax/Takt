#!/usr/bin/env node
/**
 * Deterministic PreToolUse guardrail hook for Antigravity.
 * Blocks accidental reads or shell inspection of real `.env` files or GEMINI_API_KEY.
 * Allows `.env.example` and `.env.sample`.
 */
import path from 'node:path';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

function isSecretEnvPath(filePath) {
  if (typeof filePath !== 'string' || !filePath) return false;
  const base = path.basename(filePath).toLowerCase();
  if (base === '.env.example' || base === '.env.sample') return false;
  return base === '.env' || base.startsWith('.env.');
}

function accessesSecretInCommand(commandLine) {
  if (typeof commandLine !== 'string' || !commandLine) return false;
  // Ignore harmless mentions of .env.example / .env.sample
  const sanitized = commandLine.replace(/\.env\.(example|sample)\b/gi, '');
  // Detect accessing .env files or dumping GEMINI_API_KEY
  if (/(^|[\s"'\\/`])\.env(\.[a-z0-9_-]+)?($|[\s"'|;&])/i.test(sanitized)) {
    return true;
  }
  if (/(\$|%|env:)GEMINI_API_KEY\b/i.test(sanitized)) {
    return true;
  }
  return false;
}

async function main() {
  const raw = await readStdin();
  if (!raw) {
    process.stdout.write(JSON.stringify({ decision: 'allow' }));
    return;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    process.stdout.write(JSON.stringify({ decision: 'allow' }));
    return;
  }

  const toolName = payload?.toolCall?.name ?? '';
  const args = payload?.toolCall?.args ?? {};

  if (toolName === 'read_file' || toolName === 'view_file') {
    const target = args.Path ?? args.path ?? args.AbsolutePath ?? '';
    if (isSecretEnvPath(target)) {
      process.stdout.write(
        JSON.stringify({
          decision: 'deny',
          reason:
            'Blocked by secret-guard hook: reading .env files is forbidden. Refer to .env.example instead.',
        })
      );
      return;
    }
  }

  if (toolName === 'run_command') {
    const cmd = args.CommandLine ?? args.command ?? '';
    if (accessesSecretInCommand(cmd)) {
      process.stdout.write(
        JSON.stringify({
          decision: 'deny',
          reason:
            'Blocked by secret-guard hook: inspecting .env or GEMINI_API_KEY via shell is forbidden.',
        })
      );
      return;
    }
  }

  process.stdout.write(JSON.stringify({ decision: 'allow' }));
}

main().catch(() => {
  process.stdout.write(JSON.stringify({ decision: 'allow' }));
});
