import { useId, useState } from 'react';
import type { CatalogEntry, DisplayField, FieldSource } from '@sightline/vault/contracts';
import { getVault } from '../bridge/vault';
import { useApp, useVaultAction } from '../hooks/app';
import { useDictation } from '../hooks/dictation';
import { useNarrator } from '../hooks/narrator';
import { speakValue } from '../lib/format';
import { Button, ErrorMessage } from './ui';

const INPUT_TYPE: Record<string, string> = { email: 'email', tel: 'tel' };
const HINTS: Record<string, string> = {
  date: 'For example 14/03/1994.',
  tel: 'Digits only. You can start with + and the country code.',
  email: 'For example name@example.com.',
};

/**
 * Edit one profile value, by typing or by voice. Used by setup, the profile
 * screen and the missing-detail prompt during a fill.
 */
export function FieldEditor({
  entry,
  current,
  initialValue = '',
  source,
  onSaved,
  onCancel,
  saveLabel = 'Save',
}: {
  entry: CatalogEntry;
  current?: DisplayField | null;
  initialValue?: string;
  /** 'typed' | 'form_prompt' | 'setup'. Becomes 'voice' automatically when dictated. */
  source: Exclude<FieldSource, 'voice' | 'import'>;
  onSaved(field: DisplayField): void;
  onCancel?(): void;
  saveLabel?: string;
}) {
  const { profileId, settings } = useApp();
  const { speak } = useNarrator();
  const { run, busy, error } = useVaultAction();
  const dictation = useDictation(settings.language);
  const [value, setValue] = useState(initialValue);
  const [viaVoice, setViaVoice] = useState(false);
  const id = useId();
  const listId = `${id}-choices`;
  const hint = HINTS[entry.format] ?? (entry.enumValues.length ? `Choices include ${entry.enumValues.join(', ')}.` : undefined);

  const save = async () => {
    if (!profileId) return;
    const saved = await run(() =>
      getVault().setField({ profileId, key: entry.key, value, source: viaVoice ? 'voice' : source }),
    );
    if (saved) {
      speak(`Saved ${entry.label.toLowerCase()}: ${speakValue(saved.display, saved.format, saved.masked)}.`, { importance: 'key' });
      onSaved(saved);
    }
  };

  return (
    <form
      className="card"
      aria-label={`Edit ${entry.label}`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="field">
        <label htmlFor={id}>
          {entry.label}
          {entry.sensitivity === 'sensitive' && <span className="badge badge-sensitive">Sensitive</span>}
        </label>
        {hint && (
          <p id={`${id}-hint`} className="hint">
            {hint}
          </p>
        )}
        {current?.masked && (
          <p className="hint">Currently saved: {speakValue(current.display, current.format, true)}. Type a new value to replace it.</p>
        )}
        <input
          id={id}
          type={INPUT_TYPE[entry.format] ?? 'text'}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setViaVoice(false);
          }}
          autoComplete="off"
          spellCheck={false}
          list={entry.enumValues.length ? listId : undefined}
          aria-describedby={hint ? `${id}-hint` : undefined}
          aria-invalid={error ? true : undefined}
          required
          // Sensitive values are typed unmasked on purpose: low-vision users need to see what they type.
        />
        {entry.enumValues.length > 0 && (
          <datalist id={listId}>
            {entry.enumValues.map((v) => (
              <option key={v} value={v} />
            ))}
          </datalist>
        )}
      </div>
      <ErrorMessage error={error ?? dictation.error} />
      <div className="actions">
        <Button type="submit" variant="primary" busy={busy} disabled={!value.trim()}>
          {saveLabel}
        </Button>
        {dictation.supported && (
          <Button
            onClick={() =>
              dictation.listening
                ? dictation.cancel()
                : dictation.listen((t) => {
                    setValue(t);
                    setViaVoice(true);
                    speak(`I heard: ${t}. Press ${saveLabel} to keep it.`, { importance: 'key' });
                  })
            }
            aria-pressed={dictation.listening}
          >
            {dictation.listening ? 'Listening… press to cancel' : 'Say it'}
          </Button>
        )}
        {onCancel && <Button onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  );
}
