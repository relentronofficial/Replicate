"""Compares speech-recognition providers on labelled audio: faster-whisper vs OpenRouter
audio-capable models. Scores word error rate (WER), character error rate (CER) and word-timing
accuracy (start and end within 120 ms), raw and after the product's audio alignment.

Dataset: a directory of `<name>.wav` (16 kHz mono, 16-bit) + `<name>.json` ([{"w","s","e"}]).

    uv run python -m replicut_analyze.eval.asr_eval --data tests/fixtures \\
        --whisper large-v3 --openrouter google/gemini-2.5-flash --out asr-report.json

OPENROUTER_API_KEY must be set for OpenRouter models. Model IDs change: confirm them on
openrouter.ai/models (the model must accept audio input).
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import time
import unicodedata
import urllib.error
import urllib.request
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from replicut_analyze.analysis.asr import FasterWhisperAsr, Word, align_words, read_wav

RATE = 16000
TIMING_TOLERANCE_SEC = 0.12
OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"

OPENROUTER_PROMPT = (
    "Transcribe this speech exactly as spoken. It may be Tamil, English or a mix (Tanglish). "
    "Write Tamil words in {script}. Give every word with its start and end time in seconds. "
    'Reply with JSON only: {{"words":[{{"w":"word","s":0.0,"e":0.4}}]}}'
)


def normalise(text: str) -> str:
    """Lowercase, Unicode NFC, punctuation removed (Tamil combining marks kept)."""
    text = unicodedata.normalize("NFC", text.lower())
    return re.sub(r"[^\w\s஀-௿]", "", text).strip()


def _edit_ops(ref: Sequence[str], hyp: Sequence[str]) -> tuple[int, list[tuple[int, int]]]:
    """Levenshtein distance and the (ref index, hyp index) pairs aligned as equal."""
    n, m = len(ref), len(hyp)
    dist = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        dist[i][0] = i
    for j in range(m + 1):
        dist[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            cost = 0 if ref[i - 1] == hyp[j - 1] else 1
            dist[i][j] = min(dist[i - 1][j] + 1, dist[i][j - 1] + 1, dist[i - 1][j - 1] + cost)
    pairs: list[tuple[int, int]] = []
    i, j = n, m
    while i > 0 and j > 0:
        if ref[i - 1] == hyp[j - 1] and dist[i][j] == dist[i - 1][j - 1]:
            pairs.append((i - 1, j - 1))
            i, j = i - 1, j - 1
        elif dist[i][j] == dist[i - 1][j - 1] + 1:
            i, j = i - 1, j - 1
        elif dist[i][j] == dist[i - 1][j] + 1:
            i -= 1
        else:
            j -= 1
    return dist[n][m], pairs[::-1]


def wer(ref: list[str], hyp: list[str]) -> float:
    if not ref:
        return 0.0 if not hyp else 1.0
    return _edit_ops(ref, hyp)[0] / len(ref)


def cer(ref: str, hyp: str) -> float:
    if not ref:
        return 0.0 if not hyp else 1.0
    return _edit_ops(list(ref.replace(" ", "")), list(hyp.replace(" ", "")))[0] / len(
        ref.replace(" ", "")
    )


def timing_accuracy(labels: list[Word], words: list[Word]) -> float:
    """Share of labelled words that were recognised and start and end within 120 ms."""
    if not labels:
        return 1.0
    ref = [normalise(w.w) for w in labels]
    hyp = [normalise(w.w) for w in words]
    _, pairs = _edit_ops(ref, hyp)
    hits = sum(
        1
        for i, j in pairs
        if abs(words[j].s - labels[i].s) <= TIMING_TOLERANCE_SEC
        and abs(words[j].e - labels[i].e) <= TIMING_TOLERANCE_SEC
    )
    return hits / len(labels)


@dataclass
class ClipScore:
    clip: str
    wer: float
    cer: float
    timing_raw: float
    timing_aligned: float
    latency_sec: float
    cost_usd: float | None
    error: str | None = None


@dataclass
class ProviderReport:
    provider: str
    clips: list[ClipScore] = field(default_factory=list)

    def mean(self, attr: str) -> float | None:
        values = [getattr(c, attr) for c in self.clips if c.error is None]
        return round(sum(values) / len(values), 4) if values else None


Transcriber = Callable[[Path], tuple[list[Word], float | None]]


def whisper_transcriber(model: str, language: str | None) -> Transcriber:
    asr = FasterWhisperAsr(model, language)
    return lambda wav: (asr.transcribe(wav), None)


def parse_openrouter_words(content: str) -> list[Word]:
    fenced = re.search(r"```(?:json)?\s*(.*?)```", content, re.S)
    data: Any = json.loads(fenced.group(1) if fenced else content)
    items = (
        data if isinstance(data, list) else data.get("words", [])
    )  # some models omit the wrapper
    out: list[Word] = []
    for item in items:
        try:
            s, e = float(item["s"]), float(item["e"])
            out.append(Word(str(item["w"]), round(s, 3), round(max(e, s), 3)))
        except (KeyError, TypeError, ValueError):
            continue
    return out


def openrouter_transcriber(
    model: str,
    script: str,
    api_key: str,
    opener: Callable[[urllib.request.Request], Any] = lambda r: urllib.request.urlopen(
        r, timeout=180
    ),  # noqa: S310
) -> Transcriber:
    def run(wav: Path) -> tuple[list[Word], float | None]:
        body = {
            "model": model,
            "temperature": 0,
            "max_tokens": 2048,  # a looping model must not run up the bill
            "usage": {"include": True},
            "provider": {"data_collection": "deny"},
            "response_format": {"type": "json_object"},
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": OPENROUTER_PROMPT.format(script=script)},
                        {
                            "type": "input_audio",
                            "input_audio": {
                                "data": base64.b64encode(wav.read_bytes()).decode(),
                                "format": "wav",
                            },
                        },
                    ],
                }
            ],
        }

        def send(payload: dict[str, Any]) -> Any:
            request = urllib.request.Request(
                OPENROUTER_URL,
                data=json.dumps(payload).encode(),
                headers={
                    "authorization": f"Bearer {api_key}",
                    "content-type": "application/json",
                    "http-referer": "https://replicut.ai",
                    "x-title": "Replicut ASR eval",
                },
                method="POST",
            )
            with opener(request) as response:
                return json.loads(response.read())

        try:
            reply = send(body)
        except urllib.error.HTTPError as err:
            if err.code != 400:
                raise
            # Some audio models reject response_format; ask for JSON in the prompt only.
            reply = send({k: v for k, v in body.items() if k != "response_format"})
        content = reply["choices"][0]["message"]["content"] or ""
        cost = reply.get("usage", {}).get("cost")
        return parse_openrouter_words(content), float(cost) if cost is not None else None

    return run


def load_dataset(directory: Path) -> list[tuple[Path, list[Word]]]:
    items = []
    for wav in sorted(directory.glob("*.wav")):
        labels_path = wav.with_suffix(".json")
        if labels_path.exists():
            labels = [
                Word(str(x["w"]), float(x["s"]), float(x["e"]))
                for x in json.loads(labels_path.read_text())
            ]
            items.append((wav, labels))
    return items


def evaluate(
    name: str, transcribe: Transcriber, dataset: list[tuple[Path, list[Word]]]
) -> ProviderReport:
    report = ProviderReport(provider=name)
    for wav, labels in dataset:
        start = time.monotonic()
        try:
            words, cost = transcribe(wav)
        except Exception as err:  # noqa: BLE001 - one failing clip must not stop the comparison
            report.clips.append(
                ClipScore(
                    wav.stem, 1.0, 1.0, 0.0, 0.0, 0.0, None, f"{type(err).__name__}: {err}"[:300]
                )
            )
            continue
        latency = time.monotonic() - start
        aligned = align_words(words, read_wav(wav), RATE)
        ref_text = " ".join(normalise(w.w) for w in labels)
        hyp_text = " ".join(normalise(w.w) for w in words)
        report.clips.append(
            ClipScore(
                clip=wav.stem,
                wer=round(wer(ref_text.split(), hyp_text.split()), 4),
                cer=round(cer(ref_text, hyp_text), 4),
                timing_raw=round(timing_accuracy(labels, words), 4),
                timing_aligned=round(timing_accuracy(labels, aligned), 4),
                latency_sec=round(latency, 2),
                cost_usd=cost,
            )
        )
    return report


def summary_markdown(reports: list[ProviderReport], clips: int) -> str:
    lines = [
        f"ASR comparison on {clips} labelled clip(s). "
        "Lower WER/CER is better; timing = words within 120 ms.",
        "",
        "| Provider | WER | CER | Timing (raw) | Timing (aligned) | Latency s | Cost USD "
        "| Errors |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for r in reports:
        costs = [c.cost_usd for c in r.clips if c.cost_usd is not None]
        errors = sum(1 for c in r.clips if c.error)
        cost = round(sum(costs), 5) if costs else "-"
        lines.append(
            f"| {r.provider} | {r.mean('wer')} | {r.mean('cer')} | {r.mean('timing_raw')} | "
            f"{r.mean('timing_aligned')} | {r.mean('latency_sec')} | {cost} | {errors} |"
        )
    failures = [(r.provider, c.clip, c.error) for r in reports for c in r.clips if c.error]
    if failures:
        lines += ["", "Errors:", ""] + [f"- {p} / {clip}: {err}" for p, clip, err in failures]
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--data", type=Path, default=Path("tests/fixtures"))
    parser.add_argument(
        "--whisper", nargs="*", default=["base.en"], help="faster-whisper model sizes"
    )
    parser.add_argument(
        "--language", default=None, help="whisper language, e.g. ta or en (default: detect)"
    )
    parser.add_argument(
        "--openrouter", nargs="*", default=[], help="OpenRouter model IDs with audio input"
    )
    parser.add_argument(
        "--script", default="Latin letters (Tanglish)", help="script for Tamil words"
    )
    parser.add_argument("--out", type=Path, default=Path("asr-report.json"))
    args = parser.parse_args(argv)

    dataset = load_dataset(args.data)
    if not dataset:
        parser.error(f"no labelled clips (<name>.wav + <name>.json) in {args.data}")
    reports = [
        evaluate(f"whisper:{m}", whisper_transcriber(m, args.language), dataset)
        for m in args.whisper
    ]
    if args.openrouter:
        key = os.environ.get("OPENROUTER_API_KEY")
        if not key:
            parser.error("OPENROUTER_API_KEY is not set")
        reports += [
            evaluate(f"openrouter:{m}", openrouter_transcriber(m, args.script, key), dataset)
            for m in args.openrouter
        ]

    args.out.write_text(
        json.dumps({"clips": len(dataset), "providers": [asdict(r) for r in reports]}, indent=2)
        + "\n"
    )
    markdown = summary_markdown(reports, len(dataset))
    print(markdown)
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a") as f:
            f.write(markdown)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
