"""Background music of the reference (engine 7), measured with the voice separated out.

The voice and the music are pulled apart with REPET-SIM (librosa's nearest-neighbour filter):
music repeats, speech does not. The separated music is only measured here (tempo, beats, key,
level under the voice, where it plays) and optionally fingerprinted to name the song. It is never
stored or handed to the renderer, which may use only the creator's footage and their music.
"""

from __future__ import annotations

import io
import json
import os
import urllib.parse
import urllib.request
import wave
from dataclasses import dataclass

import librosa
import numpy as np
import numpy.typing as npt

from replicut_analyze.analysis import audio

#: Music in a one-second window: the quietest frames (the gaps between words) stay louder than
#: this (dBFS) and tonal (spectral flatness below GAP_FLATNESS); room noise is flat, silence quiet.
GAP_DB = -50.0
GAP_FLATNESS = 0.2
#: Krumhansl-Kessler key profiles (major, minor), C first.
MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


@dataclass(frozen=True)
class MusicMeasure:
    rhythm: audio.Rhythm
    key: str | None
    level_db: float | None
    presence: float
    start_sec: float | None
    end_sec: float | None


def separate(
    samples: npt.NDArray[np.float32], sample_rate: int
) -> tuple[npt.NDArray[np.float32], npt.NDArray[np.float32]]:
    """(music, voice): REPET-SIM soft masks over the magnitude spectrogram."""
    stft = librosa.stft(samples)
    full, phase = librosa.magphase(stft)
    width = int(librosa.time_to_frames(2, sr=sample_rate))
    rep = librosa.decompose.nn_filter(full, aggregate=np.median, metric="cosine", width=width)
    rep = np.minimum(full, rep)
    music_mask = librosa.util.softmask(rep, 2 * (full - rep), power=2)
    voice_mask = librosa.util.softmask(full - rep, 10 * rep, power=2)
    music = librosa.istft(music_mask * full * phase, length=len(samples))
    voice = librosa.istft(voice_mask * full * phase, length=len(samples))
    return music.astype(np.float32), voice.astype(np.float32)


def _window_db(x: npt.NDArray[np.float32], sample_rate: int) -> npt.NDArray[np.float64]:
    """RMS level of each whole second, dBFS."""
    n = len(x) // sample_rate
    if n == 0:
        return np.zeros(0)
    w = x[: n * sample_rate].astype(np.float64).reshape(n, sample_rate)
    return np.asarray(20 * np.log10(np.maximum(np.sqrt((w**2).mean(axis=1)), 1e-9)))


def estimate_key(music: npt.NDArray[np.float32], sample_rate: int) -> str | None:
    """Most likely key ("A minor") from mean chroma against the key profiles."""
    chroma = librosa.feature.chroma_cqt(y=music, sr=sample_rate).mean(axis=1)
    if not np.isfinite(chroma).all() or float(chroma.std()) < 1e-6:
        return None
    best, name = -2.0, None
    for i in range(12):
        for profile, mode in ((MAJOR, "major"), (MINOR, "minor")):
            r = float(np.corrcoef(chroma, np.roll(profile, i))[0, 1])
            if r > best:
                best, name = r, f"{NOTES[i]} {mode}"
    return name if best > 0.3 else None


