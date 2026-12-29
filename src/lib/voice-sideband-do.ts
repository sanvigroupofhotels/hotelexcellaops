import {
  connectOpenAiRealtimeSideband,
  type SidebandSocketLike,
  type SidebandWebSocketFactory,
} from "@/lib/voice-inbound-server";
import { createVoiceSidebandBridgeClient, type VoiceSidebandBridgeClient } from "@/lib/voice-bridge-server";
import type { CfWorkerEnvLike } from "@/lib/cf-execution-context";

export interface DurableObjectStorageLike {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T = unknown>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  deleteAll(): Promise<void>;
  setAlarm(scheduledTime: number | Date): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface DurableObjectStateLike {
  storage: DurableObjectStorageLike;
  waitUntil?(promise: Promise<unknown>): void;
}

export interface PersistedSidebandSession {
  callId: string;
  callSessionId: string;
  propertyId: string;
  maxCallSeconds: number;
  expiresAtMs: number;
  status: "starting" | "connected" | "reconnecting" | "failed" | "closed";
  reconnectAttempts: number;
  lastError?: string | null;
  startedAtMs: number;
}

export interface VoiceSidebandDoDeps {
  db?: any;
  fetchFn?: typeof fetch;
  webSocketFactory?: SidebandWebSocketFactory;
  nowMs?: () => number;
  reconnectDelayMs?: number;
  maxReconnects?: number;
  /** Interval for intermediate restart-recovery/health alarms while call is active (default 15_000 ms). */
  recoveryIntervalMs?: number;
  /** Maximum persisted DO recovery attempts before terminal failure state (default 5). */
  maxRecoveryAttempts?: number;
  /** Base backoff in ms for failed DO alarm recovery retries (default 1_000 ms, capped at 30_000 ms). */
  baseRetryBackoffMs?: number;
}

const SESSION_STORAGE_KEY = "voice_sideband_session";
const DEFAULT_RECOVERY_INTERVAL_MS = 15_000;
const DEFAULT_MAX_RECOVERY_ATTEMPTS = 5;
const DEFAULT_BASE_RETRY_BACKOFF_MS = 1_000;
const MAX_RETRY_BACKOFF_MS = 30_000;

/**
 * Persistent Cloudflare Durable Object owning a single accepted OpenAI Realtime SIP
 * sideband WebSocket for the full duration of a phone call (not capped by 30s waitUntil).
 * Never stores API keys or secrets in Durable Object storage.
 */
export class VoiceSidebandSessionDO {
  private readonly ctx: DurableObjectStateLike;
  private readonly env: CfWorkerEnvLike;
  private readonly deps: VoiceSidebandDoDeps;
  private activeSideband: {
    socket: SidebandSocketLike;
    done: Promise<void>;
    wasCleanClose?: () => boolean;
    close: () => void;
  } | null = null;
  private activeCallId: string | null = null;
  private connectInFlight: Promise<void> | null = null;

  constructor(
    ctx: DurableObjectStateLike,
    env: CfWorkerEnvLike = {},
    deps: VoiceSidebandDoDeps = {},
  ) {
    this.ctx = ctx;
    this.env = env;
    this.deps = deps;
  }

  private now(): number {
    return this.deps.nowMs ? this.deps.nowMs() : Date.now();
  }

  private recoveryIntervalMs(): number {
    return Math.max(100, this.deps.recoveryIntervalMs ?? DEFAULT_RECOVERY_INTERVAL_MS);
  }

  private maxRecoveryAttempts(): number {
    return Math.max(1, this.deps.maxRecoveryAttempts ?? DEFAULT_MAX_RECOVERY_ATTEMPTS);
  }

  private baseRetryBackoffMs(): number {
    return Math.max(50, this.deps.baseRetryBackoffMs ?? DEFAULT_BASE_RETRY_BACKOFF_MS);
  }

  private nextHealthAlarmMs(nowMs: number, expiresAtMs: number): number {
    return Math.min(expiresAtMs, nowMs + this.recoveryIntervalMs());
  }

