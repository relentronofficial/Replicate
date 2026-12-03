'use client';

import type { MusicChoice, ProjectSummary } from '@replicut/schemas';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError, api as defaultApi, type Api } from '../lib/api';
import { uploadFile } from '../lib/upload';
import { readDuration as defaultReadDuration } from '../lib/validate';
import { DropZone } from './DropZone';
import { MusicPicker, validChoice } from './MusicPicker';

export interface DashboardProps {
  api?: Api;
  readDuration?: (file: File) => Promise<number | null>;
  upload?: typeof uploadFile;
  navigate?: (path: string) => void;
}

/** Dashboard (PRD 3.2): reference + source, attestation, Create My Reel, past projects. */
export function Dashboard({
  api = defaultApi,
  readDuration = defaultReadDuration,
  upload = uploadFile,
  navigate,
}: DashboardProps) {
  const router = useRouter();
  const go = navigate ?? ((path: string) => router.push(path));
  const [reference, setReference] = useState<File | null>(null);
  const [source, setSource] = useState<File | null>(null);
  const [attested, setAttested] = useState(false);
  const [progress, setProgress] = useState<{ reference: number | null; source: number | null }>({
    reference: null,
    source: null,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [handle, setHandle] = useState('');
  const [music, setMusic] = useState<MusicChoice>({ mode: 'match' });
  const validHandle = /^@?[A-Za-z0-9._]{0,30}$/.test(handle.trim());

  // The handle is a per-browser convenience; the page works without storage.
  useEffect(() => {
    try {
      setHandle(localStorage.getItem('replicut.instagramHandle') ?? '');
    } catch {
      // Storage blocked: start empty.
    }
  }, []);

  useEffect(() => {
    api.listProjects().then(setProjects, () => setProjects([]));
  }, [api]);

  async function send(kind: 'reference' | 'source', file: File) {
    const { assetId, uploadUrl } = await api.createUpload(kind, file);
    await upload(uploadUrl, file, (f) => setProgress((p) => ({ ...p, [kind]: f })));
    await api.completeUpload(assetId);
    return assetId;
  }

  async function create() {
    if (!reference || !source) return;
    setBusy(true);
    setError(null);
    try {
      const [refId, srcId] = await Promise.all([
        send('reference', reference),
        send('source', source),
      ]);
      const h = handle.trim();
      try {
        localStorage.setItem('replicut.instagramHandle', h);
      } catch {
        // Storage blocked: nothing to remember.
      }
      const project = await api.createProject(
        refId,
        srcId,
        h.replace(/^@/, '') || undefined,
        music,
      );
      const generation = await api.createGeneration(project.id);
      go(`/generations/${generation.id}`);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Upload failed. Check your connection and try again.',
      );
      setBusy(false);
    }
  }

  const ready = reference && source && attested && validHandle && validChoice(music) && !busy;
  return (
    <main>
      <h1>Replicut</h1>
      <p className="tagline">
        Upload a reference. Upload your video. Let AI do the editing.
        <span lang="ta-Latn">
          {' '}
          Reference video kudunga, ungal video-va adhe vibe-la edit pannidum.
        </span>
      </p>
      <section aria-label="Your videos" className="zones">
        <DropZone
          kind="reference"
          step="①"
          title="Reference Reel"
          hint="The Reel to copy the style of (up to 90 s)"
          readDuration={readDuration}
          onChange={setReference}
          progress={progress.reference}
          disabled={busy}
        />
        <DropZone
          kind="source"
          step="②"
          title="Your video"
          hint="Your raw video (up to 3 min, 500 MB)"
          readDuration={readDuration}
          onChange={setSource}
          progress={progress.source}
          disabled={busy}
        />
      </section>
      <label className="handle">
        Your Instagram handle (optional, for the follow card at the end)
        <input
          type="text"
          inputMode="text"
          autoComplete="off"
          placeholder="@yourhandle"
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          disabled={busy}
          aria-invalid={!validHandle}
        />
      </label>
      {!validHandle && (
        <p role="alert" className="error">
          Use letters, numbers, dots and underscores only (up to 30).
        </p>
      )}
      <MusicPicker value={music} onChange={setMusic} api={api} upload={upload} disabled={busy} />
      <label className="attest">
        <input
          type="checkbox"
          checked={attested}
          onChange={(e) => setAttested(e.target.checked)}
          disabled={busy}
        />
        I own my video or have the rights to use it, and the reference is used only to learn its
        editing style.
      </label>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button type="button" className="primary" disabled={!ready} onClick={() => void create()}>
        {busy ? 'Uploading…' : '✨ Create My Reel'}
      </button>

      <section aria-labelledby="projects-heading" className="projects">
        <h2 id="projects-heading">Your Reels</h2>
        {projects.length === 0 ? (
          <p className="muted">No Reels yet.</p>
        ) : (
          <ul>
            {projects.map((p) => (
              <li key={p.id}>
                {p.latest ? (
                  <a href={`/generations/${p.latest.id}`}>
                    {p.title ?? `Reel from ${new Date(p.createdAt).toLocaleString()}`}, version{' '}
                    {p.latest.version}: {p.latest.status}
                  </a>
                ) : (
                  <span>{p.title ?? 'Untitled project'}: not started</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
