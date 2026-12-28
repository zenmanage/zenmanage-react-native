/** How long every Zenmanage SDK waits after a failed load, unless `cacheTtl` is shorter. */
const RETRY_WAIT_SECONDS = 30;

const noop = (): void => undefined;

interface Failure {
  error: Error;
  /** Epoch ms at which the provider saw the failure. */
  at: number;
  /** Set by the timer once the wait has passed. */
  waited: boolean;
}

/** The wait after a failed load, in ms. `cacheTtl` is in seconds, and unknown for a `client`. */
export function retryWaitMs(cacheTtl: number = RETRY_WAIT_SECONDS): number {
  return Math.min(RETRY_WAIT_SECONDS, cacheTtl) * 1000;
}

/**
 * Decides when a refresh that nobody asked for explicitly (the app came to the foreground, the
 * interval, `identify()`) may ask the API. `refreshRules()` always asks at once, so without this
 * each of them would make a full round of requests while the API is down.
 *
 * After a failed load it makes them wait, as the SDK does for reads, and refreshes once when the
 * wait is over if any of them came during it. There is one gate per client.
 */
export class RefreshGate {
  private failure: Failure | null = null;
  /** The only timer: it marks the end of the wait after the last failure. */
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** A refresh was put off, so one has to run when the wait is over. */
  private retryDue = false;
  /** Loads the provider knows are running: preloads, hook reads and refreshes. */
  private readonly loads = new Set<Promise<void>>();
  private refreshesRunning = 0;
  /** The refresh that starts when `loads` have ended, shared by everyone who asks before that. */
  private next: Promise<void> | null = null;
  private stopped = false;
  private loadedOnce = false;

  /** `refresh` must run its load through `run()` and report how it went. */
  constructor(
    private readonly waitMs: number,
    private readonly refresh: (gate: RefreshGate) => Promise<void>
  ) {}

  /** The failure that no load has made up for yet. */
  get error(): Error | null {
    return this.failure?.error ?? null;
  }

  /** Whether a load has worked. The SDK keeps those rules when a later load fails. */
  get hasRules(): boolean {
    return this.loadedOnce;
  }

  /** Track a load, so an automatic refresh waits for its outcome instead of queueing behind it. */
  run(load: () => Promise<void>, isRefresh = false): Promise<void> {
    if (isRefresh) {
      this.refreshesRunning++;
    }

    const running = load().finally(() => {
      if (isRefresh) {
        this.refreshesRunning--;
      }

      this.loads.delete(settled);
    });
    const settled = running.then(noop, noop);
    this.loads.add(settled);

    return running;
  }

  /**
   * A load failed. The SDK keeps the error of a failed load, so the provider can see one failure
   * many times. Only a new one starts the wait, or an `attempt` of our own, whatever it threw.
   */
  failed(error: Error, attempt = false): void {
    if (!attempt && this.failure?.error === error) {
      return;
    }

    this.failure = { error, at: Date.now(), waited: false };
    this.startTimer(this.waitMs);
  }

  /** A preload or a read found no failure. Returns what `succeeded()` does. */
  loaded(): boolean {
    this.loadedOnce = true;

    // With no failure to make up for, a refresh can still be on its way, so nothing else changes
    return this.failure !== null && this.succeeded();
  }

  /** A load worked. Returns whether that made up for a refresh that was put off. */
  succeeded(): boolean {
    this.loadedOnce = true;
    const madeUp = this.retryDue;

    this.failure = null;
    this.retryDue = false;
    clearTimeout(this.timer);

    return madeUp;
  }

  /**
   * Put a refresh off if it can't have a request of its own now, because of the wait or because
   * a refresh is already on its way. It runs after the wait, unless a refresh works before that.
   */
  putOff(): boolean {
    if (!this.isWaiting() && this.refreshesRunning === 0 && this.next === null) {
      return false;
    }

    this.retryDue = true;
    return true;
  }

  /** Refresh for the foreground, the interval or the end of the wait. Nobody sees the outcome. */
  trigger(): void {
    if (!this.putOff()) {
      this.ask().catch(noop);
    }
  }

  /**
   * Refresh, or reject with the last failure during the wait. A refresh asked for while a load
   * is running starts when that has ended, and not at all if it failed. If the provider stopped
   * in the meantime there is nothing left to refresh: the call resolves without a request.
   */
  ask(): Promise<void> {
    if (this.failure !== null && this.isWaiting()) {
      this.retryDue = true;
      return Promise.reject(this.failure.error);
    }

    if (this.next !== null) {
      return this.next;
    }

    if (this.loads.size === 0) {
      this.retryDue = false;
      return this.refresh(this);
    }

    this.next = Promise.all(this.loads).then(() => {
      this.next = null;

      if (this.stopped && !this.isWaiting()) {
        // For `start()`, in case React shows the provider again
        this.retryDue = true;
        return undefined;
      }

      return this.ask();
    });

    return this.next;
  }

  /** The provider mounted. React can also run this again after `stop()` with the state kept. */
  start(): void {
    this.stopped = false;

    if (this.failure !== null && !this.failure.waited) {
      const left = this.waitMs - (Date.now() - this.failure.at);
      this.startTimer(Math.min(Math.max(left, 0), this.waitMs));
    } else if (this.retryDue) {
      this.trigger();
    }
  }

  /** The provider unmounted or has another client. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  /**
   * Both the timer and the clock can end the wait. The timer stands still while the system
   * suspends the app, and the clock can be set back.
   */
  private isWaiting(): boolean {
    if (this.failure === null || this.failure.waited) {
      return false;
    }

    const elapsed = Date.now() - this.failure.at;
    return elapsed >= 0 && elapsed < this.waitMs;
  }

  private startTimer(delay: number): void {
    clearTimeout(this.timer);

    if (this.stopped) {
      return;
    }

    this.timer = setTimeout(() => {
      if (this.failure !== null) {
        this.failure.waited = true;
      }

      if (this.retryDue) {
        this.trigger();
      }
    }, delay);
  }
}
