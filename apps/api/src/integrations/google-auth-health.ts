/**
 * Detects when Google has revoked a band's refresh token (an app in Google
 * "Testing" mode expires them about every 7 days; a user can also remove
 * access). The connection is then marked `reconnect_required` so the owner
 * sees a clear Reconnect prompt instead of silent failures.
 */
export const GOOGLE_RECONNECT_REQUIRED_STATUS = "reconnect_required";

type MaybeGoogleError = {
  message?: unknown;
  response?: { data?: { error?: unknown } | unknown } | undefined;
};

export function isGoogleGrantRevoked(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as MaybeGoogleError;
  const data = e.response?.data;
  if (data && typeof data === "object" && (data as { error?: unknown }).error === "invalid_grant") return true;
  return typeof e.message === "string" && /\binvalid_grant\b/.test(e.message);
}

/**
 * Wraps an adapter so any async method that fails with a revoked grant calls
 * `onRevoked` once, then rethrows the original error unchanged. Other errors
 * and successful calls pass straight through.
 */
export function withGoogleAuthHealth<T extends object>(adapter: T, onRevoked: () => Promise<unknown>): T {
  let reported = false;
  return new Proxy(adapter, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const out = (value as (...a: unknown[]) => unknown).apply(target, args);
        if (!out || typeof (out as Promise<unknown>).then !== "function") return out;
        return (out as Promise<unknown>).catch(async (err: unknown) => {
          if (!reported && isGoogleGrantRevoked(err)) {
            reported = true;
            try {
              await onRevoked();
            } catch {
              /* marking is best-effort; the original error still surfaces */
            }
          }
          throw err;
        });
      };
    }
  });
}
