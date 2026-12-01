import type { MouseEvent } from 'react';
import type { ApprovalMethod } from '@sightline/vault/contracts';

/**
 * How the user gave an approval, for the audit trail. A click with detail 0
 * comes from the keyboard (Enter/Space on a focused button).
 */
export function methodFrom(e: MouseEvent | undefined): ApprovalMethod {
  if (!e) return 'keyboard';
  return e.detail === 0 ? 'keyboard' : 'tap';
}
