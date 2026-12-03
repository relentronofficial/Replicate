import { UPLOAD_LIMITS, type UploadKind } from '@replicut/schemas';

export interface Picked {
  type: string;
  size: number;
  /** Seconds, read from the file's metadata in the browser; null when unknown. */
  durationSec: number | null;
}

/** Checks a picked file before uploading (the api checks again with ffprobe, PRD UP-2). */
export function validatePick(kind: UploadKind, file: Picked): string | null {
  if (!file.type.startsWith('video/')) return 'Choose a video file (MP4 or MOV).';
  if (file.size > UPLOAD_LIMITS.maxBytes)
    return 'This file is over 500 MB. Choose a smaller video.';
  const limit = kind === 'reference' ? UPLOAD_LIMITS.maxReferenceSec : UPLOAD_LIMITS.maxSourceSec;
  if (file.durationSec !== null && file.durationSec > limit) {
    return kind === 'reference'
      ? 'The reference Reel must be 90 seconds or shorter.'
      : 'Your video must be 3 minutes or shorter.';
  }
  return null;
}

/** Reads a video file's duration via a detached <video> element. */
export function readDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    const done = (value: number | null) => {
      URL.revokeObjectURL(url);
      resolve(value);
    };
    video.preload = 'metadata';
    video.onloadedmetadata = () => done(Number.isFinite(video.duration) ? video.duration : null);
    video.onerror = () => done(null);
    video.src = url;
  });
}
