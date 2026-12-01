/** User-facing messages for problem codes, in English and Tanglish (draft copy for review). */
const MESSAGES: Record<string, { en: string; 'ta-Latn': string }> = {
  PLAN_INVALID: {
    en: "We couldn't plan an edit for this video. Try a longer video or a different reference.",
    'ta-Latn':
      'Indha video-ku edit plan panna mudiyala. Konjam neelamana video illa vera reference try pannunga.',
  },
  SOURCE_TOO_LONG: {
    en: 'Your video is longer than 3 minutes.',
    'ta-Latn': 'Ungal video 3 nimishathukku mela irukku.',
  },
  REFERENCE_TOO_LONG: {
    en: 'The reference is longer than 90 seconds.',
    'ta-Latn': 'Reference 90 second-ku mela irukku.',
  },
  NO_VIDEO_STREAM: { en: 'That file has no video in it.', 'ta-Latn': 'Indha file-la video illa.' },
  CORRUPT_FILE: {
    en: "That video couldn't be read.",
    'ta-Latn': 'Indha video-va padikka mudiyala.',
  },
  JOB_TIMEOUT: {
    en: 'This took too long and was stopped.',
    'ta-Latn': 'Romba neram aachu, stop pannitom.',
  },
};

const FALLBACK = {
  en: 'Something went wrong while making your Reel.',
  'ta-Latn': 'Reel pannumbodhu edho thappu aagiduchu.',
};

export function messageFor(code: string): { en: string; 'ta-Latn': string } {
  return MESSAGES[code] ?? FALLBACK;
}
