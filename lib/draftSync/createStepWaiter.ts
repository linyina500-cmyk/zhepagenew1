export function createStepWaiter(timeoutMs: number, TimeoutError: new (message: string) => Error) {
  return function waitFor<T>(work: () => Promise<T>, signal: AbortSignal | undefined, message: string): Promise<T> {
    signal?.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        callback();
      };
      const abort = () => finish(() => reject(signal?.reason));
      const timer = setTimeout(() => finish(() => reject(new TimeoutError(message))), timeoutMs);
      signal?.addEventListener("abort", abort, { once: true });
      Promise.resolve().then(() => {
        signal?.throwIfAborted();
        return work();
      }).then(
        (value) => finish(() => resolve(value)),
        (error: unknown) => finish(() => reject(error)),
      );
    });
  };
}
