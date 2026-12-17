import { useCallback, useEffect, useRef, useState } from "react";

export type ConciergeLang = "en-IN" | "te-IN" | "hi-IN";

export const CONCIERGE_LANGS: { value: ConciergeLang; label: string; short: string }[] = [
  { value: "en-IN", label: "English", short: "EN" },
  { value: "te-IN", label: "తెలుగు", short: "TE" },
  { value: "hi-IN", label: "हिन्दी", short: "HI" },
];

/** Clean Web Speech API transcripts (stutters/extra spaces). */
export function cleanSpeechTranscript(raw: string): string {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .replace(/\b(\w+)(\s+\1\b)+/gi, "$1")
    .trim();
}

export function isSpeechRecognitionSupported(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
}

export function speakConciergeReply(text: string, lang: ConciergeLang): void {
  if (typeof window === "undefined" || !("speechSynthesis" in window) || !text) return;
  try {
    const ss = window.speechSynthesis;
    ss.cancel();
    const u = new SpeechSynthesisUtterance(text.replace(/[*_#`]/g, ""));
    u.lang = lang;
    const voices = ss.getVoices();
    const match =
      voices.find((v) => v.lang === lang) ??
      voices.find((v) => v.lang.startsWith(lang.slice(0, 2)));
    if (match) u.voice = match;
    ss.speak(u);
  } catch {
    /* ignore speechSynthesis errors on unsupported devices */
  }
}

export function stopConciergeSpeech(): void {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    /* ignore */
  }
}

export function useConciergeVoice(lang: ConciergeLang) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [micError, setMicError] = useState<string | null>(null);
  const recRef = useRef<any>(null);
  const supported = isSpeechRecognitionSupported();

  const stopListening = useCallback(() => {
    try {
      recRef.current?.stop?.();
    } catch {
      /* ignore */
    }
    setListening(false);
  }, []);

  useEffect(() => {
    return () => {
      try {
        recRef.current?.abort?.();
      } catch {
        /* ignore */
      }
      stopConciergeSpeech();
    };
  }, []);

  const startListening = useCallback(
    (onFinal: (transcript: string) => void) => {
      setMicError(null);
      const SR =
        typeof window !== "undefined"
          ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
          : null;
      if (!SR) {
        setMicError("Voice input is not supported in this browser. Please type your request below.");
        return false;
      }
      try {
        recRef.current?.abort?.();
      } catch {
        /* ignore */
      }

      const rec = new SR();
      rec.lang = lang;
      rec.interimResults = true;
      rec.continuous = false;
      let accumulatedFinal = "";

      rec.onresult = (e: any) => {
        let interimText = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          const t = r[0]?.transcript || "";
          if (r.isFinal) accumulatedFinal += (accumulatedFinal ? " " : "") + t.trim();
          else interimText += (interimText ? " " : "") + t.trim();
        }
        setInterim(cleanSpeechTranscript(`${accumulatedFinal} ${interimText}`.trim()));
      };

      rec.onerror = (ev: any) => {
        setListening(false);
        setInterim("");
        const errCode = ev?.error;
        if (errCode === "not-allowed" || errCode === "service-not-allowed") {
          setMicError("Microphone permission denied. Please type your request below.");
        } else if (errCode && errCode !== "no-speech" && errCode !== "aborted") {
          setMicError("Voice recognition unavailable right now. Please type your request.");
        }
      };

      rec.onend = () => {
        setListening(false);
        setInterim("");
        const cleaned = cleanSpeechTranscript(accumulatedFinal);
        if (cleaned) onFinal(cleaned);
      };

      try {
        recRef.current = rec;
        rec.start();
        setListening(true);
        return true;
      } catch {
        setListening(false);
        setMicError("Could not start microphone. Please type your request below.");
        return false;
      }
    },
    [lang],
  );

  return { supported, listening, interim, micError, startListening, stopListening };
}
