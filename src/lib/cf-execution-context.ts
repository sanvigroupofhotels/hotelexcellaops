import { AsyncLocalStorage } from "node:async_hooks";

export interface DurableObjectStubLike {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

export interface CfWorkerEnvLike {
  VOICE_SIDEBAND_DO?: DurableObjectNamespaceLike;
  OPENAI_API_KEY?: string;
  [key: string]: unknown;
}

export interface CfExecutionContextLike {
  waitUntil?: (promise: Promise<unknown>) => void;
}

interface CfWorkerStore {
  ctx?: CfExecutionContextLike;
  env?: CfWorkerEnvLike;
}

const cfCtxStorage = new AsyncLocalStorage<CfWorkerStore>();

export function runWithWorkerContext<T>(
  ctx: CfExecutionContextLike | undefined,
  env: CfWorkerEnvLike | undefined,
  fn: () => T,
): T {
  return cfCtxStorage.run({ ctx, env }, fn);
}

export function runWithExecutionContext<T>(
  ctx: CfExecutionContextLike | undefined,
  fn: () => T,
): T {
  if (!ctx) return fn();
  return cfCtxStorage.run({ ctx }, fn);
}

export function getExecutionWaitUntil(): ((promise: Promise<unknown>) => void) | undefined {
  const ctx = cfCtxStorage.getStore()?.ctx;
  return typeof ctx?.waitUntil === "function" ? ctx.waitUntil.bind(ctx) : undefined;
}

export function getWorkerEnv(): CfWorkerEnvLike | undefined {
  return cfCtxStorage.getStore()?.env;
}

export async function resolveWorkerEnv(): Promise<CfWorkerEnvLike | undefined> {
  const fromAls = cfCtxStorage.getStore()?.env;
  if (fromAls) return fromAls;
  try {
    const cfWorkersSpecifier = "cloudflare:workers";
    const mod = await import(/* @vite-ignore */ cfWorkersSpecifier);
    return (mod as { env?: CfWorkerEnvLike })?.env;
  } catch {
    return undefined;
  }
}
