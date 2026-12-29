import type { TokenUsage } from '../types.js';

const EMPTY_USAGE: TokenUsage = {
  promptTokens: 0,
  candidatesTokens: 0,
  totalTokens: 0,
};

/**
 * Tracks per-turn and cumulative session token usage against a budget.
 */
export class TokenTracker {
  readonly budget: number;
  private _lastTurn: TokenUsage = { ...EMPTY_USAGE };
  private _cumulative: TokenUsage = { ...EMPTY_USAGE };

  constructor(budget = 50000) {
    this.budget = budget;
  }

  /** Token usage recorded on the most recent LLM call. */
  get lastTurn(): TokenUsage {
    return { ...this._lastTurn };
  }

  /** Cumulative token usage across the current session. */
  get cumulative(): TokenUsage {
    return { ...this._cumulative };
  }

  /** Records usage from a single LLM call and updates cumulative totals. */
  record(usage: TokenUsage): void {
    this._lastTurn = {
      promptTokens: usage.promptTokens,
      candidatesTokens: usage.candidatesTokens,
      totalTokens: usage.totalTokens,
    };
    this._cumulative = {
      promptTokens: this._cumulative.promptTokens + usage.promptTokens,
      candidatesTokens:
        this._cumulative.candidatesTokens + usage.candidatesTokens,
      totalTokens: this._cumulative.totalTokens + usage.totalTokens,
    };
  }

  /** Returns true when cumulative session tokens reach or exceed the budget. */
  isOverBudget(): boolean {
    return this._cumulative.totalTokens >= this.budget;
  }

  /** Resets per-turn and cumulative counters to zero. */
  reset(): void {
    this._lastTurn = { ...EMPTY_USAGE };
    this._cumulative = { ...EMPTY_USAGE };
  }

  /** Formats a concise single-line summary for a specific turn usage and session total. */
  formatTurnSummary(turnUsage: TokenUsage): string {
    return `in=${turnUsage.promptTokens}, out=${turnUsage.candidatesTokens}, session=${this._cumulative.totalTokens} / ${this.budget}`;
  }

  /** Formats a concise single-line summary of last-turn and session tokens. */
  formatSummary(): string {
    return this.formatTurnSummary(this._lastTurn);
  }
}
