import { createTerminalStyles, getTerminalSymbols } from './terminal.js';

/** Timer handle returned by `setInterval` (supports `.unref()`). */
export interface SpinnerTimerHandle {
  unref?: () => void;
}

/** Injectable options for `Spinner`. */
export interface SpinnerOptions {
  stderrIsTTY: boolean;
  unicodeEnabled: boolean;
  colorEnabled?: boolean;
  intervalMs?: number;
  write?: (text: string) => void;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => SpinnerTimerHandle;
  clearInterval?: (handle: SpinnerTimerHandle) => void;
}

const DEFAULT_INTERVAL_MS = 100;
const CLEAR_LINE_SEQ = '\r\x1b[2K';

/**
 * Transient `stderr` TTY-only progress spinner.
 * Becomes a strict no-op when `stderrIsTTY` is `false`.
 */
export class Spinner {
  private readonly stderrIsTTY: boolean;
  private readonly unicodeEnabled: boolean;
  private readonly colorEnabled: boolean;
  private readonly intervalMs: number;
  private readonly frames: readonly string[];
  private readonly write: (text: string) => void;
  private readonly now: () => number;
  private readonly setIntervalFn: (
    fn: () => void,
    ms: number,
  ) => SpinnerTimerHandle;
  private readonly clearIntervalFn: (handle: SpinnerTimerHandle) => void;

  private timer: SpinnerTimerHandle | undefined;
  private frameIndex = 0;
  private startTime = 0;
  private step = 0;
  private maxSteps = 0;
  private running = false;

  constructor(options: SpinnerOptions) {
    this.stderrIsTTY = options.stderrIsTTY;
    this.unicodeEnabled = options.unicodeEnabled;
    this.colorEnabled = options.colorEnabled ?? options.stderrIsTTY;
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.frames = getTerminalSymbols(options.unicodeEnabled).spinnerFrames;
    this.write =
      options.write ??
      ((text: string) => {
        process.stderr.write(text);
      });
    this.now = options.now ?? (() => Date.now());
    this.setIntervalFn =
      options.setInterval ??
      ((fn: () => void, ms: number) => globalThis.setInterval(fn, ms));
    this.clearIntervalFn =
      options.clearInterval ??
      ((handle: SpinnerTimerHandle) => {
        globalThis.clearInterval(
          handle as ReturnType<typeof globalThis.setInterval>,
        );
      });
  }

  /** Whether the spinner is currently active. */
  get isRunning(): boolean {
    return this.running;
  }

  /** Starts the spinner for the given step/maxSteps; no-op if not a stderr TTY. */
  start(step: number, maxSteps: number): void {
    if (!this.stderrIsTTY) {
      return;
    }

    if (this.timer !== undefined) {
      this.clearIntervalFn(this.timer);
      this.timer = undefined;
    }

    this.step = step;
    this.maxSteps = maxSteps;
    this.frameIndex = 0;
    this.startTime = this.now();
    this.running = true;

    this.render();

    const handle = this.setIntervalFn(() => {
      this.frameIndex = (this.frameIndex + 1) % this.frames.length;
      this.render();
    }, this.intervalMs);
    handle.unref?.();
    this.timer = handle;
  }

  /** Stops the spinner and clears the current `stderr` line; no-op if idle. */
  stop(): void {
    if (!this.stderrIsTTY || !this.running) {
      return;
    }

    if (this.timer !== undefined) {
      this.clearIntervalFn(this.timer);
      this.timer = undefined;
    }

    this.running = false;
    this.write(CLEAR_LINE_SEQ);
  }

  private render(): void {
    const frame = this.frames[this.frameIndex] ?? this.frames[0] ?? '*';
    const elapsedSec = Math.max(0, (this.now() - this.startTime) / 1000).toFixed(
      1,
    );
    const sep = this.unicodeEnabled ? '·' : '-';
    const styles = createTerminalStyles(this.colorEnabled);
    const text = `Thinking... (step ${this.step}/${this.maxSteps} ${sep} ${elapsedSec}s)`;
    this.write(`${CLEAR_LINE_SEQ}${styles.brand(frame)} ${styles.muted(text)}`);
  }
}
