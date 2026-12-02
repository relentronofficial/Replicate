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
export function Title({ text, accent, look, color, durationSec, variant = 0 }: TitleProps) {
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
    color,
    WebkitTextStroke: '3px rgba(0,0,0,0.6)',
    paintOrder: 'stroke fill',
    textShadow: `0 0 24px ${color}aa, 0 8px 0 rgba(0,0,0,0.5)`,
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
          top: 1920 * 0.18,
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
