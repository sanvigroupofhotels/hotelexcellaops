export const SERVICE_DESK_SOUND_KEY = "heos_sd_sound_enabled";

export function getServiceDeskSoundEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(SERVICE_DESK_SOUND_KEY);
    if (raw === null) return true;
    return raw !== "false";
  } catch {
    return true;
  }
}

export function setServiceDeskSoundEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SERVICE_DESK_SOUND_KEY, enabled ? "true" : "false");
  } catch {
    /* ignore storage quota errors */
  }
}

export type ServiceDeskChimeKind = "new_ticket" | "sla_breach";

/**
 * Zero-dependency Web Audio API synthesizer for Service Desk alerts.
 * Gracefully no-ops in SSR, test environments, or browsers blocking autoplay.
 */
export function playServiceDeskChime(kind: ServiceDeskChimeKind): boolean {
  if (typeof window === "undefined") return false;
  if (!getServiceDeskSoundEnabled()) return false;
  const AudioCtx =
    (window as any).AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) return false;

  try {
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const scheduleTone = (freq: number, startOffset: number, duration: number, gainPeak: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(gainPeak, now + startOffset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    if (kind === "new_ticket") {
      // Luxury dual-tone front-desk chime: D5 (587.33 Hz) -> A5 (880 Hz)
      scheduleTone(587.33, 0, 0.18, 0.12);
      scheduleTone(880, 0.14, 0.28, 0.14);
    } else {
      // Soft amber warning pulse chime: A4 -> F4
      scheduleTone(440, 0, 0.16, 0.1);
      scheduleTone(349.23, 0.2, 0.24, 0.1);
    }

    window.setTimeout(() => {
      try {
        void ctx.close?.();
      } catch {
        /* ignore */
      }
    }, 800);
    return true;
  } catch {
    return false;
  }
}
