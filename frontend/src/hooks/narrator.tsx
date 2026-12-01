import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AccessibilitySettings, Importance } from '@sightline/vault/contracts';

/**
 * Voice narration (concept §6 "Voice narration of every action").
 *
 * - Every message is ALSO shown as large text in the caption bar, whether or not it is spoken.
 * - narrationLevel: 'full' speaks everything, 'key' speaks importance 'key' only,
 *   'on_request' speaks only when the user asked (force: true).
 * - stop() halts speech immediately; the global Stop key/button also asks main to halt fills.
 */
export interface SpeakOptions {
  importance?: Importance;
  /** The user explicitly asked to hear this (Read aloud / Replay). Always spoken. */
  force?: boolean;
  /** Cancel anything currently being spoken first. */
  interrupt?: boolean;
}

export interface Caption {
  id: number;
  text: string;
  at: number;
}

interface NarratorValue {
  speak(text: string, opts?: SpeakOptions): void;
  stop(): void;
  captions: Caption[];
  speaking: boolean;
  voices: SpeechSynthesisVoice[];
  supported: boolean;
}

const NarratorContext = createContext<NarratorValue | null>(null);

type VoiceSettings = Pick<AccessibilitySettings, 'voiceRate' | 'voiceName' | 'narrationLevel' | 'language'>;

export const DEFAULT_VOICE: VoiceSettings = { voiceRate: 1, voiceName: null, narrationLevel: 'full', language: 'en-IN' };

export function NarratorProvider({ settings, children }: { settings: VoiceSettings; children: ReactNode }) {
  const synth = typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null;
  const [captions, setCaptions] = useState<Caption[]>([]);
  const [speaking, setSpeaking] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const nextId = useRef(1);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  useEffect(() => {
    if (!synth) return;
    const load = () => setVoices(synth.getVoices());
    load();
    synth.addEventListener?.('voiceschanged', load);
    return () => synth.removeEventListener?.('voiceschanged', load);
  }, [synth]);

  const stop = useCallback(() => {
    synth?.cancel();
    setSpeaking(false);
  }, [synth]);

  const speak = useCallback(
    (text: string, opts: SpeakOptions = {}) => {
      const msg = text.trim();
      if (!msg) return;
      const id = nextId.current++;
      setCaptions((c) => [...c.slice(-49), { id, text: msg, at: Date.now() }]);

      const s = settingsRef.current;
      const importance = opts.importance ?? 'key';
      const shouldSpeak =
        opts.force || s.narrationLevel === 'full' || (s.narrationLevel === 'key' && importance === 'key');
      if (!synth || !shouldSpeak) return;

      if (opts.interrupt) synth.cancel();
      const u = new SpeechSynthesisUtterance(msg);
      u.rate = Math.min(3, Math.max(0.5, s.voiceRate || 1));
      u.lang = s.language || 'en-IN';
      const voice = s.voiceName ? synth.getVoices().find((v) => v.name === s.voiceName) : undefined;
      if (voice) u.voice = voice;
      u.onstart = () => setSpeaking(true);
      u.onend = u.onerror = () => setSpeaking(synth.speaking);
      synth.speak(u);
    },
    [synth],
  );

  const value = useMemo(
    () => ({ speak, stop, captions, speaking, voices, supported: !!synth }),
    [speak, stop, captions, speaking, voices, synth],
  );
  return <NarratorContext.Provider value={value}>{children}</NarratorContext.Provider>;
}

export function useNarrator(): NarratorValue {
  const ctx = useContext(NarratorContext);
  if (!ctx) throw new Error('useNarrator must be used inside NarratorProvider');
  return ctx;
}
