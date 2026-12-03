# Replicut — Rough Cut Addendum

Companion to [Replicut-Technical-PRD.md](Replicut-Technical-PRD.md). Holds the Rough Cut changes that were still pending suggestions in the shared doc on Nov 28, 2026. Each part below names the PRD section it belongs to; once accepted in the shared doc, a fresh export folds them into the main PRD.

## Section 1 — Product overview

**Lead, added sentence:** A second mode, Rough Cut, cleans and shortens long recordings (up to 30 minutes) from Tanglish voice or text instructions, with no reference video needed.

**Locked product decisions, new row:**

| Decision | Final |
| --- | --- |
| Second mode | Rough Cut: noise, silence, filler and retake removal; long-to-short compression to a target duration; Tanglish voice instructions; selective color and skin enhancement (sources up to 30 min) |

**Non-goals, changed sentence:** No YouTube landscape output from the Reel flow (Rough Cut keeps the source aspect ratio), no 4K, no advanced VFX.

**Success metrics, new row:**

| Metric | Definition | MVP target |
| --- | --- | --- |
| Rough Cut acceptance rate | Rough Cuts downloaded or sent to a Reel ÷ Rough Cuts completed | ≥ 60% |

## Section 2 — Journey D: Rough Cut (long video to short)

1. A coach uploads a 25-minute talking-head recording and picks the 60 s target chip.
2. Taps the mic and says: "Intro skip pannunga, price part kandippa venum, um aah ellam cut pannunga, mudi konjam dark-aa, face bright-aa."
3. Sees the "Naan purinjukittadhu" card listing 5 parsed instructions, fixes one, confirms.
4. Gets a 58 s cut in about 15 minutes; the review screen shows every removed filler, pause, retake and off-topic part with a reason.
5. Restores one line, re-cuts (stages 6–8 only), then taps **Send to Create My Reel** to style it after a reference.

## Section 3.4 — Rough Cut (second mode)

Rough Cut turns a long or messy recording into a clean, tight edit with no reference video. It removes noise, silences, fillers and failed retakes, compresses to a target duration, takes instructions by voice note in Tanglish or slang, and applies targeted color and skin enhancements. The result can be downloaded, or sent on as the source of a Reel (Rough Cut → Create My Reel).

| ID | Area | Requirement | Priority | Acceptance criteria |
| --- | --- | --- | --- | --- |
| RC-1 | Input | Upload up to 30 min, 4 GB, any aspect; above 1080p is downscaled | P0 | 30-min 1080p upload resumes after a network drop; proxy ready ≤ 4 min after upload |
| RC-2 | Clean-up | Background noise reduction (fan, AC, traffic, crowd, room echo) | P0 | DNSMOS overall ≥ 3.5 on noisy golden clips; preferred over original in 8 of 10 blind tests |
| RC-3 | Clean-up | Silence removal with a max pause setting (default 0.4 s) | P0 | No pause longer than the setting remains; no word clipped (80 ms padding) |
| RC-4 | Clean-up | Filler removal: English (um, uh, like, you know) and Tanglish (aah, ehh, apdiye, vandhu, enna-na, repeated "basically"), plus a per-workspace custom list | P0 | Precision ≥ 90%, recall ≥ 80% on the labelled set; each filler word can be switched off |
| RC-5 | Retakes | Detect repeated attempts at the same line, keep the best take, cut the failed ones | P0 | Retake-group F1 ≥ 0.85; chosen take matches the human pick ≥ 80% |
| RC-6 | Compression | Target duration (30 s, 60 s, 2 min, custom) from sources up to 30 min, chosen by content importance | P0 | Output within ±10% of target (±3 s under 60 s); no cut mid-word; human coherence rating ≥ 4 of 5 |
| RC-7 | Compression | Keep or drop topics from instructions ("price part kandippa venum", "intro skip pannunga") | P0 | Named topics present or absent in 9 of 10 test cases |
| RC-8 | Instructions | Voice note (≤ 2 min) or text, in Tanglish, slang, English or Tamil | P0 | Parsed plan shown back for confirmation before processing; ≥ 85% of test notes need no correction |
| RC-9 | Enhance | Selective adjustments on hair, face skin, body skin, clothes and background: darken, brighten, contrast, saturation, warmth | P1 (v1.1) | Mask IoU ≥ 0.85 on labelled frames; no visible flicker |
| RC-10 | Enhance | Skin tone evenness and skin smoothing (strength 0–1, capped) | P1 (v1.1) | Texture kept (no "plastic" look) in 8 of 10 blind tests at default strength; never lightens skin unless explicitly asked |
| RC-11 | Review | Cut review: transcript with removed parts struck through, reason chips (filler, silence, retake, off-topic), one-click restore | P0 | A restore re-renders only the affected joins |
| RC-12 | Output | MP4 in source aspect or 9:16 with face-aware reframe; "Send to Create My Reel" | P0 | Sent rough cut opens as the source of a new Reel project with its ContentDNA reused |
| RC-13 | Output | Export cut list as FCPXML, Premiere XML or EDL for agencies finishing in an NLE | P1 | Imports into Premiere Pro and DaVinci Resolve with correct timings |
| RC-14 | Privacy | Voice notes deleted after 30 days; transcripts kept per workspace retention | P0 | Lifecycle rule verified in staging |

