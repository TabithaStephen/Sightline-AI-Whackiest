import { useCallback, useEffect, useRef, useState } from 'react';

/** Minimal typing for the Web Speech recognition API (not in lib.dom for all engines). */
interface RecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  abort(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}

function getCtor(): (new () => RecognitionLike) | null {
  const w = window as unknown as { SpeechRecognition?: new () => RecognitionLike; webkitSpeechRecognition?: new () => RecognitionLike };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/**
 * Voice entry for a single value. Text input is always available as the fallback
 * (concept §6 "Voice input and text fallback").
 */
export function useDictation(lang = 'en-IN') {
  const Ctor = typeof window !== 'undefined' ? getCtor() : null;
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<RecognitionLike | null>(null);

  useEffect(() => () => rec.current?.abort(), []);

  const listen = useCallback(
    (onText: (text: string) => void) => {
      if (!Ctor) return;
      rec.current?.abort();
      const r = new Ctor();
      r.lang = lang;
      r.interimResults = false;
      r.maxAlternatives = 1;
      r.onresult = (e) => {
        const text = e.results[0]?.[0]?.transcript?.trim();
        if (text) onText(text);
      };
      r.onerror = (e) =>
        setError(e.error === 'not-allowed' ? 'Microphone access is blocked. You can type instead.' : "I didn't catch that. Please try again or type it.");
      r.onend = () => setListening(false);
      rec.current = r;
      setError(null);
      setListening(true);
      r.start();
    },
    [Ctor, lang],
  );

  const cancel = useCallback(() => {
    rec.current?.abort();
    setListening(false);
  }, []);

  return { supported: !!Ctor, listening, error, listen, cancel };
}
