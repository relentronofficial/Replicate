'use client';

import {
  labelFor,
  type GenerationDto,
  type MusicChoice,
  type Label,
  type ProgressEvent,
} from '@replicut/schemas';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api as defaultApi, type Api } from '../lib/api';
import { messageFor } from '../lib/messages';
import { MusicPicker, mmss, validChoice } from './MusicPicker';
import { ReferenceBreakdown } from './ReferenceBreakdown';

/** The subset of EventSource the screen uses, so tests can drive it. */
export interface EventStream {
  addEventListener(type: string, listener: (e: MessageEvent<string>) => void): void;
  onerror: ((e: Event) => void) | null;
  close(): void;
}

export interface ProcessingProps {
  generationId: string;
  api?: Api;
  openStream?: (url: string) => EventStream;
  /** Polling interval when the stream drops (PRD 5.2: 3 s). */
  pollMs?: number;
  navigate?: (path: string) => void;
}

type State =
  | { kind: 'running'; pct: number; steps: { step: string; label: Label }[] }
  | { kind: 'completed'; url: string | null }
  | { kind: 'failed'; code: string };

const openEventSource = (url: string): EventStream =>
  new EventSource(url) as unknown as EventStream;

/** Processing and output screens (PRD 3.2): live steps over SSE, then the Reel or the error. */
export function Processing({
  generationId,
  api = defaultApi,
  openStream = openEventSource,
  pollMs = 3000,
  navigate,
}: ProcessingProps) {
  const router = useRouter();
  const go = navigate ?? ((path: string) => router.push(path));
  const [state, setState] = useState<State>({ kind: 'running', pct: 0, steps: [] });
  const [projectId, setProjectId] = useState<string | null>(null);
  const [breakdown, setBreakdown] = useState<GenerationDto['referenceBreakdown']>(null);
  const [music, setMusic] = useState<GenerationDto['music'] | null>(null);
  const done = useRef(false);

  useEffect(() => {
    let poll: ReturnType<typeof setInterval> | undefined;
    done.current = false;

    const finish = async (completed: boolean, code?: string, dto?: GenerationDto) => {
      if (done.current) return;
      done.current = true;
      clearInterval(poll);
      if (!completed) {
        setState({ kind: 'failed', code: code ?? 'UNKNOWN' });
        return;
      }
      // The reference breakdown is saved by the plan step; fetch it unless we already have it.
      if (dto) {
        setBreakdown(dto.referenceBreakdown);
        setMusic(dto.music);
      } else
        api.getGeneration(generationId).then(
          (g) => {
            setBreakdown(g.referenceBreakdown);
            setMusic(g.music);
          },
          () => {},
        );
      const download = await api.download(generationId).catch(() => null);
      setState({ kind: 'completed', url: download?.url ?? null });
    };

    const step = (name: string, pct: number) =>
      setState((s) => {
        if (s.kind !== 'running') return s;
        const steps = s.steps.some((x) => x.step === name)
          ? s.steps
          : [...s.steps, { step: name, label: labelFor(name) }];
        return { kind: 'running', pct: Math.max(s.pct, pct), steps };
      });

    const fromDto = (g: GenerationDto) => {
      setProjectId(g.projectId);
      if (g.music) setMusic(g.music);
      if (g.referenceBreakdown) setBreakdown(g.referenceBreakdown);
      if (g.status === 'completed') void finish(true, undefined, g);
      else if (g.status === 'failed' || g.status === 'cancelled')
        void finish(false, g.errorCode ?? 'UNKNOWN');
      else if (g.step) step(g.step, g.pct);
    };

    api.getGeneration(generationId).then(fromDto, () => {});

    const stream = openStream(api.eventsUrl(generationId));
    const onEvent = (e: MessageEvent<string>) => {
      const event = JSON.parse(e.data) as ProgressEvent;
      if (event.type === 'progress') step(event.step, event.pct);
      else if (event.type === 'completed') void finish(true);
      else void finish(false, event.code);
    };
    for (const type of ['progress', 'completed', 'failed']) stream.addEventListener(type, onEvent);
    stream.onerror = () => {
      // The stream dropped: poll GET /generations/:id instead (PRD 5.2).
      stream.close();
      if (done.current || poll) return;
      poll = setInterval(() => {
        api.getGeneration(generationId).then(fromDto, () => {});
      }, pollMs);
    };
    return () => {
      done.current = true;
      stream.close();
      clearInterval(poll);
    };
  }, [api, generationId, openStream, pollMs]);

  async function retry() {
    if (!projectId) return;
    const next = await api.createGeneration(projectId);
    go(`/generations/${next.id}`);
  }

  if (state.kind === 'completed') {
    return (
      <main>
        <h1>Your Reel is ready</h1>
        <p lang="ta-Latn" className="muted">
          Ungal Reel ready!
        </p>
        {state.url ? (
          <>
            <video className="player" src={state.url} controls playsInline aria-label="Your Reel" />
            <p>
              <a className="primary button" href={`/generations/${generationId}/download`} download>
                Download
              </a>
            </p>
          </>
        ) : (
          <p role="alert">The Reel is ready but could not be loaded. Refresh to try again.</p>
        )}
        {music ? (
          <MusicPanel
            music={music}
            api={api}
            remake={async (choice) => {
              if (!projectId) return;
              await api.updateProject(projectId, choice);
              const next = await api.createGeneration(projectId);
              go(`/generations/${next.id}`);
            }}
          />
        ) : null}
        {breakdown ? <ReferenceBreakdown breakdown={breakdown} /> : null}
        <p>
          <a href="/">Make another Reel</a>
        </p>
      </main>
    );
  }

  if (state.kind === 'failed') {
    const message = messageFor(state.code);
    return (
      <main>
        <h1>We couldn&apos;t make this Reel</h1>
        <div role="alert">
          <p>{message.en}</p>
          <p lang="ta-Latn" className="muted">
            {message['ta-Latn']}
          </p>
        </div>
        <button
          type="button"
          className="primary"
          onClick={() => void retry()}
          disabled={!projectId}
        >
          Try again
        </button>
        <p>
          <a href="/">Back to start</a>
        </p>
      </main>
    );
  }

  return (
    <main>
      <h1>Making your Reel…</h1>
      <progress value={state.pct} max={100} aria-label="Overall progress" />
      <ol className="steps" aria-live="polite">
        {state.steps.map((s, i) => (
          <li key={s.step} className={i === state.steps.length - 1 ? 'current' : 'done'}>
            <span>{s.label.en}</span>
            <span lang="ta-Latn" className="muted">
              {' '}
              · {s.label['ta-Latn']}
            </span>
          </li>
        ))}
      </ol>
      {breakdown ? <ReferenceBreakdown breakdown={breakdown} /> : null}
    </main>
  );
}

