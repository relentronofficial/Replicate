import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dashboard } from '../components/Dashboard';
import { DropZone } from '../components/DropZone';
import { Processing } from '../components/Processing';
import { FakeStream, GID, fakeApi, generation } from './helpers';
import { cleanup } from '@testing-library/react';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const file = (name: string, type: string, size = 1000) => {
  const f = new File(['x'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};

async function pick(input: HTMLElement, f: File) {
  await act(async () => {
    fireEvent.change(input, { target: { files: [f] } });
  });
}

describe('DropZone validation messages', () => {
  const zone = (duration: number | null, kind: 'reference' | 'source' = 'reference') => {
    const onChange = vi.fn();
    render(
      <DropZone
        kind={kind}
        step="①"
        title="Reference Reel"
        hint="hint"
        readDuration={async () => duration}
        onChange={onChange}
      />,
    );
    return { input: screen.getByLabelText(/Reference Reel/, { selector: 'input' }), onChange };
  };

  it('rejects a file that is not a video', async () => {
    const { input, onChange } = zone(10);
    await pick(input, file('photo.png', 'image/png'));
    expect(screen.getByRole('alert').textContent).toContain('Choose a video file');
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('rejects files over 500 MB', async () => {
    const { input } = zone(10);
    await pick(input, file('big.mp4', 'video/mp4', 600 * 1024 * 1024));
    expect(screen.getByRole('alert').textContent).toContain('over 500 MB');
  });

  it('rejects a reference over 90 s and a source over 3 minutes', async () => {
    const { input } = zone(95);
    await pick(input, file('ref.mp4', 'video/mp4'));
    expect(screen.getByRole('alert').textContent).toContain('90 seconds or shorter');
    cleanup();
    const source = zone(200, 'source');
    await pick(source.input, file('src.mp4', 'video/mp4'));
    expect(screen.getByRole('alert').textContent).toContain('3 minutes or shorter');
  });

  it('accepts a valid video and shows its name', async () => {
    const { input, onChange } = zone(30);
    await pick(input, file('reel.mp4', 'video/mp4'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('reel.mp4')).toBeTruthy();
    expect(onChange).toHaveBeenCalledWith(expect.any(File));
  });
});

describe('Processing screen', () => {
  it('shows each step within 2 s of the worker emitting it, in English and Tanglish', async () => {
    const stream = new FakeStream();
    render(<Processing generationId={GID} api={fakeApi()} openStream={() => stream} />);
    act(() =>
      stream.emit('progress', {
        type: 'progress',
        generationId: GID,
        phase: 'analyzing',
        step: 'detecting_cuts',
        pct: 12,
        label: { en: 'Detecting cuts', 'ta-Latn': 'Cuts kandupidikkirom' },
      }),
    );
    expect(await screen.findByText('Detecting cuts', {}, { timeout: 2000 })).toBeTruthy();
    expect(screen.getByText(/Cuts kandupidikkirom/)).toBeTruthy();
    act(() =>
      stream.emit('progress', {
        type: 'progress',
        generationId: GID,
        phase: 'planning',
        step: 'writing_plan',
        pct: 60,
        label: { en: 'Writing the edit plan', 'ta-Latn': 'Edit plan ezhudhurom' },
      }),
    );
    expect(await screen.findByText('Writing the edit plan', {}, { timeout: 2000 })).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Overall progress' })).toHaveProperty(
      'value',
      60,
    );
  });

  it('falls back to polling every 3 s when the stream disconnects', async () => {
    vi.useFakeTimers();
    const stream = new FakeStream();
    let calls = 0;
    const api = fakeApi({
      getGeneration: vi.fn(async () => {
        calls++;
        return calls < 3
          ? generation({ status: 'rendering', step: 'encoding', pct: 80 })
          : generation({ status: 'completed' });
      }),
    });
    render(<Processing generationId={GID} api={api} openStream={() => stream} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls).toBe(1); // initial state
    act(() => stream.fail());
    expect(stream.closed).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2999);
    });
    expect(calls).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(calls).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(calls).toBe(3);
    vi.useRealTimers();
    expect(await screen.findByText('Your Reel is ready')).toBeTruthy();
  });

  it('shows the message for a failed generation and retries it', async () => {
    const stream = new FakeStream();
    const navigate = vi.fn();
    const api = fakeApi();
    render(
      <Processing generationId={GID} api={api} openStream={() => stream} navigate={navigate} />,
    );
    await waitFor(() => expect(api.getGeneration).toHaveBeenCalled());
    act(() =>
      stream.emit('failed', {
        type: 'failed',
        generationId: GID,
        phase: 'failed',
        code: 'PLAN_INVALID',
        message: 'x',
        label: { en: 'x', 'ta-Latn': 'x' },
      }),
    );
    expect(await screen.findByText(/couldn't plan an edit for this video/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith('/generations/0193aaaa-0000-7000-8000-000000000099'),
    );
    expect(api.createGeneration).toHaveBeenCalledWith('0193aaaa-0000-7000-8000-000000000002');
  });

  it('shows the player and download link when the Reel is ready', async () => {
    const stream = new FakeStream();
    render(<Processing generationId={GID} api={fakeApi()} openStream={() => stream} />);
    act(() =>
      stream.emit('completed', {
        type: 'completed',
        generationId: GID,
        phase: 'completed',
        pct: 100,
        label: { en: 'x', 'ta-Latn': 'x' },
        outputAssetId: null,
      }),
    );
    const link = await screen.findByRole('link', { name: 'Download' });
    expect(link.getAttribute('href')).toBe(`/generations/${GID}/download`);
    expect(screen.getByLabelText('Your Reel').getAttribute('src')).toBe(
      'http://storage.test/reel.mp4',
    );
  });

  it('shows what the video model found in the reference', async () => {
    const stream = new FakeStream();
    const api = fakeApi({
      getGeneration: vi.fn(async () =>
        generation({
          status: 'completed',
          referenceBreakdown: {
            summary: 'Talking head with motion graphics.',
            techniques: [
              { technique: 'typewriterTitle', count: 3 },
              { technique: 'backgroundReplace', count: 2 },
            ],
            events: [
              {
                at: 0.4,
                until: 2,
                technique: 'typewriterTitle',
                description: 'types on with a cursor',
                text: 'CUSTOMER DATA',
              },
            ],
            coverage: null,
          },
        }),
      ),
    });
    render(<Processing generationId={GID} api={api} openStream={() => stream} />);
    expect(await screen.findByText('What Replicut found in your reference')).toBeTruthy();
    expect(screen.getByText('Typewriter title × 3')).toBeTruthy();
    expect(screen.getByText('Background replaced × 2')).toBeTruthy();
    expect(screen.getByText(/CUSTOMER DATA/)).toBeTruthy();
  });

  it('says which of the reference techniques the Reel recreates', async () => {
    const api = fakeApi({
      getGeneration: vi.fn(async () =>
        generation({
          status: 'completed',
          referenceBreakdown: {
            summary: 'Talking head with motion graphics.',
            techniques: [],
            events: [],
            coverage: [
              { technique: 'typewriterTitle', inReference: 3, status: 'recreated' },
              { technique: 'screenRecording', inReference: 2, status: 'needsFootage' },
              { technique: 'glitch', inReference: 1, status: 'notYet' },
            ],
          },
        }),
      ),
    });
    render(<Processing generationId={GID} api={api} openStream={() => new FakeStream()} />);
    expect(await screen.findByText('Your Reel recreates 1 of 3 techniques.')).toBeTruthy();
    expect(screen.getByText('✓ Typewriter title × 3')).toBeTruthy();
    expect(screen.getByText('Screen recording × 2 (needs your footage)')).toBeTruthy();
    expect(screen.getByText('Glitch × 1 (not recreated yet)')).toBeTruthy();
  });
});

describe('accessibility (axe-core)', () => {
  async function expectNoSeriousViolations(container: HTMLElement) {
    const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    const serious = result.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(serious.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  }

  it('dashboard', async () => {
    const { container } = render(
      <Dashboard api={fakeApi()} readDuration={async () => 10} navigate={vi.fn()} />,
    );
    await waitFor(() => screen.getByText('No Reels yet.'));
    await expectNoSeriousViolations(container);
  });

  it('processing', async () => {
    const stream = new FakeStream();
    const { container } = render(
      <Processing generationId={GID} api={fakeApi()} openStream={() => stream} />,
    );
    act(() =>
      stream.emit('progress', {
        type: 'progress',
        generationId: GID,
        phase: 'analyzing',
        step: 'detecting_cuts',
        pct: 12,
        label: { en: 'Detecting cuts', 'ta-Latn': 'Cuts kandupidikkirom' },
      }),
    );
    await screen.findByText('Detecting cuts');
    await expectNoSeriousViolations(container);
  });

  it('output', async () => {
    const stream = new FakeStream();
    const { container } = render(
      <Processing generationId={GID} api={fakeApi()} openStream={() => stream} />,
    );
    act(() =>
      stream.emit('completed', {
        type: 'completed',
        generationId: GID,
        phase: 'completed',
        pct: 100,
        label: { en: 'x', 'ta-Latn': 'x' },
        outputAssetId: null,
      }),
    );
    await screen.findByRole('link', { name: 'Download' });
    await expectNoSeriousViolations(container);
  });
});
