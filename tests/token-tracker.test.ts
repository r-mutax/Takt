import { describe, expect, it } from 'vitest';
import { TokenTracker } from '../src/core/token-tracker.js';

describe('TokenTracker', () => {
  it('initializes with zero usage and full remaining budget', () => {
    const tracker = new TokenTracker(1000);
    expect(tracker.lastTurn).toEqual({
      promptTokens: 0,
      candidatesTokens: 0,
      totalTokens: 0,
    });
    expect(tracker.cumulative).toEqual({
      promptTokens: 0,
      candidatesTokens: 0,
      totalTokens: 0,
    });
    expect(tracker.remaining).toBe(1000);
    expect(tracker.isOverBudget()).toBe(false);
  });

  it('addUsage increments both cumulative and lastTurn without overwriting lastTurn', () => {
    const tracker = new TokenTracker(1000);
    tracker.record({ promptTokens: 100, candidatesTokens: 20, totalTokens: 120 });
    tracker.addUsage({ promptTokens: 50, candidatesTokens: 10, totalTokens: 60 });
    tracker.addUsage({ promptTokens: 25, candidatesTokens: 5, totalTokens: 30 });

    expect(tracker.lastTurn).toEqual({
      promptTokens: 175,
      candidatesTokens: 35,
      totalTokens: 210,
    });
    expect(tracker.cumulative).toEqual({
      promptTokens: 175,
      candidatesTokens: 35,
      totalTokens: 210,
    });
    expect(tracker.remaining).toBe(790);
  });

  it('coexists cleanly with record() across multiple turns', () => {
    const tracker = new TokenTracker(1000);

    // Turn 1: main call + nested tool call
    tracker.record({ promptTokens: 100, candidatesTokens: 20, totalTokens: 120 });
    tracker.addUsage({ promptTokens: 40, candidatesTokens: 10, totalTokens: 50 });

    expect(tracker.lastTurn).toEqual({
      promptTokens: 140,
      candidatesTokens: 30,
      totalTokens: 170,
    });
    expect(tracker.cumulative).toEqual({
      promptTokens: 140,
      candidatesTokens: 30,
      totalTokens: 170,
    });

    // Turn 2: record() overwrites lastTurn while preserving cumulative
    tracker.record({ promptTokens: 200, candidatesTokens: 40, totalTokens: 240 });
    expect(tracker.lastTurn).toEqual({
      promptTokens: 200,
      candidatesTokens: 40,
      totalTokens: 240,
    });
    expect(tracker.cumulative).toEqual({
      promptTokens: 340,
      candidatesTokens: 70,
      totalTokens: 410,
    });
    expect(tracker.remaining).toBe(590);
  });

  it('addUsage works before any record() call and after reset()', () => {
    const tracker = new TokenTracker(500);
    tracker.addUsage({ promptTokens: 30, candidatesTokens: 15, totalTokens: 45 });
    expect(tracker.lastTurn).toEqual({
      promptTokens: 30,
      candidatesTokens: 15,
      totalTokens: 45,
    });
    expect(tracker.cumulative).toEqual({
      promptTokens: 30,
      candidatesTokens: 15,
      totalTokens: 45,
    });

    tracker.reset();
    expect(tracker.lastTurn).toEqual({
      promptTokens: 0,
      candidatesTokens: 0,
      totalTokens: 0,
    });
    expect(tracker.cumulative).toEqual({
      promptTokens: 0,
      candidatesTokens: 0,
      totalTokens: 0,
    });
    expect(tracker.remaining).toBe(500);
  });

  it('clamps remaining at zero when cumulative reaches or exceeds budget', () => {
    const tracker = new TokenTracker(200);
    tracker.record({ promptTokens: 150, candidatesTokens: 50, totalTokens: 200 });
    expect(tracker.remaining).toBe(0);
    expect(tracker.isOverBudget()).toBe(true);

    tracker.addUsage({ promptTokens: 80, candidatesTokens: 20, totalTokens: 100 });
    expect(tracker.remaining).toBe(0);
    expect(tracker.isOverBudget()).toBe(true);
    expect(tracker.cumulative.totalTokens).toBe(300);
  });
});
