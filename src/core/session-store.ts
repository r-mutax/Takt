import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ConversationMessage,
  FunctionCallPart,
  FunctionResponsePart,
  MessagePart,
  TextPart,
  TokenUsage,
} from '../types.js';
import {
  isProtectedEnvFile,
  resolveContainedPath,
  resolveWorkspacePath,
} from '../tools/workspace-path.js';

/** Hard byte limit for serialized session snapshots (256 KiB). */
export const MAX_SESSION_BYTES = 256 * 1024;

/** Soft warning threshold for serialized session snapshots (64 KiB). */
export const WARN_SESSION_BYTES = 64 * 1024;

/** Maximum allowed JSON container nesting depth. */
export const MAX_JSON_DEPTH = 32;

/** Maximum allowed conversation messages in a session snapshot. */
export const MAX_HISTORY_MESSAGES = 200;

/** Maximum allowed parts per conversation message. */
export const MAX_PARTS_PER_MESSAGE = 64;

const TAKT_DIR_NAME = '.takt';
const SESSIONS_SUBDIR_NAME = 'sessions';
const GITIGNORE_FILENAME = '.gitignore';
const GITIGNORE_CONTENT = '*\n';
const SESSION_FILE_EXT = '.json';

const SESSION_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const WINDOWS_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const SNAPSHOT_KEYS: ReadonlySet<string> = new Set([
  'version',
  'savedAt',
  'model',
  'workspaceName',
  'history',
  'usage',
]);

const USAGE_KEYS: ReadonlySet<string> = new Set([
  'promptTokens',
  'candidatesTokens',
  'totalTokens',
]);

const MESSAGE_KEYS: ReadonlySet<string> = new Set(['role', 'parts']);
const TEXT_PART_KEYS: ReadonlySet<string> = new Set(['type', 'text']);
const FUNCTION_CALL_PART_KEYS: ReadonlySet<string> = new Set([
  'type',
  'name',
  'args',
]);
const FUNCTION_RESPONSE_PART_KEYS: ReadonlySet<string> = new Set([
  'type',
  'name',
  'response',
]);

const MAX_METADATA_STRING_LENGTH = 256;
const MAX_SAVED_AT_LENGTH = 64;

/** Versioned on-disk session snapshot (excludes secrets, env, and systemInstruction). */
export interface SessionSnapshot {
  version: 1;
  savedAt: string;
  model: string;
  workspaceName: string;
  history: ConversationMessage[];
  usage: TokenUsage;
}

/** Input options for saving a session snapshot. */
export interface SaveSessionOptions {
  workspaceRoot: string;
  name: string;
  model: string;
  history: readonly ConversationMessage[];
  usage: TokenUsage;
  force?: boolean;
  savedAt?: string;
}

/** Metadata returned after saving a session snapshot. */
export interface SaveSessionResult {
  name: string;
  path: string;
  bytes: number;
  snapshot: SessionSnapshot;
  exceedsWarnSize: boolean;
  hasToolParts: boolean;
}

/** Metadata and validated snapshot returned after loading a session snapshot. */
export interface LoadSessionResult {
  name: string;
  path: string;
  bytes: number;
  snapshot: SessionSnapshot;
  hasToolParts: boolean;
}

function getErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code);
  }
  return '';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertObjectKeys(
  obj: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  context: string,
): void {
  if (Object.getOwnPropertySymbols(obj).length > 0) {
    throw new Error(`Invalid ${context}: symbol properties are not allowed.`);
  }
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(
        `Invalid ${context}: forbidden property "${key}" is not allowed.`,
      );
    }
    if (!allowedKeys.has(key)) {
      throw new Error(`Invalid ${context}: unexpected property "${key}".`);
    }
  }
}

