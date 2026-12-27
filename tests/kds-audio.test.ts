import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playKdsChime, stopKdsChime } from "@/lib/kds-audio";

const REPO_ROOT = process.cwd();

describe("kds-audio louder & longer food order alert", () => {
  const createdOscillators: Array<{
    type: string;
    frequency: { value: number };
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
  }> = [];
  const createdGains: Array<{
    gain: {
      setValueAtTime: ReturnType<typeof vi.fn>;
      exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
    };
    connect: ReturnType<typeof vi.fn>;
  }> = [];

  beforeEach(() => {
    createdOscillators.length = 0;
    createdGains.length = 0;
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T10:00:00.000Z"));

    const mockCtx = {
      currentTime: 0,
      state: "running",
      destination: {},
      resume: vi.fn().mockResolvedValue(undefined),
      createDynamicsCompressor: vi.fn(() => ({
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 0 },
        connect: vi.fn(),
      })),
      createOscillator: vi.fn(() => {
        const osc = {
          type: "sine",
          frequency: { value: 0 },
          start: vi.fn(),
          stop: vi.fn(),
          connect: vi.fn(),
        };
        createdOscillators.push(osc);
        return osc;
      }),
      createGain: vi.fn(() => {
        const g = {
          gain: {
            setValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn(),
          },
          connect: vi.fn(),
        };
        createdGains.push(g);
        return g;
      }),
    };

    (globalThis as any).window = {
      AudioContext: vi.fn(function () {
        return mockCtx;
      }),
      localStorage: {
        getItem: vi.fn(() => "true"),
        setItem: vi.fn(),
      },
      addEventListener: vi.fn(),
    };
  });

  afterEach(() => {
    stopKdsChime();
    vi.useRealTimers();
    delete (globalThis as any).window;
  });

  it("plays 6 multi-note dual-layer bursts spanning over 4 seconds", () => {
    const played = playKdsChime({ force: true });
    expect(played).toBe(true);
    // 6 bursts * 4 notes * 2 layered oscillators (sawtooth + triangle) = 48 oscillators
    expect(createdOscillators).toHaveLength(48);

    const stopTimes = createdOscillators.map((o) => o.stop.mock.calls[0]?.[0] as number);
    const maxStopTime = Math.max(...stopTimes);
    expect(maxStopTime).toBeGreaterThan(4.0);

    const peakGains = createdGains.map((g) => g.gain.exponentialRampToValueAtTime.mock.calls[0]?.[0] as number);
    expect(Math.max(...peakGains)).toBeGreaterThanOrEqual(0.5);
  });

  it("deduplicates simultaneous triggers within 1.5s unless forced, and stops cleanly", () => {
    expect(playKdsChime({ force: true })).toBe(true);
    expect(playKdsChime()).toBe(false);

    vi.advanceTimersByTime(1600);
    expect(playKdsChime()).toBe(true);

    stopKdsChime();
    expect(createdOscillators.some((o) => o.stop.mock.calls.length >= 2)).toBe(true);
  });

  it("wires food_order alert sound into NotificationBell for all PMS screens", () => {
    const bellSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/notification-bell.tsx"), "utf8");
    expect(bellSrc).toContain("useKdsAudio");
    expect(bellSrc).toContain('entity_type === "food_order"');
    expect(bellSrc).toContain("triggerChimeIfEnabled()");
  });
});
