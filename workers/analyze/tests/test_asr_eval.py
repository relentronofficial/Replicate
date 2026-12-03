import json
from io import BytesIO
from pathlib import Path
from typing import Any

import pytest

from replicut_analyze.analysis import asr
from replicut_analyze.analysis.asr import Word
from replicut_analyze.eval import asr_eval

FIXTURES = Path(__file__).parent / "fixtures"


def test_wer_and_cer() -> None:
    ref = "please upload your reference video".split()
    assert asr_eval.wer(ref, ref) == 0
    assert asr_eval.wer(ref, "please upload the reference".split()) == pytest.approx(2 / 5)
    assert asr_eval.cer("vanakkam", "vanakam") == pytest.approx(1 / 8)


def test_normalise_keeps_tamil_and_drops_punctuation() -> None:
    assert asr_eval.normalise("Vanakkam, நண்பர்களே!") == "vanakkam நண்பர்களே"


def test_timing_accuracy_counts_only_recognised_words_within_120_ms() -> None:
    labels = [Word("a", 0.0, 0.5), Word("b", 1.0, 1.5), Word("c", 2.0, 2.5)]
    words = [Word("a", 0.05, 0.55), Word("b", 1.3, 1.6), Word("x", 2.0, 2.5)]
    assert asr_eval.timing_accuracy(labels, words) == pytest.approx(1 / 3)


def test_parse_openrouter_words_accepts_fenced_json_and_skips_bad_items() -> None:
    content = '```json\n{"words":[{"w":"vanakkam","s":0.1,"e":0.6},{"w":"x"}]}\n```'
    assert asr.parse_openrouter_words(content) == [Word("vanakkam", 0.1, 0.6)]


def test_parse_openrouter_words_accepts_a_bare_list() -> None:
    assert asr.parse_openrouter_words('[{"w":"start","s":1,"e":1.4}]') == [Word("start", 1, 1.4)]


def test_openrouter_retries_without_response_format_after_a_400() -> None:
    import urllib.error

    bodies: list[dict[str, Any]] = []

    class Reply(BytesIO):
        def __enter__(self) -> "Reply":
            return self

        def __exit__(self, *a: object) -> None:
            pass

    def opener(request: Any) -> Reply:
        body = json.loads(request.data)
        bodies.append(body)
        if "response_format" in body:
            raise urllib.error.HTTPError(request.full_url, 400, "Bad Request", {}, None)  # type: ignore[arg-type]
        content = '{"words":[{"w":"please","s":0.5,"e":1.0}]}'
        return Reply(json.dumps({"choices": [{"message": {"content": content}}]}).encode())

    run = asr_eval.openrouter_transcriber("openai/audio", "Latin", "k", opener)
    words, _ = run(FIXTURES / "labelled_speech.wav")
    assert [("response_format" in b) for b in bodies] == [True, False]
    assert bodies[0]["max_tokens"] == 8192
    assert words == [Word("please", 0.5, 1.0)]


def test_openrouter_request_sends_audio_and_reads_cost() -> None:
    sent: dict[str, Any] = {}

    class Reply(BytesIO):
        def __enter__(self) -> "Reply":
            return self

        def __exit__(self, *a: object) -> None:
            pass

    def opener(request: Any) -> Reply:
        sent["url"] = request.full_url
        sent["headers"] = dict(request.header_items())
        sent["body"] = json.loads(request.data)
        reply = {
            "choices": [{"message": {"content": '{"words":[{"w":"please","s":0.5,"e":1.0}]}'}}],
            "usage": {"cost": 0.0012},
        }
        return Reply(json.dumps(reply).encode())

    run = asr_eval.openrouter_transcriber("vendor/audio-model", "Tamil script", "test-key", opener)
    words, cost = run(FIXTURES / "labelled_speech.wav")

    assert sent["url"] == "https://openrouter.ai/api/v1/chat/completions"
    assert sent["headers"]["Authorization"] == "Bearer test-key"
    body = sent["body"]
    assert body["model"] == "vendor/audio-model"
    assert body["provider"] == {"data_collection": "deny"}
    parts = body["messages"][0]["content"]
    assert parts[1]["type"] == "input_audio" and parts[1]["input_audio"]["format"] == "wav"
    assert "Tamil script" in parts[0]["text"]
    assert words == [Word("please", 0.5, 1.0)] and cost == 0.0012


def test_evaluate_scores_a_perfect_transcriber_and_isolates_errors() -> None:
    dataset = asr_eval.load_dataset(FIXTURES)
    assert len(dataset) == 1
    perfect = asr_eval.evaluate("perfect", lambda wav: (dataset[0][1], 0.0), dataset)
    score = perfect.clips[0]
    assert (score.wer, score.cer, score.timing_raw, score.timing_aligned) == (0, 0, 1, 1)

    def boom(wav: Path) -> tuple[list[Word], float | None]:
        raise RuntimeError("HTTP 503")

    broken = asr_eval.evaluate("broken", boom, dataset)
    assert broken.clips[0].error == "RuntimeError: HTTP 503"
    assert broken.mean("wer") is None
    table = asr_eval.summary_markdown([perfect, broken], 1)
    assert "| perfect | 0.0 | 0.0 | 1.0 | 1.0 |" in table


def test_openrouter_asr_falls_back_to_the_next_provider_when_one_fails() -> None:
    import urllib.error

    class Reply(BytesIO):
        def __enter__(self) -> "Reply":
            return self

        def __exit__(self, *a: object) -> None:
            pass

    models: list[str] = []

    def opener(request: Any) -> Reply:
        body = json.loads(request.data)
        models.append(body["model"])
        if body["model"] == "down/model":
            raise urllib.error.HTTPError(request.full_url, 503, "Unavailable", {}, None)  # type: ignore[arg-type]
        content = '{"words":[{"w":"leads","s":1.2,"e":1.6},{"w":"vanga","s":0.4,"e":0.9}]}'
        return Reply(json.dumps({"choices": [{"message": {"content": content}}]}).encode())

    provider = asr.FallbackAsr(
        [asr.OpenRouterAsr("down/model", "k", opener), asr.OpenRouterAsr("up/model", "k", opener)]
    )
    words = provider.transcribe(FIXTURES / "labelled_speech.wav")
    assert models == ["down/model", "up/model"]
    assert [w.w for w in words] == ["vanga", "leads"]  # sorted by time


def test_fallback_asr_reports_every_failure() -> None:
    class Down:
        name = "down"

        def transcribe(self, wav: Path) -> list[Word]:
            raise asr.AsrUnavailable("down failed")

    with pytest.raises(asr.AsrUnavailable, match="down failed; down failed"):
        asr.FallbackAsr([Down(), Down()]).transcribe(FIXTURES / "labelled_speech.wav")


def test_provider_from_env_uses_openrouter_then_whisper(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ASR_PROVIDER", "openrouter")
    monkeypatch.setenv("OPENROUTER_API_KEY", "k")
    monkeypatch.setenv("ASR_OPENROUTER_MODELS", "a/one, b/two")
    provider = asr.provider_from_env()
    assert provider.name == "openrouter+openrouter+faster-whisper"
    monkeypatch.delenv("OPENROUTER_API_KEY")
    assert asr.provider_from_env().name == "faster-whisper"