  private nextRetryBackoffMs(attemptNumber: number): number {
    const exp = Math.min(10, Math.max(0, attemptNumber - 1));
    return Math.min(MAX_RETRY_BACKOFF_MS, this.baseRetryBackoffMs() * 2 ** exp);
  }

  private getOpenAiApiKey(): string {
    return String(this.env?.OPENAI_API_KEY ?? process.env.OPENAI_API_KEY ?? "").trim();
  }

  private getBridgeClient(): VoiceSidebandBridgeClient | null {
    const bridgeUrl = String(
      (this.env as Record<string, unknown> | undefined)?.VOICE_SIDEBAND_BRIDGE_URL ??
        process.env.VOICE_SIDEBAND_BRIDGE_URL ??
        "",
    ).trim();
    const bridgeSecret = String(
      (this.env as Record<string, unknown> | undefined)?.VOICE_SIDEBAND_BRIDGE_SECRET ??
        process.env.VOICE_SIDEBAND_BRIDGE_SECRET ??
        "",
    ).trim();
    if (!bridgeUrl || !bridgeSecret) return null;
    return createVoiceSidebandBridgeClient({
      bridgeUrl,
      bridgeSecret,
      fetchFn: this.deps.fetchFn,
    });
  }

  private async cleanupStorageAndSocket(): Promise<void> {
    if (this.activeSideband) {
      try {
        this.activeSideband.close();
      } catch {
        // ignore
      }
      this.activeSideband = null;
    }
    this.activeCallId = null;
    await this.ctx.storage.deleteAlarm().catch(() => {});
    await this.ctx.storage.deleteAll().catch(() => {});
  }

