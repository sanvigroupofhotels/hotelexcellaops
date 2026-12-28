import {
  connectOpenAiRealtimeSideband,
  type SidebandSocketLike,
  type SidebandWebSocketFactory,
} from "@/lib/voice-inbound-server";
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
  status: "starting" | "connected" | "reconnecting" | "closed";
  reconnectAttempts: number;
  startedAtMs: number;
}

export interface VoiceSidebandDoDeps {
  db?: any;
  fetchFn?: typeof fetch;
  webSocketFactory?: SidebandWebSocketFactory;
  nowMs?: () => number;
  reconnectDelayMs?: number;
  maxReconnects?: number;
}

const SESSION_STORAGE_KEY = "voice_sideband_session";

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

  private getOpenAiApiKey(): string {
    return String(this.env?.OPENAI_API_KEY ?? process.env.OPENAI_API_KEY ?? "").trim();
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

      const sideband = await connectOpenAiRealtimeSideband({
        callId: session.callId,
        callSessionId: session.callSessionId,
        apiKey,
        db: this.deps.db,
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
      };
      await this.ctx.storage.put(SESSION_STORAGE_KEY, updated);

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
          await this.ctx.storage.deleteAlarm().catch(() => {});
          await this.ctx.storage.deleteAll().catch(() => {});
        } else {
          // Unexpected disconnect before maxCallSeconds: preserve session and schedule recovery alarm.
          await this.ctx.storage.put(SESSION_STORAGE_KEY, {
            ...current,
            status: "reconnecting",
          }).catch(() => {});
          await this.ctx.storage.setAlarm(Math.min(current.expiresAtMs, nowMs + 2000)).catch(() => {});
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

      const expiresAtMs = existing?.callId === callId
        ? Math.max(existing.expiresAtMs, nowMs + maxCallSeconds * 1000)
        : nowMs + maxCallSeconds * 1000;

      const session: PersistedSidebandSession = {
        callId,
        callSessionId,
        propertyId,
        maxCallSeconds,
        expiresAtMs,
        status: "starting",
        reconnectAttempts: existing?.reconnectAttempts ?? 0,
        startedAtMs: existing?.startedAtMs ?? nowMs,
      };

      await this.ctx.storage.put(SESSION_STORAGE_KEY, session);
      await this.ctx.storage.setAlarm(expiresAtMs);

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
        });
        return Response.json({ ok: false, error: msg }, { status: 502 });
      }
    }

    return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  }

  /**
   * Handles both DO restart recovery (reconnects if before expiresAtMs and no active socket)
   * and maxCallSeconds call termination cleanup.
   */
  async alarm(): Promise<void> {
    const session = await this.ctx.storage.get<PersistedSidebandSession>(SESSION_STORAGE_KEY);
    if (!session) return;

    const nowMs = this.now();
    if (nowMs >= session.expiresAtMs || session.status === "closed") {
      await this.cleanupStorageAndSocket();
      return;
    }

    if (!this.activeSideband) {
      try {
        await this.connectAndAttach({
          ...session,
          reconnectAttempts: session.reconnectAttempts + 1,
        });
        await this.ctx.storage.setAlarm(session.expiresAtMs);
      } catch {
        // Keep bounded recovery state until expiresAtMs
        await this.ctx.storage.setAlarm(Math.min(session.expiresAtMs, nowMs + 1000));
      }
    }
  }
}
