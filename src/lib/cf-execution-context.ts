import { AsyncLocalStorage } from "node:async_hooks";

export interface CfExecutionContextLike {
  waitUntil?: (promise: Promise<unknown>) => void;
}

const cfCtxStorage = new AsyncLocalStorage<CfExecutionContextLike>();

export function runWithExecutionContext<T>(
  ctx: CfExecutionContextLike | undefined,
  fn: () => T,
): T {
  if (!ctx) return fn();
  return cfCtxStorage.run(ctx, fn);
}

export function getExecutionWaitUntil(): ((promise: Promise<unknown>) => void) | undefined {
  const ctx = cfCtxStorage.getStore();
  return typeof ctx?.waitUntil === "function" ? ctx.waitUntil.bind(ctx) : undefined;
}