  private async connectAndAttach(session: PersistedSidebandSession): Promise<void> {
    if (this.connectInFlight && this.activeCallId === session.callId) {
      return this.connectInFlight;
    }
    this.activeCallId = session.callId;
    const run = (async () => {
      const apiKey = this.getOpenAiApiKey();
      if (!apiKey) {
        throw new Error("openai_api_key_not_configured");
      }

      const remainingSeconds = Math.max(
        1,
        Math.ceil((session.expiresAtMs - this.now()) / 1000),
      );

      const bridgeClient = this.getBridgeClient();
      const sideband = await connectOpenAiRealtimeSideband({
        callId: session.callId,
        callSessionId: session.callSessionId,
        apiKey,
        db: this.deps.db,
        ...(bridgeClient
          ? {
              toolExecutor: (toolName: string, toolArgs: Record<string, unknown>) =>
                bridgeClient.executeTool({
                  callSessionId: session.callSessionId,
                  propertyId: session.propertyId,
                  toolName,
                  toolArgs,
                }),
            }
          : {}),
        fetchFn: this.deps.fetchFn,
        webSocketFactory: this.deps.webSocketFactory,
        maxCallSeconds: remainingSeconds,
        maxReconnects: this.deps.maxReconnects ?? 2,
        reconnectDelayMs: this.deps.reconnectDelayMs ?? 250,
      });

      this.activeSideband = sideband;
      this.activeCallId = session.callId;

      const updated: PersistedSidebandSession = {
        ...session,
        status: "connected",
        lastError: null,
      };
      await this.ctx.storage.put(SESSION_STORAGE_KEY, updated);
      await this.ctx.storage.setAlarm(this.nextHealthAlarmMs(this.now(), session.expiresAtMs));

      const lifecycle = sideband.done.then(async () => {
        if (this.activeSideband === sideband) {
          this.activeSideband = null;
          this.activeCallId = null;
        }
        const current = await this.ctx.storage.get<PersistedSidebandSession>(SESSION_STORAGE_KEY);
        if (!current || current.callId !== session.callId) return;

        const clean = sideband.wasCleanClose?.() ?? false;
        const nowMs = this.now();
        if (clean || nowMs >= current.expiresAtMs) {
          if (bridgeClient) {
            await bridgeClient
              .finalizeCall({
                callSessionId: session.callSessionId,
                propertyId: session.propertyId,
                status: "completed",
              })
              .catch(() => {});
          }
          await this.ctx.storage.deleteAlarm().catch(() => {});
          await this.ctx.storage.deleteAll().catch(() => {});
        } else if (current.status !== "failed") {
          // Unexpected disconnect before maxCallSeconds: preserve session and schedule bounded recovery alarm.
          const backoff = this.nextRetryBackoffMs(Math.max(1, current.reconnectAttempts));
          await this.ctx.storage
            .put(SESSION_STORAGE_KEY, {
              ...current,
              status: "reconnecting",
              lastError: "unexpected_socket_disconnect",
            })
            .catch(() => {});
          await this.ctx.storage
            .setAlarm(Math.min(current.expiresAtMs, nowMs + backoff))
            .catch(() => {});
        }
      });

      this.ctx.waitUntil?.(lifecycle);
    })();

    this.connectInFlight = run;
    try {
      await run;
    } finally {
      if (this.connectInFlight === run) {
        this.connectInFlight = null;
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/status") {
      const session = await this.ctx.storage.get<PersistedSidebandSession>(SESSION_STORAGE_KEY);
      return Response.json({
        ok: true,
        active: Boolean(this.activeSideband),
        session: session ?? null,
      });
    }

    if (request.method === "POST" && url.pathname === "/stop") {
      await this.cleanupStorageAndSocket();
      return Response.json({ ok: true, stopped: true });
    }

    if (request.method === "POST" && url.pathname === "/start") {
      let body: any;
      try {
        body = await request.json();
      } catch {
        return Response.json({ ok: false, error: "invalid_json" }, { status: 400 });
      }

      const callId = String(body?.callId ?? "").trim();
      const callSessionId = String(body?.callSessionId ?? "").trim();
      const propertyId = String(body?.propertyId ?? "").trim();
      const maxCallSecondsRaw = Number(body?.maxCallSeconds ?? 600);
      const maxCallSeconds =
        Number.isFinite(maxCallSecondsRaw) && maxCallSecondsRaw > 0
          ? Math.min(3600, Math.max(10, Math.round(maxCallSecondsRaw)))
          : 600;

      if (!callId || !callSessionId || !propertyId) {
        return Response.json(
          { ok: false, error: "missing_sideband_identifiers" },
          { status: 400 },
        );
      }

      const existing = await this.ctx.storage.get<PersistedSidebandSession>(SESSION_STORAGE_KEY);
      if (existing && existing.propertyId !== propertyId) {
        return Response.json({ ok: false, error: "property_mismatch" }, { status: 403 });
      }

      const nowMs = this.now();
      if (
        existing &&
        existing.callId === callId &&
        existing.callSessionId === callSessionId &&
        this.connectInFlight &&
        this.activeCallId === callId
      ) {
        try {
          await this.connectInFlight;
          return Response.json({
            ok: true,
            deduplicated: true,
            status: "connected",
            callId,
            callSessionId,
            propertyId,
            expiresAtMs: existing.expiresAtMs,
          });
        } catch (err: any) {
          return Response.json(
            { ok: false, error: String(err?.message || "sideband_connect_failed").slice(0, 160) },
            { status: 502 },
          );
        }
      }
      if (
        existing &&
        existing.callId === callId &&
        existing.callSessionId === callSessionId &&
        this.activeSideband &&
        this.activeCallId === callId &&
        nowMs < existing.expiresAtMs
      ) {
        return Response.json({
          ok: true,
          deduplicated: true,
          status: existing.status,
          callId,
          callSessionId,
          propertyId,
          expiresAtMs: existing.expiresAtMs,
        });
      }

      const expiresAtMs =
        existing?.callId === callId
          ? Math.max(existing.expiresAtMs, nowMs + maxCallSeconds * 1000)
          : nowMs + maxCallSeconds * 1000;

      const session: PersistedSidebandSession = {
        callId,
        callSessionId,
        propertyId,
        maxCallSeconds,
        expiresAtMs,
        status: "starting",
        reconnectAttempts: existing?.callId === callId ? existing.reconnectAttempts : 0,
        lastError: null,
        startedAtMs: existing?.startedAtMs ?? nowMs,
      };

      await this.ctx.storage.put(SESSION_STORAGE_KEY, session);
      // Schedule intermediate restart-recovery/health alarm before expiresAtMs
      await this.ctx.storage.setAlarm(this.nextHealthAlarmMs(nowMs, expiresAtMs));

      try {
        await this.connectAndAttach(session);
        return Response.json({
          ok: true,
          status: "connected",
          callId,
          callSessionId,
          propertyId,
          expiresAtMs,
        });
      } catch (err: any) {
        const msg = String(err?.message || "sideband_connect_failed").slice(0, 160);
        await this.ctx.storage.put(SESSION_STORAGE_KEY, {
          ...session,
          status: "reconnecting",
          lastError: msg,
        });
        return Response.json({ ok: false, error: msg }, { status: 502 });
      }
    }

    return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  }

  /**
   * Handles intermediate health checks, DO restart recovery (reconnects if before expiresAtMs
   * and no active socket, with persisted bounded retries + exponential backoff), and expiry cleanup.
   */
  async alarm(): Promise<void> {
    const session = await this.ctx.storage.get<PersistedSidebandSession>(SESSION_STORAGE_KEY);
    if (!session) return;

    const nowMs = this.now();
    if (nowMs >= session.expiresAtMs || session.status === "closed") {
      await this.cleanupStorageAndSocket();
      return;
    }

    if (session.status === "failed") {
      // Terminal failure preserved until expiry so /status can report it; clean up at expiry.
      await this.ctx.storage.setAlarm(session.expiresAtMs);
      return;
    }

    if (this.connectInFlight && this.activeCallId === session.callId) {
      await this.connectInFlight.catch(() => {});
      await this.ctx.storage.setAlarm(this.nextHealthAlarmMs(this.now(), session.expiresAtMs));
      return;
    }

    if (this.activeSideband) {
      await this.ctx.storage.setAlarm(this.nextHealthAlarmMs(nowMs, session.expiresAtMs));
      return;
    }

    const maxAttempts = this.maxRecoveryAttempts();
    if (session.reconnectAttempts >= maxAttempts) {
      await this.ctx.storage.put(SESSION_STORAGE_KEY, {
        ...session,
        status: "failed",
        lastError: session.lastError ?? "max_recovery_attempts_exhausted",
      });
      await this.ctx.storage.setAlarm(session.expiresAtMs);
      return;
    }

    const nextAttempts = session.reconnectAttempts + 1;
    const attemptSession: PersistedSidebandSession = {
      ...session,
      status: "reconnecting",
      reconnectAttempts: nextAttempts,
    };
    // 1. Persist incremented reconnectAttempts and retry state BEFORE attempting reconnection
    await this.ctx.storage.put(SESSION_STORAGE_KEY, attemptSession);
    // 2. Pre-arm bounded retry alarm (or expiry cleanup on final attempt) so a crash during connectAndAttach
    //    never leaves the session without a future alarm.
    const preArmedAlarmMs =
      nextAttempts >= maxAttempts
        ? session.expiresAtMs
        : Math.min(session.expiresAtMs, nowMs + this.nextRetryBackoffMs(nextAttempts));
    await this.ctx.storage.setAlarm(preArmedAlarmMs);

    try {
      // 3. On success, connectAndAttach replaces preArmedAlarmMs with the 15s health alarm.
      await this.connectAndAttach(attemptSession);
    } catch (err: any) {
      const msg = String(err?.message || "sideband_recovery_failed").slice(0, 160);
      if (nextAttempts >= maxAttempts) {
        await this.ctx.storage.put(SESSION_STORAGE_KEY, {
          ...attemptSession,
          status: "failed",
          lastError: msg,
        });
        await this.ctx.storage.setAlarm(session.expiresAtMs);
      } else {
        const backoffMs = this.nextRetryBackoffMs(nextAttempts);
        await this.ctx.storage.put(SESSION_STORAGE_KEY, {
          ...attemptSession,
          status: "reconnecting",
          lastError: msg,
        });
        await this.ctx.storage.setAlarm(Math.min(session.expiresAtMs, this.now() + backoffMs));
      }
    }
  }
}
