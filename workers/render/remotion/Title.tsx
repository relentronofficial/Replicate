import type { CSSProperties } from 'react';
import {
  AbsoluteFill,
  Easing,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';

// A type alias (not an interface) so it satisfies Remotion's Record<string, unknown> props.
export type TitleProps = {
  text: string;
  accent?: string;
  look: 'glow' | 'gradient' | 'box';
  color: string;
  durationSec: number;
  /** Index of the title in the Reel: varies the entrance so titles do not all move alike. */
  variant?: number;
  /** spring: pops in; typewriter: types on with a cursor; flicker: neon flicker in and out. */
  animation?: 'spring' | 'typewriter' | 'flicker';
  position?: 'upper' | 'center' | 'lower' | 'bottom';
  accentColor?: string;
};

/** Vertical offset of the title block from the frame's centre, px (1920 tall). */
const OFFSET = { upper: -1920 * 0.22, center: 0, lower: 1920 * 0.18, bottom: 1920 * 0.3 };

/** Deterministic noise in 0-1 for (frame, index): the same render every time. */
const noise = (a: number, b: number) => {
  const x = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

const FONT = 'ReplicutAnton';
const fontFace = `@font-face { font-family: ${FONT}; src: url('${staticFile('Anton-Regular.ttf')}'); }
@font-face { font-family: ReplicutTamil; src: url('${staticFile('NotoSansTamil-Variable.ttf')}'); font-weight: 100 900; }`;

/** Largest font size (px) at which `text` fits `width` in Anton (about 0.46 em per glyph). */
function fit(text: string, width: number, max: number): number {
  const glyphs = [...text].length || 1;
  return Math.min(max, Math.floor(width / (glyphs * 0.46)));
}

/** Big keyword title: springs in, holds with a slow drift, pops out (motion graphics, RN-5). */
export function Title(props: TitleProps) {
  if (props.animation === 'typewriter') return <Typewriter {...props} />;
  if (props.animation === 'flicker') return <Flicker {...props} />;
  return <SpringTitle {...props} />;
}

function SpringTitle({
  text,
  accent,
  look,
  color,
  durationSec,
  variant = 0,
  position = 'lower',
  accentColor,
}: TitleProps) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const total = Math.max(6, Math.round(durationSec * fps));
  const enter = spring({ frame, fps, config: { damping: 11, stiffness: 170, mass: 0.7 } });
  const exit = interpolate(frame, [total - 6, total - 1], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.in(Easing.cubic),
  });
  const drift = interpolate(frame, [0, total], [1, 1.06]);
  const fromSide = variant % 3 === 1 ? -1 : variant % 3 === 2 ? 1 : 0;
  const scale = (0.35 + 0.65 * enter) * drift * (1 + 0.25 * exit);
  const x = fromSide * (1 - enter) * 420;
  const rotate = fromSide * (1 - enter) * -8 + (variant % 2 ? -2 : 2) * enter;
  const opacity = Math.min(1, enter * 1.6) * (1 - exit);

  const size = fit(text, 900, 250);
  const accentSize = accent ? fit(accent, 900, 190) : 0;
  const base: CSSProperties = {
    fontFamily: `${FONT}, ReplicutTamil, sans-serif`,
    lineHeight: 0.95,
    letterSpacing: '0.02em',
    textTransform: 'uppercase',
    margin: 0,
    whiteSpace: 'nowrap',
  };
  const main: CSSProperties =
    look === 'gradient'
      ? {
          ...base,
          fontSize: size,
          backgroundImage: `linear-gradient(180deg, #ffffff 0%, #ffffff 45%, ${color} 100%)`,
          WebkitBackgroundClip: 'text',
          color: 'transparent',
          WebkitTextStroke: '3px rgba(0,0,0,0.55)',
          filter: `drop-shadow(0 10px 0 rgba(0,0,0,0.55)) drop-shadow(0 0 28px ${color}aa)`,
        }
      : look === 'box'
        ? {
            ...base,
            fontSize: size * 0.82,
            color: '#111111',
            background: color,
            padding: '10px 34px 4px',
            borderRadius: 14,
            boxShadow: '0 14px 0 rgba(0,0,0,0.45)',
          }
        : {
            ...base,
            fontSize: size,
            color: '#ffffff',
            WebkitTextStroke: '4px rgba(0,0,0,0.65)',
            paintOrder: 'stroke fill',
            textShadow: `0 0 18px ${color}, 0 0 46px ${color}cc, 0 0 90px ${color}88, 0 10px 0 rgba(0,0,0,0.5)`,
          };
  const second: CSSProperties = {
    ...base,
    fontSize: accentSize,
    fontStyle: 'italic',
    color: accentColor ?? color,
    WebkitTextStroke: '3px rgba(0,0,0,0.6)',
    paintOrder: 'stroke fill',
    textShadow: `0 0 24px ${accentColor ?? color}aa, 0 8px 0 rgba(0,0,0,0.5)`,
    transform: `translateY(${(1 - Math.min(1, enter)) * 60}px)`,
  };

  return (
    <AbsoluteFill>
      <style>{fontFace}</style>
      <AbsoluteFill
        style={{
          // Lower middle of the frame: over the chest, clear of the face and of Instagram's UI.
          justifyContent: 'center',
          alignItems: 'center',
          top: OFFSET[position],
          opacity,
          transform: `translateX(${x}px) scale(${scale}) rotate(${rotate}deg)`,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <p style={main}>{text}</p>
          {accent ? <p style={second}>{accent}</p> : null}
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
}

const typeFace = (size: number): CSSProperties => ({
  fontFamily: `${FONT}, ReplicutTamil, sans-serif`,
  fontSize: size,
  lineHeight: 0.95,
  letterSpacing: '0.02em',
  textTransform: 'uppercase',
  margin: 0,
  whiteSpace: 'pre',
});

/**
 * Typewriter title: each letter appears in turn with a blinking cursor, the accent line types
 * after the first (italic, accent colour), then the block slides away.
 */
function Typewriter({
  text,
  accent,
  color,
  durationSec,
  position = 'lower',
  accentColor,
}: TitleProps) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const total = Math.max(6, Math.round(durationSec * fps));
  const a = [...text];
  const b = [...(accent ?? '')];
  // Typing takes up to 45% of the time on screen, at least 1.5 frames per letter.
  const perChar = Math.max(1.5, Math.min(3, (total * 0.45) / Math.max(1, a.length + b.length)));
  const typed = Math.floor(frame / perChar);
  const shownA = a.slice(0, typed).join('');
  const shownB = b.slice(0, Math.max(0, typed - a.length)).join('');
  const typingB = typed >= a.length && b.length > 0;
  const exit = interpolate(frame, [total - 7, total - 1], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.in(Easing.cubic),
  });
  const cursorOn = Math.floor(frame / 8) % 2 === 0 || typed < a.length + b.length;
  const sizeA = fit(text, 960, 230);
  const sizeB = accent ? fit(accent, 960, 200) : 0;
  const accentCol = accentColor ?? color;
  const cursor = (size: number, col: string) => (
    <span
      style={{
        display: 'inline-block',
        width: Math.max(6, size * 0.06),
        height: size * 0.95,
        marginLeft: size * 0.05,
        background: col,
        opacity: cursorOn ? 1 : 0,
        verticalAlign: 'bottom',
        boxShadow: `0 0 18px ${col}`,
      }}
    />
  );
  return (
    <AbsoluteFill>
      <style>{fontFace}</style>
      <AbsoluteFill
        style={{
          justifyContent: 'center',
          alignItems: 'center',
          top: OFFSET[position],
          opacity: 1 - exit,
          transform: `translateY(${exit * 80}px)`,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
          <p
            style={{
              ...typeFace(sizeA),
              color: '#ffffff',
              WebkitTextStroke: '3px rgba(0,0,0,0.55)',
              paintOrder: 'stroke fill',
              textShadow: '0 8px 0 rgba(0,0,0,0.45), 0 0 30px rgba(255,255,255,0.35)',
              minHeight: sizeA * 0.95,
            }}
          >
            {shownA}
            {!typingB ? cursor(sizeA, '#ffffff') : null}
          </p>
          {accent ? (
            <p
              style={{
                ...typeFace(sizeB),
                fontStyle: 'italic',
                color: accentCol,
                WebkitTextStroke: '3px rgba(0,0,0,0.5)',
                paintOrder: 'stroke fill',
                textShadow: `0 0 26px ${accentCol}cc, 0 8px 0 rgba(0,0,0,0.45)`,
                letterSpacing: '0.08em',
                minHeight: sizeB * 0.95,
              }}
            >
              {shownB}
              {typingB ? cursor(sizeB, accentCol) : null}
            </p>
          ) : null}
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
}

/**
 * Neon flicker title: letters stutter on like a neon sign, hold with a glow, then flicker out
 * letter by letter.
 */
function Flicker({
  text,
  accent,
  color,
  durationSec,
  position = 'lower',
  accentColor,
}: TitleProps) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const total = Math.max(6, Math.round(durationSec * fps));
  const sizeA = fit(text, 940, 250);
  const sizeB = accent ? fit(accent, 940, 190) : 0;
  const letter = (ch: string, i: number, line: number, col: string) => {
    // On: random flicker for the first 9 frames; off: each letter drops out in the last 10.
    const inF = frame < 9 ? (noise(frame, i + line * 50) > 0.45 ? 1 : 0.15) : 1;
    const outAt = total - 10 + Math.floor(noise(i, line + 7) * 9);
    const outF = frame >= outAt ? (noise(frame, i) > 0.6 ? 0.3 : 0) : 1;
    const o = Math.min(inF, outF);
    return (
      <span
        key={`${line}-${i}`}
        style={{
          opacity: o,
          textShadow: `0 0 12px ${col}, 0 0 34px ${col}, 0 0 80px ${col}aa`,
        }}
      >
        {ch}
      </span>
    );
  };
  const glow = (size: number, col: string, italic = false): CSSProperties => ({
    ...typeFace(size),
    color: '#ffffff',
    fontStyle: italic ? 'italic' : 'normal',
    WebkitTextStroke: `2px ${col}`,
    paintOrder: 'stroke fill',
    filter: `drop-shadow(0 0 6px ${col})`,
  });
  const accentCol = accentColor ?? color;
  return (
    <AbsoluteFill>
      <style>{fontFace}</style>
      <AbsoluteFill
        style={{
          justifyContent: 'center',
          alignItems: 'center',
          top: OFFSET[position],
          transform: `scale(${interpolate(frame, [0, total], [1, 1.05])})`,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <p style={glow(sizeA, color)}>{[...text].map((c, i) => letter(c, i, 0, color))}</p>
          {accent ? (
            <p style={glow(sizeB, accentCol, true)}>
              {[...accent].map((c, i) => letter(c, i, 1, accentCol))}
            </p>
          ) : null}
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
}
