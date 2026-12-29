#!/usr/bin/env node
/**
 * Antigravity SessionStart hook for Takt's learnings inbox.
 * Reminds the session when docs/learnings-inbox.md has more than 5 active items.
 * Fail-open: outputs `{}` and exits 0 on missing files, parse errors, or <= 5 items.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const INBOX_THRESHOLD = 5;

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

function countActiveInboxItems(markdown) {
  const withoutComments = markdown.replace(/<!--[\s\S]*?-->/g, '');
  const lines = withoutComments.split(/\r?\n/);
  let inInbox = false;
  let count = 0;

  for (const line of lines) {
    const h2Match = line.match(/^##\s+(.+?)\s*$/);
    if (h2Match) {
      inInbox = h2Match[1].toLowerCase() === 'inbox';
      continue;
    }
    if (inInbox && /^\s*-\s+\[ \](?:\s+|$)/.test(line)) {
      count += 1;
    }
  }

  return count;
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
  const inboxPath = path.join(workspaceRoot, 'docs', 'learnings-inbox.md');

  let content;
  try {
    content = await fs.readFile(inboxPath, 'utf8');
  } catch {
    process.stdout.write('{}');
    return;
  }

  const activeCount = countActiveInboxItems(content);
  if (activeCount <= INBOX_THRESHOLD) {
    process.stdout.write('{}');
    return;
  }

  process.stdout.write(
    JSON.stringify({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: `Learnings inbox notice: docs/learnings-inbox.md has ${activeCount} unprocessed items (> ${INBOX_THRESHOLD}). Consider reviewing and promoting recurring lessons into skills, AGENTS.md, or docs/adr/.`,
          },
        },
      ],
    })
  );
}

main().catch(() => {
  process.stdout.write('{}');
});