**Rough Cut screens:** (1) Start: source drop zone, target duration chips (30 s / 60 s / 2 min / custom / keep full length), clean-up toggles (noise, silences, fillers, retakes), a mic button for a voice note and a text box. (2) Confirmation card, "Naan purinjukittadhu…", listing every parsed instruction with edit and remove controls. (3) Processing with Rough Cut steps. (4) Cut review: player beside the transcript, removed parts struck through with reason chips, restore buttons, a new-instruction box. (5) Output: download, send to Reel, export XML.

## Section 4.6 — Rough Cut pricing

Rough Cut costs scale with source length (ASR and analysis), so it is credited by input minutes, from the same monthly credit pool.

- Rough Cut = ceil(source minutes ÷ 5) credits, minimum 1. A 3-minute clean-up is 1 credit; a 30-minute video cut to 60 s is 6 credits.
- Selective enhancement adds ceil(output minutes) credits, because it segments every output frame.
- Re-cuts from the review screen (restore, new instruction) cost 1 credit; stages 1–5 are cached.
- Max Rough Cut source per plan: Free 5 min (watermark), Creator 15 min, Pro 30 min, Agency 30 min (60 min in Phase 2).
- Voice-note parsing is free, capped at 20 notes per seat per day.

## Section 5.3 — Rough Cut additions to the architecture

Rough Cut adds one compute service and one orchestrator. Long stages run as Cloud Run Jobs, because Cloud Tasks caps an HTTP dispatch deadline at 30 minutes and a 30-minute source can exceed that.

- **roughcut-worker (Cloud Run Jobs):** Python image with FFmpeg, DeepFilterNet, Silero VAD, sentence-transformers (multilingual-e5-small), MediaPipe and OpenCV. Tasks of 8 vCPU / 32 GiB, task timeout 2 h, 1 retry, launched per stage with execution overrides (generation id, stage).
- **Orchestration with Google Cloud Workflows:** one workflow per Rough Cut generation runs stages 1–8, with instruction parse (stage 2) as a parallel branch that waits for the user's confirmation callback. Stages 2, 5 and 6 call the planner-worker for OpenRouter work. Workflows bills per step, so it stays pay-as-you-go.
- **Storage:** stage outputs at `gs://replicut-uploads/roughcut/<generation>/stage-N/`; proxies and intermediates deleted after 7 days; originals kept per plan retention. Upload limit 4 GB via resumable upload.
- **ASR:** Speech-to-Text V2 batch recognition for audio over 1 minute, results written to Cloud Storage.
- **Concurrency:** Rough Cut runs per workspace: Free 1, Creator 1, Pro 2, Agency 4.
- **GPU option:** Cloud Run with an NVIDIA L4 for segmentation and denoise once volume justifies it; CPU first.
- **Progress:** each stage writes `jobs` and `job_events` rows, so the existing SSE stream works unchanged.

## Section 7.2 — New OpenRouter role

| Role | Used for | Requirements | Candidate class (confirm current IDs on openrouter.ai/models) |
| --- | --- | --- | --- |
| `audio` | Rough Cut voice-note instructions in Tanglish or slang | Audio input, JSON output, good Tamil/Tanglish understanding | Gemini Flash class with audio input; fallback Chirp ASR → fast role |

## Section 7A — Rough Cut pipeline

Rough Cut runs as its own eight-stage pipeline on a new roughcut-worker. It shares upload, ASR, the OpenRouter router, billing and render conventions with the Reel flow, but needs no reference video. Its central artefact is the **CutList**: an ordered list of kept source ranges, plus every removed range with its reason, so users can see and undo every cut.

