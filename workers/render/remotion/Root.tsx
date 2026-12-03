import { Composition } from 'remotion';
import {
  Follow,
  Particles,
  Stamp,
  type FollowProps,
  type ParticlesProps,
  type StampProps,
} from './Graphics';
import { Title, type TitleProps } from './Title';

const size = { width: 1080, height: 1920, fps: 30, durationInFrames: 48 } as const;
const frames = ({ props }: { props: { durationSec: number } }) => ({
  durationInFrames: Math.max(6, Math.round(props.durationSec * 30)),
});

const title: TitleProps = { text: 'LEADS', look: 'glow', color: '#f4c542', durationSec: 1.6 };
const stamp: StampProps = { text: 'DISCLAIMER', color: '#e0262b', durationSec: 2 };
const particles: ParticlesProps = { color: '#ff9a3c', durationSec: 3 };
const follow: FollowProps = { handle: 'replicut', durationSec: 3 };

/** Compositions rendered by the render worker (transparent clips overlaid by FFmpeg). */
export function Root() {
  return (
    <>
      <Composition
        id="Title"
        component={Title}
        {...size}
        defaultProps={title}
        calculateMetadata={frames}
      />
      <Composition
        id="Stamp"
        component={Stamp}
        {...size}
        defaultProps={stamp}
        calculateMetadata={frames}
      />
      <Composition
        id="Particles"
        component={Particles}
        {...size}
        defaultProps={particles}
        calculateMetadata={frames}
      />
      <Composition
        id="Follow"
        component={Follow}
        {...size}
        defaultProps={follow}
        calculateMetadata={frames}
      />
    </>
  );
}