function assertJsonNestingDepth(rawJson: string, maxDepth: number): void {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < rawJson.length; i++) {
    const ch = rawJson[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{' || ch === '[') {
      depth++;
      if (depth > maxDepth) {
        throw new Error(
          `Session JSON exceeds maximum nesting depth of ${maxDepth}.`,
        );
      }
    } else if (ch === '}' || ch === ']') {
      if (depth > 0) {
        depth--;
      }
    }
  }
}

function cloneAndValidateJsonValue(
  value: unknown,
  depth: number,
  ancestors: Set<object>,
  context: string,
): unknown {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return value;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid ${context}: numbers must be finite.`);
    }
    return value;
  }

  if (Array.isArray(value)) {
    const nextDepth = depth + 1;
    if (nextDepth > MAX_JSON_DEPTH) {
      throw new Error(
        `Invalid ${context}: exceeds maximum nesting depth of ${MAX_JSON_DEPTH}.`,
      );
    }
    if (ancestors.has(value)) {
      throw new Error(`Invalid ${context}: circular reference detected.`);
    }
    ancestors.add(value);
    try {
      return value.map((item, idx) =>
        cloneAndValidateJsonValue(
          item,
          nextDepth,
          ancestors,
          `${context}[${idx}]`,
        ),
      );
    } finally {
      ancestors.delete(value);
    }
  }

  if (isPlainObject(value)) {
    const nextDepth = depth + 1;
    if (nextDepth > MAX_JSON_DEPTH) {
      throw new Error(
        `Invalid ${context}: exceeds maximum nesting depth of ${MAX_JSON_DEPTH}.`,
      );
    }
    if (ancestors.has(value)) {
      throw new Error(`Invalid ${context}: circular reference detected.`);
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new Error(
        `Invalid ${context}: symbol properties are not allowed.`,
      );
    }
    ancestors.add(value);
    try {
      const cloned: Record<string, unknown> = {};
      for (const key of Object.getOwnPropertyNames(value)) {
        if (FORBIDDEN_KEYS.has(key)) {
          throw new Error(
            `Invalid ${context}: forbidden property "${key}" is not allowed.`,
          );
        }
        cloned[key] = cloneAndValidateJsonValue(
          value[key],
          nextDepth,
          ancestors,
          `${context}.${key}`,
        );
      }
      return cloned;
    } finally {
      ancestors.delete(value);
    }
  }

  throw new Error(
    `Invalid ${context}: unsupported value type "${typeof value}".`,
  );
}

function cloneAndValidateJsonObject(
  value: unknown,
  depth: number,
  ancestors: Set<object>,
  context: string,
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new Error(`Invalid ${context}: expected a plain object.`);
  }
  return cloneAndValidateJsonValue(value, depth, ancestors, context) as Record<
    string,
    unknown
  >;
}

function validateNonNegativeSafeInteger(
  value: unknown,
  context: string,
): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(
      `Invalid ${context}: expected a non-negative safe integer.`,
    );
  }
  return value;
}

function validateUsage(raw: unknown): TokenUsage {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid session usage: expected a plain object.');
  }
  assertObjectKeys(raw, USAGE_KEYS, 'session usage');
  return {
    promptTokens: validateNonNegativeSafeInteger(
      raw.promptTokens,
      'usage.promptTokens',
    ),
    candidatesTokens: validateNonNegativeSafeInteger(
      raw.candidatesTokens,
      'usage.candidatesTokens',
    ),
    totalTokens: validateNonNegativeSafeInteger(
      raw.totalTokens,
      'usage.totalTokens',
    ),
  };
}

function validatePart(
  rawPart: unknown,
  depth: number,
  ancestors: Set<object>,
  context: string,
): MessagePart {
  const partDepth = depth + 1;
  if (partDepth > MAX_JSON_DEPTH) {
    throw new Error(
      `Invalid ${context}: exceeds maximum nesting depth of ${MAX_JSON_DEPTH}.`,
    );
  }
  if (!isPlainObject(rawPart)) {
    throw new Error(`Invalid ${context}: expected a plain object.`);
  }
  if (Object.getOwnPropertySymbols(rawPart).length > 0) {
    throw new Error(`Invalid ${context}: symbol properties are not allowed.`);
  }
  for (const key of Object.getOwnPropertyNames(rawPart)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(
        `Invalid ${context}: forbidden property "${key}" is not allowed.`,
      );
    }
  }

  const partType = rawPart.type;
  if (partType === 'text') {
    assertObjectKeys(rawPart, TEXT_PART_KEYS, context);
    if (typeof rawPart.text !== 'string') {
      throw new Error(`Invalid ${context}: text part requires a string "text".`);
    }
    const textPart: TextPart = { type: 'text', text: rawPart.text };
    return textPart;
  }

  if (partType === 'function_call') {
    assertObjectKeys(rawPart, FUNCTION_CALL_PART_KEYS, context);
    if (typeof rawPart.name !== 'string' || rawPart.name.trim().length === 0) {
      throw new Error(
        `Invalid ${context}: function_call requires a non-empty string "name".`,
      );
    }
    const args = cloneAndValidateJsonObject(
      rawPart.args,
      partDepth,
      ancestors,
      `${context}.args`,
    );
    const callPart: FunctionCallPart = {
      type: 'function_call',
      name: rawPart.name,
      args,
    };
    return callPart;
  }

  if (partType === 'function_response') {
    assertObjectKeys(rawPart, FUNCTION_RESPONSE_PART_KEYS, context);
    if (typeof rawPart.name !== 'string' || rawPart.name.trim().length === 0) {
      throw new Error(
        `Invalid ${context}: function_response requires a non-empty string "name".`,
      );
    }
    const response = cloneAndValidateJsonObject(
      rawPart.response,
      partDepth,
      ancestors,
      `${context}.response`,
    );
    const responsePart: FunctionResponsePart = {
      type: 'function_response',
      name: rawPart.name,
      response,
    };
    return responsePart;
  }

  throw new Error(
    `Invalid ${context}: unsupported part type "${String(partType)}".`,
  );
}

/**
 * Returns true if any message in the history contains a function_call or function_response part.
 */
export function hasToolParts(history: readonly ConversationMessage[]): boolean {
  for (const msg of history) {
    for (const part of msg.parts) {
      if (part.type === 'function_call' || part.type === 'function_response') {
        return true;
      }
    }
  }
  return false;
}

/**
 * Strictly validates conversation history against Gemini turn invariants and
 * returns a deep-cloned copy.
 */
export function validateConversationHistory(
  messages: unknown,
  baseDepth = 0,
): ConversationMessage[] {
  const historyDepth = baseDepth + 1;
  if (historyDepth > MAX_JSON_DEPTH) {
    throw new Error(
      `Invalid history: exceeds maximum nesting depth of ${MAX_JSON_DEPTH}.`,
    );
  }
  if (!Array.isArray(messages)) {
    throw new Error('Invalid history: expected an array of messages.');
  }
  if (messages.length === 0) {
    throw new Error('Invalid history: history must not be empty.');
  }
  if (messages.length > MAX_HISTORY_MESSAGES) {
    throw new Error(
      `Invalid history: exceeds maximum of ${MAX_HISTORY_MESSAGES} messages (got ${messages.length}).`,
    );
  }

  const ancestors = new Set<object>();
  ancestors.add(messages);

  const clonedHistory: ConversationMessage[] = [];
  let pendingFunctionCalls: string[] | null = null;

  for (let i = 0; i < messages.length; i++) {
    const rawMsg: unknown = messages[i];
    const msgContext = `history[${i}]`;
    const msgDepth = historyDepth + 1;
    if (msgDepth > MAX_JSON_DEPTH) {
      throw new Error(
        `Invalid ${msgContext}: exceeds maximum nesting depth of ${MAX_JSON_DEPTH}.`,
      );
    }
    if (!isPlainObject(rawMsg)) {
      throw new Error(`Invalid ${msgContext}: expected a plain object.`);
    }
    assertObjectKeys(rawMsg, MESSAGE_KEYS, msgContext);

    const role = rawMsg.role;
    if (role !== 'user' && role !== 'model') {
      throw new Error(
        `Invalid ${msgContext}: role must be "user" or "model" (got "${String(role)}").`,
      );
    }

    const expectedRole = i % 2 === 0 ? 'user' : 'model';
    if (role !== expectedRole) {
      if (i === 0) {
        throw new Error(
          'Invalid history: conversation must start with a "user" message.',
        );
      }
      throw new Error(
        `Invalid ${msgContext}: expected alternating role "${expectedRole}" (got "${role}").`,
      );
    }

    const rawParts = rawMsg.parts;
    const partsDepth = msgDepth + 1;
    if (partsDepth > MAX_JSON_DEPTH) {
      throw new Error(
        `Invalid ${msgContext}.parts: exceeds maximum nesting depth of ${MAX_JSON_DEPTH}.`,
      );
    }
    if (!Array.isArray(rawParts)) {
      throw new Error(`Invalid ${msgContext}.parts: expected an array.`);
    }
    if (rawParts.length === 0) {
      throw new Error(`Invalid ${msgContext}.parts: must not be empty.`);
    }
    if (rawParts.length > MAX_PARTS_PER_MESSAGE) {
      throw new Error(
        `Invalid ${msgContext}.parts: exceeds maximum of ${MAX_PARTS_PER_MESSAGE} parts (got ${rawParts.length}).`,
      );
    }

    ancestors.add(rawMsg);
    ancestors.add(rawParts);
    const clonedParts: MessagePart[] = [];
    try {
      for (let j = 0; j < rawParts.length; j++) {
        clonedParts.push(
          validatePart(
            rawParts[j],
            partsDepth,
            ancestors,
            `${msgContext}.parts[${j}]`,
          ),
        );
      }
    } finally {
      ancestors.delete(rawParts);
      ancestors.delete(rawMsg);
    }

    if (role === 'user') {
      let sawText = false;
      const responseNames: string[] = [];

      for (const part of clonedParts) {
        if (part.type === 'function_call') {
          throw new Error(
            `Invalid ${msgContext}: "user" message must not contain function_call parts.`,
          );
        }
        if (part.type === 'text') {
          sawText = true;
        } else {
          responseNames.push(part.name);
        }
      }

      if (sawText && responseNames.length > 0) {
        throw new Error(
          `Invalid ${msgContext}: "user" message must not mix text and function_response parts.`,
        );
      }

      if (responseNames.length > 0) {
        if (pendingFunctionCalls === null) {
          throw new Error(
            `Invalid ${msgContext}: function_response has no preceding model function_call.`,
          );
        }
        if (responseNames.length !== pendingFunctionCalls.length) {
          throw new Error(
            `Invalid ${msgContext}: function_response count (${responseNames.length}) does not match preceding function_call count (${pendingFunctionCalls.length}).`,
          );
        }
        for (let k = 0; k < responseNames.length; k++) {
          if (responseNames[k] !== pendingFunctionCalls[k]) {
            throw new Error(
              `Invalid ${msgContext}: function_response[${k}] name "${responseNames[k]}" does not match expected function_call "${pendingFunctionCalls[k]}".`,
            );
          }
        }
        pendingFunctionCalls = null;
      } else if (pendingFunctionCalls !== null) {
        throw new Error(
          `Invalid ${msgContext}: expected function_response matching preceding model function_call.`,
        );
      }
    } else {
      const callNames: string[] = [];

      for (const part of clonedParts) {
        if (part.type === 'function_response') {
          throw new Error(
            `Invalid ${msgContext}: "model" message must not contain function_response parts.`,
          );
        }
        if (part.type === 'function_call') {
          callNames.push(part.name);
        }
      }

      if (callNames.length > 0) {
        if (i === messages.length - 1) {
          throw new Error(
            `Invalid ${msgContext}: trailing "model" message must not contain function_call parts.`,
          );
        }
        pendingFunctionCalls = callNames;
      } else {
        pendingFunctionCalls = null;
      }
    }

    clonedHistory.push({ role, parts: clonedParts });
  }

  const lastMessage = clonedHistory[clonedHistory.length - 1];
  if (!lastMessage || lastMessage.role !== 'model') {
    throw new Error(
      'Invalid history: conversation must end with a "model" message.',
    );
  }
  if (pendingFunctionCalls !== null) {
    throw new Error(
      'Invalid history: trailing function_call is missing matching function_response.',
    );
  }

  return clonedHistory;
}

/**
 * Validates a session name against strict character and Windows reserved device name rules.
 */
export function validateSessionName(name: string): string {
  if (typeof name !== 'string' || !SESSION_NAME_RE.test(name)) {
    throw new Error(
      `Invalid session name "${String(name)}": must match /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.`,
    );
  }
  const baseBeforeDot = name.split('.')[0] ?? '';
  if (WINDOWS_RESERVED_DEVICE_RE.test(baseBeforeDot)) {
    throw new Error(
      `Invalid session name "${name}": reserved Windows device names are not allowed.`,
    );
  }
  return name;
}

function isValidSessionName(name: string): boolean {
  try {
    validateSessionName(name);
    return true;
  } catch {
    return false;
  }
}

/**
 * Strictly validates an unknown object as a v1 SessionSnapshot and returns a deep clone.
 */
export function validateSessionSnapshot(raw: unknown): SessionSnapshot {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid session snapshot: expected a plain JSON object.');
  }
  assertObjectKeys(raw, SNAPSHOT_KEYS, 'session snapshot');

  if (raw.version !== 1) {
    throw new Error(
      `Unsupported session snapshot version: ${String(raw.version)} (expected 1).`,
    );
  }

  if (
    typeof raw.savedAt !== 'string' ||
    raw.savedAt.trim().length === 0 ||
    raw.savedAt.length > MAX_SAVED_AT_LENGTH ||
    Number.isNaN(Date.parse(raw.savedAt))
  ) {
    throw new Error(
      'Invalid session snapshot: "savedAt" must be a valid ISO timestamp string.',
    );
  }

  if (
    typeof raw.model !== 'string' ||
    raw.model.trim().length === 0 ||
    raw.model.length > MAX_METADATA_STRING_LENGTH
  ) {
    throw new Error(
      'Invalid session snapshot: "model" must be a non-empty string.',
    );
  }

  if (
    typeof raw.workspaceName !== 'string' ||
    raw.workspaceName.trim().length === 0 ||
    raw.workspaceName.length > MAX_METADATA_STRING_LENGTH
  ) {
    throw new Error(
      'Invalid session snapshot: "workspaceName" must be a non-empty string.',
    );
  }

  const usage = validateUsage(raw.usage);
  const history = validateConversationHistory(raw.history, 1);

  return {
    version: 1,
    savedAt: raw.savedAt,
    model: raw.model,
    workspaceName: raw.workspaceName,
    history,
    usage,
  };
}

function verifyExistingDirSegment(
  dirPath: string,
  label: string,
): 'exists' | 'missing' {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(dirPath);
  } catch (error: unknown) {
    if (getErrorCode(error) === 'ENOENT') {
      return 'missing';
    }
    throw error;
  }

  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to use symlink for ${label}: ${dirPath}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Expected directory for ${label}: ${dirPath}`);
  }
  return 'exists';
}

