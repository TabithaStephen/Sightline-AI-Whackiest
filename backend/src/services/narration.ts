/**
 * Voice-friendly phrasing helpers.
 *
 * Everything here is short enough to be spoken without the user losing track,
 * and avoids technical vocabulary. The frontend owns text-to-speech; the
 * backend only supplies the words.
 */

export function pluralise(count: number, singular: string, plural?: string): string {
  return `${count} ${count === 1 ? singular : (plural ?? `${singular}s`)}`;
}

export function previewNarration(summary: {
  totalFields: number;
  readyToFill: number;
  needExplicitApproval: number;
  needUserInput: number;
  blocked: number;
}): string {
  const parts: string[] = [];
  parts.push(
    `This form has ${pluralise(summary.totalFields, 'field')}. I can fill ${summary.readyToFill} of them from your profile.`,
  );
  if (summary.needExplicitApproval > 0) {
    parts.push(
      `${pluralise(summary.needExplicitApproval, 'field')} holds sensitive information, so I will ask you separately before entering it.`,
    );
  }
  if (summary.needUserInput > 0) {
    parts.push(
      `${pluralise(summary.needUserInput, 'field')} is not in your profile yet, so I will need you to tell me.`,
    );
  }
  if (summary.blocked > 0) {
    parts.push(
      `${pluralise(summary.blocked, 'field')} asks for a password or card detail, which I never fill. Please enter those yourself.`,
    );
  }
  parts.push('Would you like me to go ahead?');
  return parts.join(' ');
}

export function approvalNarration(approved: number, withheld: number): string {
  if (approved === 0) {
    return 'I have not filled anything. Nothing was approved.';
  }
  const base = `Ready to fill ${pluralise(approved, 'field')}.`;
  if (withheld > 0) {
    return `${base} I am leaving ${pluralise(withheld, 'field')} for you, because you did not approve them or I never fill them.`;
  }
  return base;
}
