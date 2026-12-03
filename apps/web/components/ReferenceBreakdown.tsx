import type { GenerationDto, Technique } from '@replicut/schemas';

type Breakdown = NonNullable<GenerationDto['referenceBreakdown']>;

/** Plain names for the techniques the video model can find. */
const NAMES: Record<Technique, string> = {
  backgroundReplace: 'Background replaced',
  subjectCutout: 'Speaker cut-out',
  textBehindSubject: 'Text behind speaker',
  typewriterTitle: 'Typewriter title',
  glowTitle: 'Glowing title',
  kineticTitle: 'Animated title',
  caption: 'Captions',
  lowerThird: 'Lower third',
  sticker: 'Sticker',
  illustration3d: '3D illustration',
  iconPop: 'Icon pop',
  stamp: 'Stamp',
  emoji: 'Emoji',
  arrowOrShape: 'Arrow or shape',
  progressBar: 'Progress bar',
  ctaFollow: 'Follow card',
  particles: 'Particles / sparks',
  lightLeak: 'Light leak',
  fullscreenGraphic: 'Full-screen graphic',
  screenRecording: 'Screen recording',
  floatingCard: 'Floating card',
  deviceMockup: 'Device mockup',
  brollImage: 'B-roll image',
  brollVideo: 'B-roll clip',
  splitScreen: 'Split screen',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  punchZoom: 'Punch zoom',
  pan: 'Pan',
  shake: 'Shake',
  cut: 'Cut',
  jumpCut: 'Jump cut',
  crossfade: 'Crossfade',
  whip: 'Whip transition',
  zoomTransition: 'Zoom transition',
  glitch: 'Glitch',
  flash: 'Flash',
  maskReveal: 'Mask reveal',
  colorShift: 'Colour shift',
  sfx: 'Sound effect',
  musicChange: 'Music change',
  other: 'Other',
};

export const techniqueName = (t: Technique) => NAMES[t];

const time = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

/** What the video model found in the reference: summary, technique counts and the full timeline. */
export function ReferenceBreakdown({ breakdown }: { breakdown: Breakdown }) {
  return (
    <section aria-labelledby="breakdown-title" className="breakdown">
      <h2 id="breakdown-title">What Replicut found in your reference</h2>
      <p>{breakdown.summary}</p>
      <ul className="chips" aria-label="Techniques">
        {breakdown.techniques.map((t) => (
          <li key={t.technique}>
            {techniqueName(t.technique)} × {t.count}
          </li>
        ))}
      </ul>
      <details>
        <summary>Full edit timeline ({breakdown.events.length} events)</summary>
        <ol className="timeline">
          {breakdown.events.map((e, i) => (
            <li key={i}>
              <span className="muted">
                {time(e.at)}–{time(e.until)}
              </span>{' '}
              <strong>{techniqueName(e.technique)}</strong>
              {e.text ? <> “{e.text}”</> : null}: {e.description}
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}
