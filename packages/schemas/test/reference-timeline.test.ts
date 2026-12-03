import { describe, expect, it } from 'vitest';
import {
  ReferenceTimeline,
  snapTimeline,
  techniqueCounts,
  validateTimeline,
  type EditEvent,
} from '../src/index.js';

const ev = (over: Partial<EditEvent>): EditEvent => ({
  at: 0,
  until: 1,
  layer: 'text',
  technique: 'typewriterTitle',
  description: 'title types on',
  text: null,
  position: null,
  animation: null,
  colors: [],
  font: null,
  trigger: null,
  assetPrompt: null,
  needsUserFootage: false,
  ...over,
});

describe('reference timeline', () => {
  it('parses a model reply and counts techniques', () => {
    const t = ReferenceTimeline.parse({
      summary: 'Talking head with heavy motion graphics.',
      events: [
        ev({ at: 0.4, text: 'CUSTOMER DATA', colors: ['#00e5ff'] }),
        ev({ at: 3, technique: 'backgroundReplace', layer: 'background' }),
        ev({ at: 5, text: 'LEADS' }),
      ],
    });
    expect(techniqueCounts(t)).toEqual([
      { technique: 'typewriterTitle', count: 2 },
      { technique: 'backgroundReplace', count: 1 },
    ]);
  });

  it('reports bad times, unsorted events and an empty list', () => {
    const t = {
      summary: 's',
      events: [ev({ at: 5, until: 4 }), ev({ at: 2, until: 3 }), ev({ at: 50, until: 51 })],
    };
    const errors = validateTimeline(t, 30);
    expect(errors).toEqual([
      'events[0]: until must be after at',
      'events[1]: events must be sorted by at',
      'events[2]: at 50 is after the end (30.0 s)',
    ]);
    expect(validateTimeline({ summary: 's', events: [] }, 30)).toEqual([
      'no events: list every edit you see',
    ]);
  });

  it('snaps starts to the nearest measured cut within 0.25 s and clamps to the video', () => {
    const t = {
      summary: 's',
      events: [ev({ at: 3.2, until: 4 }), ev({ at: 1.1, until: 2 }), ev({ at: 9.5, until: 12 })],
    };
    const snapped = snapTimeline(t, 10, [1, 1.2, 3.5, 9.6]);
    expect(snapped.events.map((e) => [e.at, e.until])).toEqual([
      [1.2, 2],
      [3.2, 4],
      [9.6, 10],
    ]);
  });
});