![Rough Cut pipeline](diagrams/rough-cut-pipeline.png)

### 7A.1 Stages

| # | Stage | What happens | Tools | Output |
| --- | --- | --- | --- | --- |
| 1 | Ingest | ffprobe, 720p proxy, 16 kHz mono audio, keyframe index | FFmpeg | proxy.mp4, audio.wav |
| 2 | Instruction parse (runs beside 3–5) | Voice note → one OpenRouter call to an audio-input model returns the transcript and a RoughCutIntent JSON; text goes to the `fast` role. The user confirms or edits before stage 6 | OpenRouter `audio` role; fallback Chirp ASR → `fast` | RoughCutIntent |
| 3 | Audio clean and transcribe | Noise reduction on the full track; voice activity detection; ASR with word timestamps and confidence on the cleaned audio | DeepFilterNet 3 (RNNoise fallback), Silero VAD, Speech-to-Text Chirp batch recognition | clean.wav, Transcript, speech map |
| 4 | Disfluency detection | Lexical fillers from the transcript and workspace list; non-lexical fillers = short voiced segments with no aligned word; pauses over the max | Rules + small audio classifier | Removal candidates |
| 5 | Retake detection | Split into sentences → multilingual embeddings → group near-duplicate attempts (similarity ≥ 0.8 within 90 s) → score each take → LLM confirms the group and picks the best when scores are within 0.1 | multilingual-e5-small (local CPU), OpenRouter `reasoning` | Retake groups, chosen takes |
| 6 | Understand and compress (only with a target duration) | Split into idea units (1–3 sentences); 1 frame per unit to `vision` for visual cues; LLM scores each unit's importance (0–1), story role (hook, point, example, proof, CTA) and dependencies; code selects units to hit the target (hook first, CTA last, must-keep topics, dependencies kept, whole sentences only); LLM coherence review can swap units | OpenRouter `reasoning` + `vision`; integer-programming / knapsack selection in code | Selected units |
| 7 | Build and validate CutList | Merge removals and selection; snap cuts to word boundaries with 80 ms padding; minimum segment 0.6 s; smoothing plan: 40 ms audio crossfades, J/L cuts at sentence joins, alternating 1.0 / 1.08 punch-in to hide jump cuts; duration check against target | Code, Zod validator | CutList |
| 8 | Enhance and render | Cut from the original file (not the proxy); segment only the kept frames into hair, face skin, body skin, clothes and background; smooth masks over time; apply per-region curves; skin smoothing = edge-preserving filter on the skin mask with texture added back; loudness to −14 LUFS; encode | FFmpeg, MediaPipe multi-class selfie segmentation, OpenCV | MP4, thumbnail, optional XML |

After stage 8 the user lands on the cut review. A restore or a new instruction ("konjam fast-aa", "andha joke vechidunga") re-runs only stages 6–8 from cached stage 1–5 outputs.

### 7A.2 Best-take score (stage 5)

```latex
\text{take} = 0.30\,\text{complete} + 0.20\,\text{asrConf} + 0.15\,(1-\text{disfluency}) + 0.10\,\text{recency} + 0.10\,\text{audioSNR} + 0.10\,\text{faceOnCamera} + 0.05\,\text{pace}
```

Each term is normalised to 0–1. "complete" comes from the LLM (did the take finish the thought?); recency favours the later take, since speakers usually retry until it is right.

### 7A.3 RoughCutIntent schema (abridged)

```json
{
  "version": 1,
  "targetDurationSec": 60,
  "aspect": "9:16",
  "cleanup": { "noise": true, "silences": { "maxPauseSec": 0.4 }, "fillers": true, "retakes": true },
  "keepTopics": ["pricing", "customer story"],
  "dropTopics": ["intro greeting"],
  "mustKeepQuotes": ["first indha mistake pannadhinga"],
  "order": "chronological",
  "tone": "energetic",
  "enhancements": [
    { "region": "hair", "op": "darken", "amount": 0.3 },
    { "region": "clothes", "op": "contrast", "amount": 0.25 },
    { "region": "face_skin", "op": "brighten", "amount": 0.2 },
    { "region": "face_skin", "op": "smooth", "amount": 0.35 }
  ],
  "unparsed": [],
  "confirmation": { "ta-Latn": "Naan purinjukittadhu: 1 minute video, intro skip, price part kandippa, mudi konjam dark, shirt contrast up, face bright." }
}
```

### 7A.4 Tanglish instruction examples

