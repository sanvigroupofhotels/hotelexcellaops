import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  assertValidVoiceTransferTransition,
  chunkPcmForExotel,
  encodeExotelClearFrame,
  encodeExotelMediaFrame,
  getExotelFrameBytes,
  getExotelRecommendedChunkBytes,
  mapExotelDialStatusToTransferOutcome,
  verifyExotelCallback,
  verifyOpenAiStandardWebhook,
} from "@/lib/voice-provider-adapter";
import { verifyPublicVoiceWebhook } from "@/routes/api/public/voice-inbound";

describe("Phase 2 Milestone 1 — OpenAI Standard Webhooks Verification", () => {
  const rawSecretBytes = Buffer.from("super-secret-signing-key-32bytes", "utf8");
  const whsecSecret = `whsec_${rawSecretBytes.toString("base64")}`;
  const nowSec = 1_750_000_000;

  function signStandardWebhook(id: string, ts: number, body: string, keyBytes = rawSecretBytes) {
    const sig = createHmac("sha256", keyBytes).update(`${id}.${ts}.${body}`).digest("base64");
    return `v1,${sig}`;
  }

  it("verifies valid raw-body HMAC-SHA256 and supports comma-separated rotation secrets", async () => {
    const rawBody = '{"type":"realtime.call.incoming","data":{"call_id":"rtc_123"}}';
    const sig = signStandardWebhook("msg_1", nowSec, rawBody);
    const req = new Request("https://ops.hotelexcella.in/api/public/voice-inbound", {
      method: "POST",
      headers: {
        "webhook-id": "msg_1",
        "webhook-timestamp": String(nowSec),
        "webhook-signature": sig,
      },
    });

    const res = await verifyOpenAiStandardWebhook(req, rawBody, {
      secretsRaw: `whsec_b2xkX3NlY3JldA==,${whsecSecret}`,
      nowSeconds: nowSec + 30,
    });
    expect(res).toEqual({
      ok: true,
      providerKey: "openai_sip",
      scheme: "openai_standard_webhooks",
    });
  });

  it("rejects whitespace-tampered raw bodies and stale timestamps", async () => {
    const rawBody = '{"type":"realtime.call.incoming"}';
    const sig = signStandardWebhook("msg_2", nowSec, rawBody);

    const tamperedReq = new Request("https://ops.hotelexcella.in/api/public/voice-inbound", {
      method: "POST",
      headers: {
        "webhook-id": "msg_2",
        "webhook-timestamp": String(nowSec),
        "webhook-signature": sig,
      },
    });
    const tamperedRes = await verifyOpenAiStandardWebhook(
      tamperedReq,
      '{ "type": "realtime.call.incoming" }',
      { secretsRaw: whsecSecret, nowSeconds: nowSec },
    );
    expect(tamperedRes.ok).toBe(false);
    expect(tamperedRes.reason).toBe("signature_mismatch");

    const staleRes = await verifyOpenAiStandardWebhook(tamperedReq, rawBody, {
      secretsRaw: whsecSecret,
      nowSeconds: nowSec + 301,
    });
    expect(staleRes.ok).toBe(false);
    expect(staleRes.reason).toBe("stale_timestamp");
  });
});

