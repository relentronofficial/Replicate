import {
  AbsoluteFill,
  Easing,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';

const fonts = `@font-face { font-family: ReplicutAnton; src: url('${staticFile('Anton-Regular.ttf')}'); }
@font-face { font-family: ReplicutPoppins; src: url('${staticFile('Poppins-Bold.ttf')}'); font-weight: 700; }
@font-face { font-family: ReplicutPoppins; src: url('${staticFile('Poppins-Regular.ttf')}'); font-weight: 400; }`;

/** Deterministic noise in 0-1, so every render of a plan is identical. */
const noise = (a: number, b: number) => {
  const x = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

const framesOf = (durationSec: number, fps: number) => Math.max(6, Math.round(durationSec * fps));

export type StampProps = { text: string; color: string; durationSec: number };

/**
 * Rubber stamp: slams down from large and tilted, shakes the frame on impact with a dust ring,
 * holds with an ink texture, fades out.
 */
export function Stamp({ text, color, durationSec }: StampProps) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const total = framesOf(durationSec, fps);
  const hit = 6;
  const drop = interpolate(frame, [0, hit], [0, 1], {
    extrapolateRight: 'clamp',
    easing: Easing.in(Easing.quad),
  });
  const scale = 2.4 - 1.4 * drop;
  const after = Math.max(0, frame - hit);
  const shake = frame >= hit ? Math.exp(-after / 3) * 14 : 0;
  const dx = (noise(frame, 1) - 0.5) * shake;
  const dy = (noise(frame, 2) - 0.5) * shake;
  const ring = interpolate(after, [0, 10], [0.6, 1.6], { extrapolateRight: 'clamp' });
  const ringO =
    frame >= hit ? interpolate(after, [0, 10], [0.7, 0], { extrapolateRight: 'clamp' }) : 0;
  const fade = interpolate(frame, [total - 6, total - 1], [1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const size = Math.min(150, Math.floor(680 / Math.max(4, [...text].length * 0.55)));
  return (
    <AbsoluteFill style={{ opacity: Math.min(1, drop * 3) * fade }}>
      <style>{fonts}</style>
      <svg width="0" height="0">
        <filter id="ink">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="3" />
          <feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -0.9 1.45" />
          <feComposite in="SourceGraphic" operator="in" />
        </filter>
      </svg>
      <AbsoluteFill
        style={{
          justifyContent: 'center',
          alignItems: 'center',
          // Above the speaker's head, like a stamp on the frame's top third.
          top: -1920 * 0.35,
          transform: `translate(${dx}px, ${dy}px) scale(0.72)`,
        }}
      >
        <div
          style={{
            position: 'absolute',
            width: 760,
            height: 760,
            borderRadius: '50%',
            border: `10px solid ${color}`,
            transform: `scale(${ring})`,
            opacity: ringO,
          }}
        />
        <div
          style={{
            transform: `scale(${scale}) rotate(${-14 + 4 * drop}deg)`,
            width: 640,
            height: 640,
            borderRadius: '50%',
            border: `22px solid ${color}`,
            boxShadow: `inset 0 0 0 14px transparent, inset 0 0 0 22px ${color}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            filter: 'url(#ink) drop-shadow(0 6px 10px rgba(0,0,0,0.45))',
            background: `radial-gradient(circle, ${color}40 0%, ${color}18 70%)`,
          }}
        >
          <div
            style={{
              fontFamily: 'ReplicutAnton, sans-serif',
              fontSize: size,
              color,
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
              borderTop: `10px solid ${color}`,
              borderBottom: `10px solid ${color}`,
              padding: '6px 24px 0',
              background: '#ffffff10',
              whiteSpace: 'nowrap',
            }}
          >
            {text}
          </div>
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
}

export type ParticlesProps = { color: string; durationSec: number };

/** Sparks and embers rising with a sway and flicker; fades in and out with the window. */
export function Particles({ color, durationSec }: ParticlesProps) {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const total = framesOf(durationSec, fps);
  const env = Math.min(
    interpolate(frame, [0, 8], [0, 1], { extrapolateRight: 'clamp' }),
    interpolate(frame, [total - 10, total - 1], [1, 0], { extrapolateLeft: 'clamp' }),
  );
  const sparks = Array.from({ length: 120 }, (_, i) => {
    const speed = 4 + noise(i, 1) * 9; // px per frame
    const life = height / speed;
    const t = (frame + noise(i, 2) * life) % life;
    const x = noise(i, 3) * width + Math.sin((frame + i * 7) / (6 + noise(i, 4) * 8)) * 30;
    const y = height + 40 - t * speed;
    const r = 3 + noise(i, 5) * 7;
    const flick = 0.45 + 0.55 * noise(frame, i);
    return (
      <div
        key={i}
        style={{
          position: 'absolute',
          left: x,
          top: y,
          width: r * 2,
          height: r * 2,
          borderRadius: '50%',
          background: i % 3 === 0 ? '#fff4c2' : color,
          boxShadow: `0 0 ${6 + r * 3}px ${color}, 0 0 ${2 + r}px #ffffff`,
          opacity: flick * Math.min(1, t / 20),
        }}
      />
    );
  });
  return <AbsoluteFill style={{ opacity: env, mixBlendMode: 'screen' }}>{sparks}</AbsoluteFill>;
}

export type FollowProps = { handle: string; durationSec: number };

/**
 * Instagram-style follow card (not the Instagram logo): slides up, a tap hits Follow, the button
 * turns to Following, the card slides away.
 */
export function Follow({ handle, durationSec }: FollowProps) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const total = framesOf(durationSec, fps);
  const enter = spring({ frame, fps, config: { damping: 14, stiffness: 160 } });
  const exit = interpolate(frame, [total - 8, total - 1], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.in(Easing.cubic),
  });
  const tapAt = Math.round(total * 0.45);
  const tapped = frame >= tapAt;
  const tap = interpolate(frame, [tapAt - 6, tapAt, tapAt + 8], [0, 1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const press = 1 - 0.08 * tap;
  const initial =
    handle
      .replace(/[^A-Za-z0-9]/g, '')
      .charAt(0)
      .toUpperCase() || '@';
  return (
    <AbsoluteFill style={{ justifyContent: 'flex-end', alignItems: 'center' }}>
      <style>{fonts}</style>
      <div
        style={{
          marginBottom: 1920 * 0.2,
          transform: `translateY(${(1 - enter) * 300 + exit * 300}px)`,
          opacity: Math.min(1, enter * 2) * (1 - exit),
          width: 860,
          height: 170,
          borderRadius: 40,
          background: '#ffffff',
          boxShadow: '0 20px 50px rgba(0,0,0,0.35)',
          display: 'flex',
          alignItems: 'center',
          padding: '0 34px',
          gap: 26,
          fontFamily: 'ReplicutPoppins, sans-serif',
        }}
      >
        <div
          style={{
            width: 110,
            height: 110,
            borderRadius: '50%',
            padding: 6,
            background: 'linear-gradient(45deg, #feda75, #fa7e1e, #d62976, #962fbf, #4f5bd5)',
          }}
        >
          <div
            style={{
              width: '100%',
              height: '100%',
              borderRadius: '50%',
              background: '#222',
              border: '5px solid #fff',
              color: '#fff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 50,
              fontWeight: 700,
            }}
          >
            {initial}
          </div>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 30, fontWeight: 700, color: '#111' }}>Follow for more</div>
          <div
            style={{
              fontSize: 34,
              fontWeight: 400,
              color: '#444',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            @{handle}
          </div>
        </div>
        <div
          style={{
            position: 'relative',
            transform: `scale(${press})`,
            background: tapped ? '#efefef' : '#0095f6',
            color: tapped ? '#111' : '#fff',
            borderRadius: 18,
            padding: '20px 34px',
            fontSize: 34,
            fontWeight: 700,
            minWidth: 190,
            textAlign: 'center',
          }}
        >
          {tapped ? 'Following' : 'Follow'}
          <div
            style={{
              position: 'absolute',
              left: '50%',
              top: '50%',
              width: 120,
              height: 120,
              marginLeft: -60,
              marginTop: -60,
              borderRadius: '50%',
              background: 'rgba(255,255,255,0.55)',
              border: '4px solid rgba(0,0,0,0.25)',
              transform: `scale(${0.4 + tap})`,
              opacity: tap,
            }}
          />
        </div>
      </div>
    </AbsoluteFill>
  );
}

export type StickerProps = {
  /** data: URL of a PNG with alpha. */
  src: string;
  position: 'upper' | 'center' | 'lower' | 'left' | 'right';
  /** Share of the frame width. */
  size: number;
  animation: 'pop' | 'drop' | 'float';
  durationSec: number;
  variant?: number;
};

/** Where the sticker's centre sits, as a share of the frame. */
const STICKER_AT = {
  upper: { x: 0.5, y: 0.2 },
  center: { x: 0.5, y: 0.45 },
  lower: { x: 0.5, y: 0.68 },
  left: { x: 0.27, y: 0.4 },
  right: { x: 0.73, y: 0.4 },
};

/**
 * Generated sticker or 3D illustration: pops (overshoot), drops in from above with a bounce, or
 * floats up; bobs gently while on screen and shrinks away at the end.
 */
export function Sticker({
  src,
  position,
  size,
  animation,
  durationSec,
  variant = 0,
}: StickerProps) {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const total = framesOf(durationSec, fps);
  const enter = spring({
    frame,
    fps,
    config:
      animation === 'drop'
        ? { damping: 9, stiffness: 140, mass: 0.9 }
        : { damping: 10, stiffness: 180, mass: 0.6 },
  });
  const exit = interpolate(frame, [total - 7, total - 1], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.in(Easing.back(2)),
  });
  const at = STICKER_AT[position];
  const w = width * size;
  const bob = Math.sin((frame + variant * 11) / 9) * 10;
  const tilt = Math.sin((frame + variant * 7) / 14) * 3 + (variant % 2 ? -4 : 4);
  const dy =
    animation === 'drop'
      ? (1 - enter) * -height * 0.6
      : animation === 'float'
        ? (1 - enter) * height * 0.15
        : 0;
  const scale = (animation === 'pop' ? enter : 0.85 + 0.15 * enter) * (1 - exit);
  return (
    <AbsoluteFill>
      <img
        src={src}
        style={{
          position: 'absolute',
          width: w,
          left: at.x * width - w / 2,
          top: at.y * height - w / 2 + dy + bob,
          transform: `scale(${scale}) rotate(${tilt}deg)`,
          opacity: Math.min(1, enter * 2),
          filter: 'drop-shadow(0 18px 24px rgba(0,0,0,0.45))',
        }}
      />
    </AbsoluteFill>
  );
}