function verifyExistingParentDirs(workspaceRoot: string): {
  taktDir: string;
  sessionsDir: string;
  sessionsDirExists: boolean;
} {
  const taktDir = resolveWorkspacePath(workspaceRoot, TAKT_DIR_NAME);
  if (isProtectedEnvFile(taktDir)) {
    throw new Error(`Refusing to use protected path for .takt: ${taktDir}`);
  }

  const taktState = verifyExistingDirSegment(taktDir, '.takt');
  const sessionsDir = resolveWorkspacePath(
    workspaceRoot,
    path.join(TAKT_DIR_NAME, SESSIONS_SUBDIR_NAME),
  );
  if (isProtectedEnvFile(sessionsDir)) {
    throw new Error(
      `Refusing to use protected path for .takt/sessions: ${sessionsDir}`,
    );
  }

  if (taktState === 'missing') {
    return { taktDir, sessionsDir, sessionsDirExists: false };
  }

  const sessionsState = verifyExistingDirSegment(sessionsDir, '.takt/sessions');
  return {
    taktDir,
    sessionsDir,
    sessionsDirExists: sessionsState === 'exists',
  };
}

function ensureSafeDirectorySegment(
  parentDir: string,
  segmentName: string,
  label: string,
): { dirPath: string; created: boolean } {
  const dirPath = resolveContainedPath(parentDir, segmentName);
  if (isProtectedEnvFile(dirPath)) {
    throw new Error(`Refusing to use protected path for ${label}: ${dirPath}`);
  }

  if (verifyExistingDirSegment(dirPath, label) === 'exists') {
    return { dirPath, created: false };
  }

  let created = false;
  try {
    fs.mkdirSync(dirPath, { mode: 0o700 });
    created = true;
  } catch (error: unknown) {
    if (getErrorCode(error) !== 'EEXIST') {
      throw error;
    }
  }

  if (verifyExistingDirSegment(dirPath, label) !== 'exists') {
    throw new Error(`Failed to verify created directory for ${label}: ${dirPath}`);
  }
  return { dirPath, created };
}