| Voice note says | Parsed as |
| --- | --- |
| "1 minute-ku kurachidunga" | targetDurationSec 60 |
| "intro bore-aa irukku, thookidunga" | dropTopics: intro |
| "um, aah ellam cut pannunga" | cleanup.fillers true |
| "rendu thadava sonna line-la nalla irukkuradhu mattum vechidunga" | cleanup.retakes true |
| "mudi konjam dark-aa pannunga" | hair darken 0.2 |
| "shirt pop aaganum" | clothes contrast +0.25, saturation +0.1 |
| "face konjam bright-aa, glow venum" | face_skin brighten 0.2, warmth +0.05 |
| "skin smooth pannunga, aana plastic maari venaam" | face_skin smooth 0.3 |

Vague amounts map to presets: konjam = 0.2, nalla = 0.4, romba = 0.6, each capped by a safety maximum (smoothing ≤ 0.6). Anything the model cannot map goes to `unparsed` and is shown to the user, never silently ignored.

### 7A.5 Rules

- **Skin tone:** "enhance skin tone" means evenness and warmth, never lightening. Skin is lightened only when the user explicitly asks, and even then is capped at +0.15.
- **Enhance only kept frames:** segmentation runs on the output (for example 1,800 frames for 60 s), not the 30-minute source, which keeps enhancement cost per output minute.
- **OpenRouter roles:** a new `audio` role (audio-input models, JSON output) is added for voice notes; `reasoning` handles retake confirmation, importance scoring and coherence review; `vision` adds visual cues per idea unit. Confirm current audio-capable model IDs on openrouter.ai when building.
- **Transcript to LLM:** a 30-minute transcript is about 5,000 words, so it fits in one call. Units are sent with ids and timestamps, and the model returns ids only, never new timestamps.

## Section 8.3 — Rough Cut tables

