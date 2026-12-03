import { execFileSync } from 'node:child_process';
import { AiService, FixtureProvider, ModelRouter, PromptRegistry } from '@replicut/ai';
import { PlanResult, type StyleDNA } from '@replicut/schemas';
import { describe, expect, it } from 'vitest';
import { heuristicPlan } from '../src/heuristic.js';
import { chooseMusic, closestTrack, musicGainDb } from '../src/music.js';
import { runPlan } from '../src/plan-job.js';
import { planInput, routes, style } from './fixtures.js';

const wav = execFileSync('ffmpeg', [
  '-v',
  'error',
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=220:duration=3',
  '-f',
  'wav',
  '-',
]);
const musicRoutes = [
  ...routes,
  { role: 'music' as const, priority: 1, modelId: 'music/clip' },
  { role: 'music' as const, priority: 2, modelId: 'music/pro' },
];
const measuredMusic = {
  bpm: 120,
  energy: 'medium' as const,
  mood: 'uplifting',
  duckUnderSpeech: true,
  key: 'A minor',
  levelDb: -11,
};
const measured: StyleDNA = { ...style, music: measuredMusic };
const track = (id: string, bpm: number | null, durationSec = 60) => ({
  id,
  title: id,
  durationSec,
  bpm,
  offsetSec: null,
});
const service = (provider: FixtureProvider) =>
  new AiService({ provider, router: new ModelRouter(musicRoutes), prompts: new PromptRegistry() });

describe('music (engine 7)', () => {
  const input = planInput({ styleDna: measured });
  const plan = heuristicPlan(input.styleDna, input.contentDna);

  it('sets the level under the voice from the reference, within safe bounds', () => {
    expect(musicGainDb(measured)).toBe(-11);
    expect(musicGainDb({ ...style, music: { ...measuredMusic, levelDb: -40 } })).toBe(-24);
    expect(musicGainDb({ ...style, music: 'unknown' })).toBe(-14);
  });

  it('plays the chosen library track from the reference position in the song', async () => {
    const chosen = await chooseMusic(
      {
        ...input,
        music: { mode: 'track', track: { ...track('t1', 100), offsetSec: 42 }, library: [] },
      },
      plan,
      measured,
      null,
      null,
    );
    expect(chosen.music).toEqual({
      trackId: 't1',
      gainDb: -11,
      duck: true,
      beatAlign: false,
      startSec: 42,
    });
  });

  it('composes an original track in the reference tempo, key and style', async () => {
    const provider = new FixtureProvider([]);
    provider.musicAudio = wav;
    const ai = service(provider);
    const timeline = {
      summary: 's',
      events: [],
      music: { style: 'lo-fi piano with soft drums', title: null, artist: null },
    };
    const chosen = await chooseMusic(
      { ...input, music: { mode: 'match', track: null, library: [] } },
      plan,
      measured,
      timeline,
      ai,
    );
    expect(chosen.music?.trackId).toBe('generated');
    expect(chosen.generated).toMatchObject({
      modelId: 'music/clip',
      title: 'Original track, 120 BPM, A minor',
    });
    expect(chosen.generated!.durationSec).toBeCloseTo(3, 0);
    const prompt = provider.musicRequests[0]?.prompt ?? '';
    expect(prompt).toContain('120 BPM, A minor, medium energy, uplifting mood');
    expect(prompt).toContain('lo-fi piano with soft drums');
    expect(prompt).toContain('no vocals');
    expect(ai.calls.map((c) => c.promptRef)).toEqual(['music-bed@1']);
  });

  it('skips 30 s clip models for a longer Reel', async () => {
    const provider = new FixtureProvider([]);
    provider.musicAudio = wav;
    const long = { ...plan, segments: [{ ...plan.segments[0]!, in: 0, out: 45 }] };
    const chosen = await chooseMusic(
      { ...input, music: { mode: 'match', track: null, library: [] } },
      long,
      measured,
      null,
      service(provider),
    );
    expect(chosen.generated?.modelId).toBe('music/pro');
  });

  it('falls back to the closest library track when composing fails', async () => {
    const provider = new FixtureProvider([]); // musicAudio null: every model fails
    const library = [track('slow', 80), track('near', 118), track('short', 120, 5)];
    const chosen = await chooseMusic(
      { ...input, music: { mode: 'match', track: null, library } },
      plan,
      measured,
      null,
      service(provider),
    );
    expect(chosen.music?.trackId).toBe('near');
    expect(chosen.generated).toBeNull();
    expect(closestTrack([], 120, 20)).toBeNull();
  });

  it('adds no music when the reference has none, or for Instagram and none', async () => {
    const quiet = { ...style, music: 'unknown' as const };
    for (const mode of ['match', 'instagram', 'none'] as const) {
      const chosen = await chooseMusic(
        { ...input, music: { mode, track: null, library: [] } },
        plan,
        mode === 'match' ? quiet : measured,
        null,
        null,
      );
      expect(chosen.music).toBeUndefined();
    }
  });

  it('runs in the plan job and ships the composed track with the plan', async () => {
    const provider = new FixtureProvider(() => ({ content: '{}' }));
    provider.musicAudio = wav;
    const result = PlanResult.parse(
      await runPlan(
        planInput({
          styleDna: measured,
          models: musicRoutes,
          music: { mode: 'match', track: null, library: [] },
        }),
        async () => {},
        provider,
      ),
    );
    expect(result.editPlan.music).toMatchObject({ trackId: 'generated', gainDb: -11, duck: true });
    expect(result.generatedMusic?.audioBase64).toBeTruthy();
    expect(result.aiCalls.some((c) => c.promptRef === 'music-bed@1' && c.ok)).toBe(true);
  }, 60_000);
});
