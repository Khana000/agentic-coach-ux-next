// One save at a time, keyed by the coaching session that produced it.
// A nothing-to-save result must not occupy the in-flight slot, and ending a
// newer session while an older POST is still running must not drop the newer one.

type Queued<T> = {
  epoch: number;
  promise: Promise<boolean | null>;
  start: () => void;
};

export class SessionSaveCoordinator<T> {
  private inflight: { epoch: number; promise: Promise<boolean | null> } | null = null;
  private queue: Queued<T>[] = [];

  submit(
    epoch: number,
    payload: T | null,
    execute: (payload: T) => Promise<boolean | null>
  ): Promise<boolean | null> {
    if (payload == null) return Promise.resolve(null);
    if (this.inflight?.epoch === epoch) return this.inflight.promise;
    const alreadyQueued = this.queue.find((item) => item.epoch === epoch);
    if (alreadyQueued) return alreadyQueued.promise;

    let start!: () => void;
    const promise = new Promise<boolean | null>((resolve) => {
      start = () => {
        const running = Promise.resolve()
          .then(() => execute(payload))
          .then(
            (value) => value,
            () => false as boolean | null
          );
        this.inflight = { epoch, promise };
        running.then((value) => {
          resolve(value);
          if (this.inflight?.promise === promise) this.inflight = null;
          const next = this.queue.shift();
          next?.start();
        });
      };
    });

    if (this.inflight) {
      this.queue.push({ epoch, promise, start });
      return promise;
    }
    start();
    return promise;
  }
}
