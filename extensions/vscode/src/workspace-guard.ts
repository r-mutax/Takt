import path from 'node:path';
import type { WorkspaceBlockReason } from './protocol.js';

/** Minimal vscode-free representation of a workspace folder. */
export interface WorkspaceFolderDescriptor {
  readonly scheme: string;
  readonly fsPath: string;
  readonly name: string;
}

/** Input passed to evaluateWorkspace from the Extension Host or unit tests. */
export interface WorkspaceGuardInput {
  readonly isTrusted: boolean;
  readonly folders: ReadonlyArray<WorkspaceFolderDescriptor>;
}

/** Successful workspace guard evaluation scoped to folders[0]. */
export interface WorkspaceGuardOk {
  readonly ok: true;
  readonly workspaceRoot: string;
  readonly workspaceName: string;
  readonly isMultiRoot: boolean;
}

/** Refused workspace guard evaluation with structured reason and user message. */
export interface WorkspaceGuardError {
  readonly ok: false;
  readonly reason: WorkspaceBlockReason;
  readonly message: string;
}

/** Outcome of evaluating VS Code workspace trust and folder eligibility. */
export type WorkspaceGuardResult = WorkspaceGuardOk | WorkspaceGuardError;

/**
 * Evaluates workspace trust and folder constraints without importing `vscode`.
 * Rejects untrusted workspaces, empty workspaces, and non-`file:` virtual URIs.
 * Multi-root workspaces are scoped explicitly to `folders[0]`.
 */
export function evaluateWorkspace(
  input: WorkspaceGuardInput,
): WorkspaceGuardResult {
  if (!input.isTrusted) {
    return {
      ok: false,
      reason: 'untrusted',
      message:
        'Workspace is not trusted. Grant Workspace Trust in VS Code to enable Takt.',
    };
  }

  if (input.folders.length === 0) {
    return {
      ok: false,
      reason: 'empty',
      message:
        'No workspace folder is open. Open a local folder to use Takt.',
    };
  }

  const primary = input.folders[0];
  if (primary.scheme !== 'file') {
    const schemeLabel = primary.scheme || 'unknown';
    return {
      ok: false,
      reason: 'virtual_uri',
      message: `Unsupported workspace URI scheme "${schemeLabel}". Takt requires a local file: workspace folder.`,
    };
  }

  const rawPath = primary.fsPath.trim();
  if (rawPath.length === 0) {
    return {
      ok: false,
      reason: 'invalid_path',
      message: 'Workspace folder has an empty local filesystem path.',
    };
  }

  const workspaceRoot = path.resolve(rawPath);
  const workspaceName =
    primary.name.trim() || path.basename(workspaceRoot) || workspaceRoot;

  return {
    ok: true,
    workspaceRoot,
    workspaceName,
    isMultiRoot: input.folders.length > 1,
  };
}
