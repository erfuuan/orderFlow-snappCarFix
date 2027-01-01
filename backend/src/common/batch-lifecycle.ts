/** Tracks one batch at a time and lets shutdown wait for in-flight work. */
export class BatchLifecycle {
  private running = false;
  private shuttingDown = false;
  private readonly inFlight = new Set<Promise<void>>();

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  async run(batch: () => Promise<void>): Promise<void> {
    if (this.shuttingDown || this.running) return;
    this.running = true;
    let execution!: Promise<void>;
    execution = batch().finally(() => {
      this.running = false;
      this.inFlight.delete(execution);
    });
    this.inFlight.add(execution);
    await execution;
  }

  beginShutdown(): void {
    this.shuttingDown = true;
  }

  async waitForShutdown(timeoutMs: number): Promise<void> {
    const finished = Promise.allSettled(this.inFlight);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        finished,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
