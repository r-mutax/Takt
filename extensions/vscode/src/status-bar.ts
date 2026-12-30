import type * as vscode from 'vscode';
import type { StatusBarSnapshot } from './protocol.js';

export const FOCUS_CHAT_COMMAND = 'takt.focusChat';

/** Minimal StatusBarItem surface compatible with vscode.StatusBarItem and offline mocks. */
export type StatusBarItemLike = Pick<
  vscode.StatusBarItem,
  'text' | 'tooltip' | 'command' | 'show' | 'dispose'
>;

/** Formats the concise Takt status bar label: `Takt: <pct>% · <mode>`. */
export function formatStatusBarText(snapshot: StatusBarSnapshot): string {
  const pct = Number.isFinite(snapshot.usagePercent)
    ? Math.max(0, Math.round(snapshot.usagePercent))
    : 0;
  return `Takt: ${pct}% · ${snapshot.mode}`;
}

/** Formats a safe status bar tooltip without exposing any secret values. */
export function formatStatusBarTooltip(snapshot: StatusBarSnapshot): string {
  const lines = [
    `Takt (${snapshot.mode}) — ${snapshot.usedTokens.toLocaleString('en-US')} / ${snapshot.tokenBudget.toLocaleString('en-US')} tokens (${Math.max(0, Math.round(snapshot.usagePercent))}%)`,
    `Status: ${snapshot.activeOperation}`,
  ];

  if (!snapshot.workspaceTrusted) {
    lines.push('Workspace: untrusted (grant trust to enable Takt)');
  } else if (!snapshot.hasWorkspace) {
    lines.push('Workspace: no folder open');
  }

  if (!snapshot.hasApiKey) {
    lines.push('API Key: not configured (click to open Takt)');
  }

  return lines.join('\n');
}

/** Thin VS Code StatusBarItem adapter around pure status bar formatters. */
export class TaktStatusBar implements vscode.Disposable {
  private readonly item: StatusBarItemLike;
  private disposed = false;

  constructor(item: StatusBarItemLike) {
    this.item = item;
    this.item.command = FOCUS_CHAT_COMMAND;
    this.item.text = 'Takt: 0% · default';
    this.item.show();
  }

  /** Updates status bar text and tooltip from a controller StatusBarSnapshot. */
  update(snapshot: StatusBarSnapshot): void {
    if (this.disposed) {
      return;
    }
    this.item.text = formatStatusBarText(snapshot);
    this.item.tooltip = formatStatusBarTooltip(snapshot);
    this.item.command = FOCUS_CHAT_COMMAND;
    this.item.show();
  }

  /** Disposes the underlying VS Code status bar item. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.item.dispose();
  }
}
