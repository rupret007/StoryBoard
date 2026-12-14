/**
 * Shutdown must finish even when a dependency is down. ioredis queues `quit()`
 * until it reconnects, so an unreachable Redis would otherwise hold SIGTERM open.
 */

export const SHUTDOWN_STEP_MS = 3000;
export const SHUTDOWN_DEADLINE_MS = 8000;

type ClosableRedis = {
  status: string;
  quit: () => Promise<unknown>;
  disconnect: () => void;
};

/** Waits for `promise` for at most `ms`. Resolves true if it settled in time, and never rejects. */
export function withDeadline(promise: PromiseLike<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    const settled = () => {
      clearTimeout(timer);
      resolve(true);
    };
    promise.then(settled, settled);
  });
}

/** Sends QUIT only to a ready client, and drops the connection otherwise. Never throws. */
export async function closeRedisQuietly(client: ClosableRedis | undefined, timeoutMs = SHUTDOWN_STEP_MS): Promise<void> {
  if (!client) return;
  try {
    let quit = false;
    if (client.status === "ready") {
      await withDeadline(client.quit().then(() => { quit = true; }), timeoutMs);
    }
    if (!quit) client.disconnect();
  } catch {
    // A connection that cannot be closed must not stop the process from exiting.
  }
}

type SignalSource = { once: (signal: "SIGTERM" | "SIGINT", listener: () => void) => unknown };

/**
 * Backstop for hooks that never return. `once` matters: Nest re-raises the
 * signal after its hooks, and that second one must reach the default handler.
 */
export function armShutdownDeadline(
  onExpired: () => void,
  ms = SHUTDOWN_DEADLINE_MS,
  signals: SignalSource = process
): void {
  let armed = false;
  const arm = () => {
    if (armed) return;
    armed = true;
    setTimeout(onExpired, ms).unref();
  };
  signals.once("SIGTERM", arm);
  signals.once("SIGINT", arm);
}
