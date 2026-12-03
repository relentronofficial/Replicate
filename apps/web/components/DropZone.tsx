'use client';

import type { UploadKind } from '@replicut/schemas';
import { useId, useState, type ChangeEvent, type DragEvent } from 'react';
import { validatePick, type Picked } from '../lib/validate';

export interface DropZoneProps {
  kind: UploadKind;
  step: string;
  title: string;
  hint: string;
  /** Reads duration in the browser; injectable for tests. */
  readDuration: (file: File) => Promise<number | null>;
  onChange: (file: File | null) => void;
  progress?: number | null;
  disabled?: boolean;
}

export function DropZone({
  kind,
  step,
  title,
  hint,
  readDuration,
  onChange,
  progress,
  disabled,
}: DropZoneProps) {
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [over, setOver] = useState(false);

  async function pick(file: File | undefined) {
    if (!file) return;
    const picked: Picked = {
      type: file.type,
      size: file.size,
      durationSec: await readDuration(file),
    };
    const problem = validatePick(kind, picked);
    setError(problem);
    setName(problem ? null : file.name);
    onChange(problem ? null : file);
  }

  const onDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setOver(false);
    if (!disabled) void pick(e.dataTransfer.files[0]);
  };

  return (
    <div className="dropzone-wrap">
      <label
        htmlFor={id}
        className={`dropzone${over ? ' over' : ''}${error ? ' invalid' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <span className="step" aria-hidden="true">
          {step}
        </span>
        <span className="title">{title}</span>
        <span className="hint">{name ?? hint}</span>
        {progress !== null && progress !== undefined && (
          <progress
            value={Math.round(progress * 100)}
            max={100}
            aria-label={`${title} upload progress`}
          />
        )}
      </label>
      <input
        id={id}
        className="visually-hidden"
        type="file"
        accept="video/*"
        disabled={disabled}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e: ChangeEvent<HTMLInputElement>) => void pick(e.target.files?.[0])}
      />
      {error && (
        <p id={`${id}-error`} role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  );
}
