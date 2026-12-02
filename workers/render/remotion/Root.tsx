import { Composition } from 'remotion';
import { Title, type TitleProps } from './Title';

const defaults: TitleProps = {
  text: 'LEADS',
  look: 'glow',
  color: '#f4c542',
  durationSec: 1.6,
};

/** Compositions rendered by the render worker (transparent clips overlaid by FFmpeg). */
export function Root() {
  return (
    <Composition
      id="Title"
      component={Title}
      width={1080}
      height={1920}
      fps={30}
      durationInFrames={48}
      defaultProps={defaults}
      calculateMetadata={({ props }) => ({
        durationInFrames: Math.max(6, Math.round(props.durationSec * 30)),
      })}
    />
  );
}