function ensureTaktGitignore(taktDir: string): void {
  const gitignorePath = resolveContainedPath(taktDir, GITIGNORE_FILENAME);
  if (isProtectedEnvFile(gitignorePath)) {
    throw new Error(
      `Refusing to write protected path for .takt/.gitignore: ${gitignorePath}`,
    );
  }

  try {
    const stat = fs.lstatSync(gitignorePath);
    if (stat.isSymbolicLink()) {
      throw new Error(
        `Refusing to use symlink for .takt/.gitignore: ${gitignorePath}`,
      );
    }
    if (!stat.isFile()) {
      throw new Error(
        `Expected regular file for .takt/.gitignore: ${gitignorePath}`,
      );
    }
    return;
  } catch (error: unknown) {
    if (getErrorCode(error) !== 'ENOENT') {
      throw error;
    }
  }

  try {
    fs.writeFileSync(gitignorePath, GITIGNORE_CONTENT, {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (error: unknown) {
    if (getErrorCode(error) === 'EEXIST') {
      const stat = fs.lstatSync(gitignorePath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error(
          `Refusing to use non-regular or symlinked .takt/.gitignore: ${gitignorePath}`,
        );
      }
      return;
    }
    throw error;
  }
}

function ensureSessionsDir(workspaceRoot: string): string {
  const resolvedRoot = path.resolve(workspaceRoot);
  const { dirPath: taktDir } = ensureSafeDirectorySegment(
    resolvedRoot,
    TAKT_DIR_NAME,
    '.takt',
  );
  ensureTaktGitignore(taktDir);
  const { dirPath: sessionsDir } = ensureSafeDirectorySegment(
    taktDir,
    SESSIONS_SUBDIR_NAME,
    '.takt/sessions',
  );
  // Re-verify full containment from workspaceRoot.
  const verifiedSessionsDir = resolveWorkspacePath(
    workspaceRoot,
    path.join(TAKT_DIR_NAME, SESSIONS_SUBDIR_NAME),
  );
  if (verifiedSessionsDir !== sessionsDir) {
    throw new Error(
      `Session directory resolution mismatch: ${sessionsDir} vs ${verifiedSessionsDir}`,
    );
  }
  return sessionsDir;
}

/**
 * Resolves and validates `<workspaceRoot>/.takt/sessions/<name>.json`.
 * Rejects invalid names, symlinked parent directories, containment escapes, and protected `.env` paths.
 */
export function resolveSessionPath(
  workspaceRoot: string,
  name: string,
): string {
  const validName = validateSessionName(name);
  const { sessionsDir } = verifyExistingParentDirs(workspaceRoot);
  const filePath = resolveContainedPath(
    sessionsDir,
    `${validName}${SESSION_FILE_EXT}`,
  );
  if (isProtectedEnvFile(filePath)) {
    throw new Error(`Refusing to access protected env file: ${filePath}`);
  }
  return filePath;
}

function assertNotSymlinkOrNonFileIfExists(
  filePath: string,
  label: string,
): 'exists' | 'missing' {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error: unknown) {
    if (getErrorCode(error) === 'ENOENT') {
      return 'missing';
    }
    throw error;
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to access symlink for ${label}: ${filePath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Expected regular file for ${label}: ${filePath}`);
  }
  return 'exists';
}

function formatWorkspaceName(workspaceRoot: string): string {
  const resolved = path.resolve(workspaceRoot);
  const base = path.basename(resolved);
  return base.length > 0 ? base : resolved;
}

/**
 * Validates and writes a session snapshot to `<workspaceRoot>/.takt/sessions/<name>.json`.
 * Uses exclusive creation (`wx`, `0o600`) by default, or atomic temp-file + rename when `force` is true.
 */
export function saveSession(options: SaveSessionOptions): SaveSessionResult {
  const validName = validateSessionName(options.name);
  const force = options.force === true;

  const candidateSnapshot: SessionSnapshot = {
    version: 1,
    savedAt: options.savedAt ?? new Date().toISOString(),
    model: options.model,
    workspaceName: formatWorkspaceName(options.workspaceRoot),
    history: options.history as ConversationMessage[],
    usage: options.usage,
  };

  const validatedSnapshot = validateSessionSnapshot(candidateSnapshot);
  const serialized = `${JSON.stringify(validatedSnapshot)}\n`;
  const payloadBuffer = Buffer.from(serialized, 'utf8');
  const bytes = payloadBuffer.byteLength;

  if (bytes > MAX_SESSION_BYTES) {
    throw new Error(
      `Session "${validName}" is ${bytes} bytes, exceeding the ${MAX_SESSION_BYTES}-byte limit. Run /compact before saving.`,
    );
  }

  // Ensure directories safely only after all in-memory validation & size checks pass.
  const sessionsDir = ensureSessionsDir(options.workspaceRoot);
  const sessionPath = resolveSessionPath(options.workspaceRoot, validName);

  const existingState = assertNotSymlinkOrNonFileIfExists(
    sessionPath,
    `session "${validName}"`,
  );

  if (!force) {
    if (existingState === 'exists') {
      throw new Error(
        `Session "${validName}" already exists. Use --force to overwrite.`,
      );
    }
    try {
      fs.writeFileSync(sessionPath, payloadBuffer, {
        flag: 'wx',
        mode: 0o600,
      });
    } catch (error: unknown) {
      if (getErrorCode(error) === 'EEXIST') {
        throw new Error(
          `Session "${validName}" already exists. Use --force to overwrite.`,
        );
      }
      throw error;
    }
  } else {
    const tempName = `.tmp-${validName}.${process.pid}.${crypto.randomBytes(8).toString('hex')}`;
    const tempPath = resolveContainedPath(sessionsDir, tempName);
    let tempWritten = false;

    try {
      fs.writeFileSync(tempPath, payloadBuffer, {
        flag: 'wx',
        mode: 0o600,
      });
      tempWritten = true;

      // Re-check target right before atomic rename to refuse symlinks.
      assertNotSymlinkOrNonFileIfExists(sessionPath, `session "${validName}"`);

      fs.renameSync(tempPath, sessionPath);
      tempWritten = false;
    } catch (error: unknown) {
      if (tempWritten) {
        try {
          fs.unlinkSync(tempPath);
        } catch {
          // Best-effort cleanup of temporary file.
        }
      }
      const code = getErrorCode(error);
      if (code === 'EPERM' || code === 'EBUSY') {
        throw new Error(
          `Failed to overwrite session "${validName}" (${code}): target file may be locked or inaccessible by another process.`,
        );
      }
      throw error;
    }
  }

  return {
    name: validName,
    path: sessionPath,
    bytes,
    snapshot: validatedSnapshot,
    exceedsWarnSize: bytes > WARN_SESSION_BYTES,
    hasToolParts: hasToolParts(validatedSnapshot.history),
  };
}

/**
 * Safely opens, bounded-reads, parses, and strictly validates a saved session snapshot.
 */
export function loadSession(
  workspaceRoot: string,
  name: string,
): LoadSessionResult {
  const validName = validateSessionName(name);
  const { sessionsDirExists } = verifyExistingParentDirs(workspaceRoot);
  const sessionPath = resolveSessionPath(workspaceRoot, validName);

  if (!sessionsDirExists) {
    throw new Error(`Session "${validName}" not found.`);
  }

  const state = assertNotSymlinkOrNonFileIfExists(
    sessionPath,
    `session "${validName}"`,
  );
  if (state === 'missing') {
    throw new Error(`Session "${validName}" not found.`);
  }

  const noFollowFlag =
    typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
  const openFlags = fs.constants.O_RDONLY | noFollowFlag;

  let fd: number;
  try {
    fd = fs.openSync(sessionPath, openFlags);
  } catch (error: unknown) {
    const code = getErrorCode(error);
    if (code === 'ELOOP') {
      throw new Error(
        `Refusing to load symlink for session "${validName}": ${sessionPath}`,
      );
    }
    if (code === 'ENOENT') {
      throw new Error(`Session "${validName}" not found.`);
    }
    throw error;
  }

  let rawBuffer: Buffer;
  let totalBytes = 0;

  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error(
        `Expected regular file for session "${validName}": ${sessionPath}`,
      );
    }
    if (stat.size > MAX_SESSION_BYTES) {
      throw new Error(
        `Session "${validName}" is ${stat.size} bytes, exceeding the ${MAX_SESSION_BYTES}-byte limit.`,
      );
    }

    const chunks: Buffer[] = [];
    const chunkSize = 16 * 1024;
    while (true) {
      const remaining = MAX_SESSION_BYTES + 1 - totalBytes;
      if (remaining <= 0) {
        break;
      }
      const chunk = Buffer.allocUnsafe(Math.min(chunkSize, remaining));
      const bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (bytesRead === 0) {
        break;
      }
      totalBytes += bytesRead;
      if (totalBytes > MAX_SESSION_BYTES) {
        throw new Error(
          `Session "${validName}" exceeds the ${MAX_SESSION_BYTES}-byte limit.`,
        );
      }
      chunks.push(
        bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead),
      );
    }
    rawBuffer = Buffer.concat(chunks, totalBytes);
  } finally {
    fs.closeSync(fd);
  }

  const rawText = rawBuffer.toString('utf8');
  assertJsonNestingDepth(rawText, MAX_JSON_DEPTH);

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error(`Session "${validName}" contains invalid JSON.`);
  }

  const snapshot = validateSessionSnapshot(parsed);
  return {
    name: validName,
    path: sessionPath,
    bytes: totalBytes,
    snapshot,
    hasToolParts: hasToolParts(snapshot.history),
  };
}

/**
 * Lists valid saved session names (stems without `.json`) under `<workspaceRoot>/.takt/sessions`.
 * Returns only regular file entries (`Dirent.isFile()`) whose stem passes `validateSessionName`.
 */
export function listSessionNames(workspaceRoot: string): string[] {
  const { sessionsDir, sessionsDirExists } =
    verifyExistingParentDirs(workspaceRoot);
  if (!sessionsDirExists) {
    return [];
  }

  const entries = fs.readdirSync(sessionsDir, { withFileTypes: true });
  const names: string[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    if (!entry.name.endsWith(SESSION_FILE_EXT)) {
      continue;
    }
    const stem = entry.name.slice(0, -SESSION_FILE_EXT.length);
    if (!isValidSessionName(stem)) {
      continue;
    }
    const candidatePath = resolveContainedPath(sessionsDir, entry.name);
    if (isProtectedEnvFile(candidatePath)) {
      continue;
    }
    names.push(stem);
  }

  names.sort();
  return names;
}
