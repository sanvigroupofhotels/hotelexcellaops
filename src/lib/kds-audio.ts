import { useCallback, useEffect, useRef, useState } from "react";

export const KDS_SOUND_PREF_KEY = "heos-kds-sound-enabled";

let sharedAudioCtx: AudioContext | null = null;
let listenersBound = false;
let activeNodes: Array<{ stop: () => void }> = [];
let lastChimeStartedAt = 0;

export const KDS_CHIME_BASE_NOTES = [523, 659] as const;
const ALERT_BURST_NOTES = [...KDS_CHIME_BASE_NOTES, 784, 1046.5] as const;
const DEFAULT_ALERT_BURSTS = 6;
const CHIME_DEDUPE_WINDOW_MS = 1500;

function getOrCreateAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx = window.AudioContext || (window as any).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

export function resumeKdsAudioContext(): boolean {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return false;
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }
  return ctx.state === "running";
}

function bindFirstGestureUnlock() {
  if (typeof window === "undefined" || listenersBound) return;
  listenersBound = true;
  const unlock = () => {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
  };
  const events: Array<keyof WindowEventMap> = ["pointerdown", "keydown", "touchstart", "touchend", "click"];
  events.forEach((ev) => window.addEventListener(ev, unlock, { passive: true }));
}

export function getKdsSoundEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(KDS_SOUND_PREF_KEY);
    if (raw === "false" || raw === "0") return false;
    return true;
  } catch {
    return true;
  }
}

export function setKdsSoundEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(KDS_SOUND_PREF_KEY, enabled ? "true" : "false");
  } catch {
    // Ignore storage quota / private mode issues
  }
}

export function stopKdsChime(): void {
  const nodes = activeNodes;
  activeNodes = [];
  for (const node of nodes) {
    try {
      node.stop();
    } catch {
      // Ignore already-stopped oscillators
    }
  }
}

/**
 * Synthesizes a loud, attention-grabbing multi-burst food-order alert chime
 * (built on 523Hz C5 -> 659Hz E5 -> 784Hz G5 -> 1046.5Hz C6) using Web Audio API only.
 * No external .mp3 or static audio assets required.
 */
export function playKdsChime(options?: { force?: boolean; bursts?: number }): boolean {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return false;
  const nowMs = Date.now();
  if (!options?.force && nowMs - lastChimeStartedAt < CHIME_DEDUPE_WINDOW_MS) {
    return false;
  }
  lastChimeStartedAt = nowMs;

  try {
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    stopKdsChime();

    const bursts = Math.max(1, Math.min(10, options?.bursts ?? DEFAULT_ALERT_BURSTS));
    const destination: AudioNode =
      typeof ctx.createDynamicsCompressor === "function"
        ? (() => {
            const comp = ctx.createDynamicsCompressor();
            comp.threshold.value = -14;
            comp.knee.value = 12;
            comp.ratio.value = 6;
            comp.connect(ctx.destination);
            return comp;
          })()
        : ctx.destination;

    const burstSpacingSec = 0.72;
    const noteSpacingSec = 0.11;

    for (let burst = 0; burst < bursts; burst++) {
      const burstStart = ctx.currentTime + burst * burstSpacingSec;
      ALERT_BURST_NOTES.forEach((freq, idx) => {
        const start = burstStart + idx * noteSpacingSec;
        const duration = idx === ALERT_BURST_NOTES.length - 1 ? 0.32 : 0.18;

        // Primary bright harmonic oscillator for cut-through in noisy kitchen/reception areas
        const leadOsc = ctx.createOscillator();
        const leadGain = ctx.createGain();
        leadOsc.type = "sawtooth";
        leadOsc.frequency.value = freq;
        leadGain.gain.setValueAtTime(0.001, start);
        leadGain.gain.exponentialRampToValueAtTime(0.45, start + 0.015);
        leadGain.gain.exponentialRampToValueAtTime(0.001, start + duration);
        leadOsc.connect(leadGain);
        leadGain.connect(destination);
        leadOsc.start(start);
        leadOsc.stop(start + duration + 0.02);

        // Warm triangle body layer
        const bodyOsc = ctx.createOscillator();
        const bodyGain = ctx.createGain();
        bodyOsc.type = "triangle";
        bodyOsc.frequency.value = freq;
        bodyGain.gain.setValueAtTime(0.001, start);
        bodyGain.gain.exponentialRampToValueAtTime(0.55, start + 0.015);
        bodyGain.gain.exponentialRampToValueAtTime(0.001, start + duration);
        bodyOsc.connect(bodyGain);
        bodyGain.connect(destination);
        bodyOsc.start(start);
        bodyOsc.stop(start + duration + 0.02);

        activeNodes.push(leadOsc, bodyOsc);
      });
    }
    return true;
  } catch {
    return false;
  }
}

export function useKdsAudio() {
  const [soundEnabled, setSoundState] = useState<boolean>(() => getKdsSoundEnabled());
  const soundRef = useRef(soundEnabled);
  soundRef.current = soundEnabled;

  useEffect(() => {
    bindFirstGestureUnlock();
  }, []);

  const toggleSound = useCallback(() => {
    const next = !soundRef.current;
    soundRef.current = next;
    setSoundState(next);
    setKdsSoundEnabled(next);
    resumeKdsAudioContext();
    if (next) {
      playKdsChime({ force: true, bursts: 2 });
    } else {
      stopKdsChime();
    }
  }, []);

  const triggerChimeIfEnabled = useCallback(() => {
    if (!soundRef.current) return false;
    return playKdsChime();
  }, []);

  return {
    soundEnabled,
    soundRef,
    toggleSound,
    triggerChimeIfEnabled,
    stopChime: stopKdsChime,
  };
}
