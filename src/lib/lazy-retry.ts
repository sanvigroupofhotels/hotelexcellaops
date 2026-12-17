import { lazy, type ComponentType } from "react";

/**
 * Wraps React.lazy so a stale Vite chunk 404 after a production deploy
 * triggers a one-time page reload to fetch the latest asset manifest.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    const hasRetried =
      typeof window !== "undefined" &&
      Boolean(window.sessionStorage.getItem("chunk_reload_retry"));
    try {
      const mod = await factory();
      if (typeof window !== "undefined") {
        window.sessionStorage.removeItem("chunk_reload_retry");
      }
      return mod;
    } catch (error) {
      if (!hasRetried && typeof window !== "undefined") {
        window.sessionStorage.setItem("chunk_reload_retry", "true");
        window.location.reload();
        return new Promise<{ default: T }>(() => {});
      }
      if (typeof window !== "undefined") {
        window.sessionStorage.removeItem("chunk_reload_retry");
      }
      throw error;
    }
  });
}
