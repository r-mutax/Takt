import type { TokenUsage } from '../types.js';

const EMPTY_USAGE: TokenUsage = {
  promptTokens: 0,
  candidatesTokens: 0,
  totalTokens: 0,
};

function sumTokenUsage(base: TokenUsage, delta: TokenUsage): TokenUsage {
  return {
    promptTokens: base.promptTokens + delta.promptTokens,
    candidatesTokens: base.candidatesTokens + delta.candidatesTokens,
    totalTokens: base.totalTokens + delta.totalTokens,
  };
}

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

  /** Remaining token budget clamped at zero. */
  get remaining(): number {
    return Math.max(0, this.budget - this._cumulative.totalTokens);
  }

  /** Records usage from a single LLM call and updates cumulative totals. */
  record(usage: TokenUsage): void {
    this._lastTurn = {
      promptTokens: usage.promptTokens,
      candidatesTokens: usage.candidatesTokens,
      totalTokens: usage.totalTokens,
    };
    this._cumulative = sumTokenUsage(this._cumulative, usage);
  }

  /** Adds nested/auxiliary usage to both last-turn and cumulative totals without overwriting lastTurn. */
  addUsage(usage: TokenUsage): void {
    this._lastTurn = sumTokenUsage(this._lastTurn, usage);
    this._cumulative = sumTokenUsage(this._cumulative, usage);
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