/** The reference's music, the music this Reel uses, and a way to change it (engine 7). */
export function MusicPanel({
  music,
  api,
  remake,
}: {
  music: GenerationDto['music'];
  api: Api;
  remake: (choice: MusicChoice) => Promise<void>;
}) {
  const [choice, setChoice] = useState<MusicChoice>(music.choice);
  const [busy, setBusy] = useState(false);
  const ref = music.reference;
  const song = ref?.match ?? ref?.guess ?? null;
  const verified = Boolean(ref?.match);
  const start = ref?.match?.offsetSec;
  const changed = JSON.stringify(choice) !== JSON.stringify(music.choice);
  return (
    <section aria-labelledby="music-heading" className="music-panel">
      <h2 id="music-heading">Music</h2>
      {ref && (ref.bpm || ref.key || ref.style || song) ? (
        <p>
          Reference music:{' '}
          {[ref.bpm ? `${Math.round(ref.bpm)} BPM` : null, ref.key, ref.style]
            .filter(Boolean)
            .join(' · ')}
          {song ? (
            <>
              <br />
              Song: <strong>{song.title}</strong> by {song.artist}
              {verified ? (
                ref?.match?.link ? (
                  <>
                    {' '}
                    (
                    <a href={ref.match.link} target="_blank" rel="noreferrer">
                      listen
                    </a>
                    )
                  </>
                ) : null
              ) : (
                <span className="muted"> (a guess from the video model, not verified)</span>
              )}
              {start != null ? <span> from {mmss(start)}</span> : null}
            </>
          ) : null}
        </p>
      ) : (
        <p className="muted">We found no background music in the reference.</p>
      )}
      <p>
        This Reel:{' '}
        {music.choice.mode === 'instagram'
          ? 'no music in the file, add it in Instagram.'
          : music.choice.mode === 'none'
            ? 'no music.'
            : music.track
              ? `${music.track.title}${music.track.artist ? ` · ${music.track.artist}` : ''}${
                  music.track.source === 'generated' ? ' (an original track composed for you)' : ''
                }`
              : 'no music.'}
      </p>
      {music.choice.mode === 'instagram' ? (
        <p className="note">
          When you post: tap <strong>Add audio</strong>
          {song ? (
            <>
              , search <strong>{`${song.title} ${song.artist}`}</strong>
              {start != null ? <>, and start it at {mmss(start)}</> : null}
            </>
          ) : (
            <>, and pick a song</>
          )}
          . Instagram licenses the songs in its library for Reels.
        </p>
      ) : null}
      <details>
        <summary>Change the music</summary>
        <MusicPicker value={choice} onChange={setChoice} api={api} disabled={busy} />
        <button
          type="button"
          className="primary"
          disabled={!changed || !validChoice(choice) || busy}
          onClick={() => {
            setBusy(true);
            remake(choice).catch(() => setBusy(false));
          }}
        >
          Make it again with this music
        </button>
      </details>
    </section>
  );
}
