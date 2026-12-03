'use client';

import type { MusicChoice, MusicTrackDto } from '@replicut/schemas';
import { useEffect, useState } from 'react';
import { ApiError, api as defaultApi, type Api } from '../lib/api';
import { uploadFile } from '../lib/upload';

export interface MusicPickerProps {
  value: MusicChoice;
  onChange: (choice: MusicChoice) => void;
  api?: Api;
  upload?: typeof uploadFile;
  disabled?: boolean;
}

type Mode = MusicChoice['mode'];

const OPTIONS: { mode: Mode; title: string; hint: string }[] = [
  {
    mode: 'match',
    title: 'Match the reference',
    hint: 'A new, original track in the same tempo, key and feel. If you uploaded the exact song, we use it from the same point.',
  },
  {
    mode: 'track',
    title: 'My music',
    hint: 'A track from your library, or upload one you have the rights to.',
  },
  {
    mode: 'instagram',
    title: 'Add it in Instagram',
    hint: 'Your Reel comes without music; pick the song in Instagram when you post (Instagram licenses its music).',
  },
  { mode: 'none', title: 'No music', hint: 'Just your voice.' },
];

/**
 * Background music choice (engine 7). The reference's own audio is never used: the creator picks
 * an original matched track, their own track, Instagram's library at posting time, or none.
 */
export function MusicPicker({
  value,
  onChange,
  api = defaultApi,
  upload = uploadFile,
  disabled,
}: MusicPickerProps) {
  const [tracks, setTracks] = useState<MusicTrackDto[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [rights, setRights] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.listMusic().then(setTracks, () => setTracks([]));
  }, [api]);

  function pick(mode: Mode) {
    if (mode !== 'track') return onChange({ mode });
    const first = tracks[0];
    // Keep the mode selected even before a track exists, so the upload form shows.
    onChange(first ? { mode: 'track', trackId: first.id } : { mode: 'track', trackId: '' });
  }

  async function add() {
    if (!file || !title.trim() || !rights) return;
    setBusy(true);
    setError(null);
    try {
      const { assetId, uploadUrl } = await api.createUpload('music', file);
      await upload(uploadUrl, file, () => {});
      await api.completeUpload(assetId);
      const track = await api.addMusic(assetId, title.trim(), artist.trim() || undefined);
      setTracks((t) => [track, ...t]);
      onChange({ mode: 'track', trackId: track.id });
      setFile(null);
      setTitle('');
      setArtist('');
      setRights(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const off = disabled || busy;
  return (
    <fieldset className="music" disabled={off}>
      <legend>Background music</legend>
      {OPTIONS.map((o) => (
        <label key={o.mode} className="music-option">
          <input
            type="radio"
            name="music-mode"
            checked={value.mode === o.mode}
            onChange={() => pick(o.mode)}
          />
          <span>
            <strong>{o.title}</strong>
            <span className="muted"> {o.hint}</span>
          </span>
        </label>
      ))}
      {value.mode === 'track' && (
        <div className="music-track">
          {tracks.length > 0 && (
            <label>
              Track
              <select
                value={value.trackId}
                onChange={(e) => onChange({ mode: 'track', trackId: e.target.value })}
              >
                {tracks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                    {t.artist ? ` · ${t.artist}` : ''}
                    {t.source === 'generated' ? ' (composed for you)' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="music-upload">
            <label>
              Upload a track
              <input
                type="file"
                accept="audio/*,video/mp4"
                aria-label="Music file"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  setFile(f);
                  if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, ''));
                }}
              />
            </label>
            {file && (
              <>
                <label>
                  Title
                  <input value={title} onChange={(e) => setTitle(e.target.value)} />
                </label>
                <label>
                  Artist (optional)
                  <input value={artist} onChange={(e) => setArtist(e.target.value)} />
                </label>
                <label className="attest">
                  <input
                    type="checkbox"
                    checked={rights}
                    onChange={(e) => setRights(e.target.checked)}
                  />
                  I own this music or have a licence to use it in my Reels.
                </label>
                <button
                  type="button"
                  disabled={!title.trim() || !rights}
                  onClick={() => void add()}
                >
                  {busy ? 'Uploading…' : 'Add to my music'}
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** "1:05" from seconds. */
export const mmss = (sec: number) =>
  `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

/** A choice the API accepts: `track` needs a picked track. */
export const validChoice = (c: MusicChoice) => c.mode !== 'track' || c.trackId !== '';
