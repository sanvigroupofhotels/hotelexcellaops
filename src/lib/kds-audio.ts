import { useCallback, useEffect, useRef, useState } from "react";

export const KDS_SOUND_PREF_KEY = "heos-kds-sound-enabled";

let sharedAudioCtx: AudioContext | null = null;
let listenersBound = false;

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

/**
 * Synthesizes a 2-tone KDS chime (523Hz C5 -> 659Hz E5) using Web Audio API only.
 * No external .mp3 or static audio assets required.
 */
export function playKdsChime(): boolean {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return false;
  try {
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    const notes = [523, 659] as const;
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.16;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.22, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.3);
    });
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
      playKdsChime();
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
  };
}