| Table / change | Key columns |
| --- | --- |
| `projects.kind` | New column: `reel` or `roughcut` |
| `assets.kind` | New values: `voice_note`, `proxy`, `clean_audio`, `xml_export` |
| `instructions` | id, workspace_id, project_id, source (voice/text), voice_asset_id, transcript, intent jsonb (RoughCutIntent), model_id, confirmed_at |
| `transcripts` | id, workspace_id, asset_id, language, words jsonb (word, start, end, confidence), engine, clean_audio_asset_id |
| `cut_lists` | id, generation_id, schema_version, kept jsonb (in, out, unit_id), removed jsonb (in, out, reason: filler/silence/retake/off_topic/user), target_sec, actual_sec |
| `retake_groups` | id, generation_id, takes jsonb (in, out, score, breakdown), chosen_index, decided_by (model/user) |
| `filler_words` | workspace_id, word, enabled |
| `enhancement_presets` | id, workspace_id, client_id, name, ops jsonb (a client's usual look) |

## Section 9.4 — Rough Cut endpoints

| Method + path | Purpose |
| --- | --- |
| `POST /workspaces/:wid/roughcuts` | Body: source_asset_id, target_sec?, aspect?, cleanup flags, instruction_id?. Creates a `roughcut` project and its first generation |
| `POST /workspaces/:wid/instructions` | Body: voice_asset_id or text. Returns RoughCutIntent and confirmation text (synchronous, ≤ 15 s) |
| `PATCH /workspaces/:wid/instructions/:iid` | User edits or confirms the parsed intent; confirmation resumes the workflow |
| `GET /workspaces/:wid/generations/:gid/cutlist` | CutList with transcript and reasons, for the review screen |
| `POST /workspaces/:wid/generations/:gid/restore` | Body: removed range ids. New version, stages 7–8 only |
| `POST /workspaces/:wid/generations/:gid/recut` | Body: new instruction_id. New version, stages 6–8 |
| `POST /workspaces/:wid/generations/:gid/send-to-reel` | Creates a Reel project with this output as the source |
| `GET /workspaces/:wid/generations/:gid/export?format=fcpxml` | Cut list export: `fcpxml`, `premiere`, `edl` (P1) |
| `GET/PUT /workspaces/:wid/filler-words` | Custom filler list |
| `GET/POST /workspaces/:wid/enhancement-presets` | Saved enhancement looks (P1) |

New SSE steps: `cleaning_audio`, `transcribing`, `finding_fillers`, `finding_retakes`, `understanding_content`, `compressing`, `enhancing`, `rendering`, plus `awaiting_confirmation` while the instruction card is open.

## Section 12.1 — Rough Cut test sets

| Set | Contents | Metric | Target |
| --- | --- | --- | --- |
| Noisy speech | 40 clips: fan, AC, traffic, crowd, echoey rooms | DNSMOS overall; blind A/B | ≥ 3.5; preferred 8 of 10 |
| Fillers | 60 labelled Tanglish and English clips | Precision / recall | ≥ 90% / ≥ 80% |
| Retakes | 40 recordings with planted retakes (2–4 attempts) | Group F1; best-take agreement with humans | ≥ 0.85; ≥ 80% |
| Compression | 20 long videos (10–30 min) × 3 targets with human must-keep labels | Duration error; must-keep recall; coherence | ±10%; ≥ 85%; ≥ 4 of 5 |
| Voice instructions | 150 slang-heavy voice notes from 30 speakers across Tamil Nadu | Intent fields right with no user edit | ≥ 85% |
| Selective enhance | 300 labelled frames across skin tones and lighting | Mask IoU; temporal flicker; equal quality across skin tones | ≥ 0.85; none visible; no tone shifted lighter by default |

## Section 14.4 — Rough Cut cost (approximate)

A 30-minute source cut to 60 s with enhancement costs roughly $1.07 (about ₹91), against 7 credits (about ₹294 at Pro's ₹42 per credit), a gross margin of about 69%.

| Item | Approx. USD |
| --- | --- |
| Speech-to-Text, 30 min of audio | 0.48 |
| OpenRouter: voice note, retake checks, importance scoring, coherence review | 0.35 |
| Proxy transcode, denoise, VAD, embeddings (CPU) | 0.12 |
| Render + selective enhancement, 60 s output | 0.07 |
| Storage (4 GB, 7–30 days) + egress | 0.05 |
| **Total** | **~1.07** |

A clean-up-only pass on a 10-minute video (10-minute output, 2 credits) costs about $0.40 (₹34) against ₹84, about 60%. ASR is the largest line; self-hosted faster-whisper on an L4 GPU is the lever if Chirp costs too much at volume.

## Section 15.4 — Rough Cut delivery

Rough Cut is built as a second workstream with one added engineer, so the Apr 20, 2027 Reel launch date holds. Clean-up, retakes, compression and voice instructions ship at launch labelled Beta; selective color and skin follow in v1.1.

| Step | Weeks | Scope | Gate |
| --- | --- | --- | --- |
| Spike | 8–9 | Denoise, filler and retake detection on 20 Tanglish clips; voice-note intent parsing via OpenRouter | Retake F1 ≥ 0.75; intent ≥ 75% correct |
| Build v1 | 10–17 | Stages 1–8 without selective enhance; review screen; send to Reel; Rough Cut billing | 12.1 targets met, except enhance |
| Beta | 18–19 | Inside the closed beta | ≥ 60% of Rough Cuts downloaded or sent to Reel |
| Launch | 20 | Rough Cut (Beta) at public launch | — |
| Enhance (v1.1) | 20–25 | Selective color, skin tone, smoothing, presets; XML export | Mask IoU ≥ 0.85; skin-tone fairness check passed |

## Section 16 — Risks, open questions, build order, glossary

**New risks:**

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Fillers missing from ASR output (many ASR models drop "um" and "aah") | High | Medium | Detect non-lexical fillers acoustically (voiced segments with no aligned word); spike compares Chirp and faster-whisper in verbatim mode |
| Compressed cut loses context or feels choppy | Medium | High | Dependency tracking per idea unit, LLM coherence pass, J/L cuts, review screen with one-click restore |
| Skin enhancement read as skin whitening | Medium | High | Skin tone means evenness and warmth, never lightening by default; hard caps; fairness tests across skin tones |

**New open questions:**

- [ ] Rough Cut: ship selective color and skin in v1.1 (recommended), or hold launch for it?
- [ ] Rough Cut: default output aspect, keep source or 9:16?

**Build order, new step 11:** Rough Cut: roughcut-worker stages 1–5, instruction parsing with the OpenRouter `audio` role, compression and CutList, review screen, Workflows orchestration; selective enhance last.

**Glossary, new terms:**

| Term | Meaning |
| --- | --- |
| Rough Cut | Second mode: cleans and shortens a long recording from instructions, with no reference video |
| CutList | Kept source ranges plus every removed range with its reason (filler, silence, retake, off-topic, user) |
| RoughCutIntent | Structured instructions parsed from a voice note or text: target duration, clean-up, keep/drop topics, enhancements |
