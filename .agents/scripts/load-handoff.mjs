#!/usr/bin/env node
/**
 * Antigravity SessionStart hook that loads today's (or yesterday's) session
 * handoff log from logs/YYYY-MM-DD.md.
 * Fail-open: outputs `{}` and exits 0 on missing files or errors.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_CONTENT_CHARS = 4000;
const TRUNCATION_NOTICE = '...[truncated earlier entries]\n\n';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

function resolveWorkspaceRoot(payload) {
  const firstWorkspace = payload?.workspacePaths?.[0];
  if (typeof firstWorkspace === 'string' && firstWorkspace.trim()) {
    return firstWorkspace;
  }
  if (typeof payload?.cwd === 'string' && payload.cwd.trim()) {
    return payload.cwd;
  }
  return path.resolve(import.meta.dirname, '..', '..');
}

function parseLocalDateOverride(value) {
  if (!value) {
    return null;
  }
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(year, month - 1, day);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return null;
  }
  return parsed;
}

function formatLocalDate(date) {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getCandidateDates() {
  const overrideRaw = process.env.TAKT_HANDOFF_DATE;
  const today = overrideRaw ? parseLocalDateOverride(overrideRaw) : new Date();
  if (!today) {
    return [];
  }
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  return [formatLocalDate(today), formatLocalDate(yesterday)];
}

function capContentTail(content) {
  if (content.length <= MAX_CONTENT_CHARS) {
    return content;
  }
  const tailBudget = MAX_CONTENT_CHARS - TRUNCATION_NOTICE.length;
  let tail = content.slice(-tailBudget);
  const firstNewline = tail.indexOf('\n');
  if (firstNewline !== -1 && firstNewline < 200) {
    tail = tail.slice(firstNewline + 1);
  }
  return `${TRUNCATION_NOTICE}${tail}`;
}

async function readNonEmptyFile(filePath) {
  try {
    const content = await fs.readFile(filePath, 'utf8');
    if (content.trim().length === 0) {
      return null;
    }
    return content;
  } catch {
    return null;
  }
}

async function main() {
  const raw = await readStdin();
  let payload = {};
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch {
      process.stdout.write('{}');
      return;
    }
  }

  const workspaceRoot = resolveWorkspaceRoot(payload);
  const dates = getCandidateDates();

  for (const dateStr of dates) {
    const relPath = `logs/${dateStr}.md`;
    const fullPath = path.join(workspaceRoot, 'logs', `${dateStr}.md`);
    const content = await readNonEmptyFile(fullPath);
    if (content !== null) {
      const capped = capContentTail(content);
      process.stdout.write(
        JSON.stringify({
          injectSteps: [
            {
              systemMessage: {
                systemMessage: `Loaded session handoff from ${relPath}:\n\n${capped}`,
              },
            },
          ],
        })
      );
      return;
    }
  }

  process.stdout.write('{}');
}

main().catch(() => {
  process.stdout.write('{}');
});