describe("Phase 2 Milestone 1 — Exotel Callback Authentication & Edge IP Allowlist", () => {
  it("verifies X-Exotel-Signature raw-body HMAC-SHA256 and rejects tampered payloads", async () => {
    const secret = "exotel_hmac_secret_1234567890abcdef";
    const rawBody = '{"CallSid":"exo_1","To":"+918912345001"}';
    const hex = createHmac("sha256", secret).update(rawBody).digest("hex");

    const req = new Request("https://ops.hotelexcella.in/api/public/voice-inbound", {
      method: "POST",
      headers: { "x-exotel-signature": `sha256=${hex}` },
    });

    const okRes = await verifyExotelCallback(req, rawBody, { hmacSecretsRaw: secret });
    expect(okRes).toEqual({ ok: true, providerKey: "exotel", scheme: "exotel_hmac" });

    const badRes = await verifyExotelCallback(req, `${rawBody} `, { hmacSecretsRaw: secret });
    expect(badRes.ok).toBe(false);
    expect(badRes.reason).toBe("signature_mismatch");
  });

  it("requires dedicated x-voice-callback-token header for classic App Bazaar callbacks and ignores X-Forwarded-For", async () => {
    const token = "high_entropy_exotel_callback_token_9876543210";
    const rawBody = '{"provider_key":"exotel","CallSid":"exo_2"}';

    const validReq = new Request("https://ops.hotelexcella.in/api/public/voice-inbound", {
      method: "POST",
      headers: {
        "x-voice-callback-token": token,
        "cf-connecting-ip": "13.234.10.5",
      },
    });
    const okRes = await verifyExotelCallback(validReq, rawBody, {
      callbackTokensRaw: `old_token,${token}`,
      allowedIpsRaw: "13.234.10.5",
    });
    expect(okRes).toEqual({ ok: true, providerKey: "exotel", scheme: "exotel_callback_token" });

    // Spoofing X-Forwarded-For must NOT bypass cf-connecting-ip check.
    const spoofedIpReq = new Request("https://ops.hotelexcella.in/api/public/voice-inbound", {
      method: "POST",
      headers: {
        "x-voice-callback-token": token,
        "x-forwarded-for": "13.234.10.5",
        "cf-connecting-ip": "198.51.100.44",
      },
    });
    const ipBlocked = await verifyExotelCallback(spoofedIpReq, rawBody, {
      callbackTokensRaw: token,
      allowedIpsRaw: "13.234.10.5",
    });
    expect(ipBlocked.ok).toBe(false);
    expect(ipBlocked.reason).toBe("ip_not_allowed");

    // Non-HTTPS non-localhost transport is rejected.
    const insecureReq = new Request("http://ops.hotelexcella.in/api/public/voice-inbound", {
      method: "POST",
      headers: { "x-voice-callback-token": token },
    });
    const insecureRes = await verifyExotelCallback(insecureReq, rawBody, { callbackTokensRaw: token });
    expect(insecureRes.ok).toBe(false);
    expect(insecureRes.reason).toBe("insecure_transport");
  });

  it("dispatches verifyPublicVoiceWebhook to the matching provider verifier", async () => {
    const token = "exotel_tok_abc123";
    const req = new Request("https://ops.hotelexcella.in/api/public/voice-inbound", {
      method: "POST",
      headers: { "x-voice-callback-token": token },
    });
    const res = await verifyPublicVoiceWebhook(
      req,
      '{"provider_key":"exotel"}',
      { provider_key: "exotel" },
      { exotelCallbackTokens: token },
    );
    expect(res.ok).toBe(true);
    expect(res.scheme).toBe("exotel_callback_token");
  });
});

describe("Phase 2 Milestone 1 — Exotel Sample-Rate-Aware Audio Framing & Transfer State Machine", () => {
  it("computes exact 20ms frame sizes and 100ms recommended chunks for 8kHz, 16kHz, and 24kHz", () => {
    expect(getExotelFrameBytes(8000)).toBe(320);
    expect(getExotelFrameBytes(16000)).toBe(640);
    expect(getExotelFrameBytes(24000)).toBe(960);

    expect(getExotelRecommendedChunkBytes(8000)).toBe(1600);
    expect(getExotelRecommendedChunkBytes(16000)).toBe(3200);
    expect(getExotelRecommendedChunkBytes(24000)).toBe(4800);
  });

  it("chunks PCM16 cleanly into 20ms-aligned frames and preserves trailing remainder bytes", () => {
    // 3,500 bytes at 16kHz (640B/frame): 1st chunk = 3,200B (5 frames), remainder = 300B
    const input = new Uint8Array(3500).fill(7);
    const { chunks, remainder } = chunkPcmForExotel(input, 16000, 5);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].length).toBe(3200);
    expect(remainder.length).toBe(300);

    const encoded = JSON.parse(encodeExotelMediaFrame(chunks[0], 16000, "stream_1"));
    expect(encoded.event).toBe("media");
    expect(encoded.stream_sid).toBe("stream_1");
    expect(typeof encoded.media.payload).toBe("string");

    expect(() => encodeExotelMediaFrame(new Uint8Array(300), 16000, "stream_1")).toThrow();
    expect(JSON.parse(encodeExotelClearFrame("stream_1"))).toEqual({
      event: "clear",
      stream_sid: "stream_1",
    });
  });

  it("enforces transfer state machine transitions and cautious Exotel DialCallStatus mapping", () => {
    expect(() => assertValidVoiceTransferTransition("target_identified", "transfer_requested")).not.toThrow();
    expect(() => assertValidVoiceTransferTransition("transfer_requested", "transfer_initiated")).not.toThrow();
    expect(() => assertValidVoiceTransferTransition("transfer_initiated", "connected")).not.toThrow();
    expect(() => assertValidVoiceTransferTransition("target_identified", "connected")).toThrow();

    expect(mapExotelDialStatusToTransferOutcome("answered", 12)).toBe("connected");
    expect(mapExotelDialStatusToTransferOutcome("completed", 0)).toBe("failed");
    expect(mapExotelDialStatusToTransferOutcome("completed", null)).toBe("failed");
    expect(mapExotelDialStatusToTransferOutcome("completed", 18)).toBe("connected");
    expect(mapExotelDialStatusToTransferOutcome("no-answer", 0)).toBe("timed_out");
    expect(mapExotelDialStatusToTransferOutcome("busy", 0)).toBe("timed_out");
  });
});