def presence_windows(samples: npt.NDArray[np.float32], sample_rate: int) -> npt.NDArray[np.bool_]:
    """Per whole second: True when music plays. Speech has gaps between words; music fills them
    with tonal sound, so the quietest 30% of frames stay loud and tonal."""
    spec = np.abs(librosa.stft(samples))
    rms = librosa.feature.rms(S=spec)[0]
    flat = librosa.feature.spectral_flatness(S=spec)[0]
    fps = sample_rate / 512
    out = []
    for w in range(len(samples) // sample_rate):
        a, b = int(w * fps), int((w + 1) * fps)
        r, f = rms[a:b], flat[a:b]
        if len(r) == 0:
            out.append(False)
            continue
        quiet = np.argsort(r)[: max(1, int(0.3 * len(r)))]
        level = 20 * np.log10(float(np.median(r[quiet])) + 1e-9)
        out.append(level > GAP_DB and float(np.median(f[quiet])) < GAP_FLATNESS)
    return np.array(out, dtype=bool)


def measure(samples: npt.NDArray[np.float32], sample_rate: int) -> MusicMeasure | None:
    """Music measurements of a mix; None when no music plays under the voice for 2 s or more."""
    if len(samples) < sample_rate * 2:
        return None
    present = presence_windows(samples, sample_rate)
    if int(present.sum()) < 2:
        return None
    idx = np.flatnonzero(present)
    start, end = int(idx[0]), int(idx[-1] + 1)
    # Tempo from the percussive part while the music plays: the voice is mostly harmonic, and
    # the voice/music separation would smear the drum hits.
    part = samples[start * sample_rate : end * sample_rate]
    _, percussive = librosa.effects.hpss(part, margin=3.0)
    pulse = audio.rhythm(percussive, sample_rate) or audio.rhythm(part, sample_rate)
    whole = audio.rhythm(part, sample_rate)
    if pulse is None or whole is None:
        return None
    rhythm = audio.Rhythm(
        bpm=pulse.bpm,
        beats=[round(t + start, 3) for t in pulse.beats],
        energy=whole.energy,
        rms_db=whole.rms_db,
    )
    music, voice = separate(samples, sample_rate)
    music_db = _window_db(music, sample_rate)
    voice_db = _window_db(voice, sample_rate)
    speaking = voice_db > music_db + 6
    level = None
    if speaking.any():
        level = float(np.median(music_db[present]) - np.median(voice_db[speaking]))
        level = round(min(12.0, max(-60.0, level)), 1)
    return MusicMeasure(
        rhythm=rhythm,
        key=estimate_key(music[start * sample_rate : end * sample_rate], sample_rate),
        level_db=level,
        presence=round(float(present.mean()), 3),
        start_sec=float(start),
        end_sec=float(end),
    )


def _wav(samples: npt.NDArray[np.float32], sample_rate: int) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sample_rate)
        w.writeframes((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())
    return buf.getvalue()


def _clip(samples: npt.NDArray[np.float32], sample_rate: int, start: float) -> bytes:
    """12 s around the music, resampled to 16 kHz mono WAV (what fingerprinting needs)."""
    a = int(start * sample_rate)
    part = samples[a : a + 12 * sample_rate]
    return _wav(librosa.resample(part, orig_sr=sample_rate, target_sr=16000), 16000)


def _multipart(fields: dict[str, str], file: bytes) -> tuple[bytes, str]:
    boundary = "replicut-" + os.urandom(8).hex()
    out = io.BytesIO()
    for k, v in fields.items():
        out.write(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n'.encode())
        out.write(v.encode() + b"\r\n")
    out.write(
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="clip.wav"\r\n'
        "Content-Type: audio/wav\r\n\r\n".encode()
    )
    out.write(file + f"\r\n--{boundary}--\r\n".encode())
    return out.getvalue(), f"multipart/form-data; boundary={boundary}"


def _timecode(value: object) -> float | None:
    """AudD's "mm:ss" (or "hh:mm:ss") into seconds."""
    if not isinstance(value, str):
        return None
    try:
        parts = [int(p) for p in value.split(":")]
    except ValueError:
        return None
    sec = 0
    for p in parts:
        sec = sec * 60 + p
    return float(sec)


def identify(
    samples: npt.NDArray[np.float32],
    sample_rate: int,
    start_sec: float,
    token: str | None = None,
    post: object = None,
) -> dict[str, object] | None:
    """Names the song with AudD's fingerprint service (AUDD_API_TOKEN); None without a token or
    a match. Tries the separated music first, then the full mix. `post` replaces the HTTP call in
    tests: (body, content_type) -> parsed JSON."""
    token = token or os.environ.get("AUDD_API_TOKEN")
    if not token:
        return None

    def send(body: bytes, ctype: str) -> object:
        req = urllib.request.Request(
            "https://api.audd.io/", data=body, headers={"content-type": ctype}, method="POST"
        )
        with urllib.request.urlopen(req, timeout=30) as res:  # noqa: S310 (fixed https URL)
            return json.loads(res.read())

    do = post if callable(post) else send
    music, _ = separate(samples, sample_rate)
    for source in (music, samples):
        body, ctype = _multipart(
            {"api_token": token, "return": "song_link"}, _clip(source, sample_rate, start_sec)
        )
        try:
            reply = do(body, ctype)
        except Exception:  # noqa: BLE001 (a failed lookup only means no name)
            return None
        result = reply.get("result") if isinstance(reply, dict) else None
        if isinstance(result, dict) and result.get("title") and result.get("artist"):
            match: dict[str, object] = {
                "title": str(result["title"])[:200],
                "artist": str(result["artist"])[:200],
            }
            offset = _timecode(result.get("timecode"))
            if offset is not None:
                match["offsetSec"] = offset
            link = result.get("song_link")
            if isinstance(link, str) and urllib.parse.urlparse(link).scheme == "https":
                match["link"] = link
            return match
    return None
