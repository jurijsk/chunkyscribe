# video-to-text

Transcribe a YouTube URL or a local audio/video file to a **speaker-labeled
transcript** (`.txt` + `.md`) using `yt-dlp` and Purfview's standalone
[Faster-Whisper-XXL](https://github.com/Purfview/whisper-standalone-win) with
diarization.

Logic lives in TypeScript under `src/`. The bundled tools (`yt-dlp.exe`,
`ffmpeg.exe`, `faster-whisper-xxl.exe`) live under `tools/` and are gitignored.

## Resuming a project

Once a project has been started, all CLI options are persisted in its
`project.yaml`. To resume, you only need the project name (the folder
under `projects/`):

```bash
.\transcribe.cmd "Writing Maintainable CSS"
```

The CLI reads `projects/Writing Maintainable CSS/project.yaml`, picks
up the source URL/path and all the saved options (model, threads,
diarize-mode, language, etc.), and continues from where the prior run
left off (skipping any chunks that already have a `.json` on disk and
reusing the cached diarization).

Any flags you also pass on the command line override the saved values
for that one run. Re-running with just the URL/file path also picks up
the saved options if a `project.yaml` exists.

## Quickstart (Windows)

```bash
vp install              # install node_modules (first time only)
vp pack                 # build dist/cli.mjs
.\transcribe.cmd "https://www.youtube.com/watch?v=..."
```

A new folder is created under `projects/<video-title>/` containing:

- `project.yaml` — source link/path, model + diarize settings, detected speaker
  count, and relative paths to all outputs. Written as soon as the folder is
  created, so the source URL is captured even if a later step fails.
- the downloaded audio (URL inputs only) and raw Whisper outputs (`.json`,
  `.srt`, `.txt`)
- `<basename>.transcript.txt` — clean speaker-labeled transcript
- `<basename>.transcript.md` — same content as Markdown, with metadata header
- `<basename>.transcript.json` — stitched JSON (chunked mode only)
- `<basename>.transcript.in-progress.{json,txt,md}` — partial transcript
  written after each chunk in chunked mode. Open it any time to see
  what's been transcribed so far. Auto-deleted on completion.

You can also point it at a local file:

```bash
.\transcribe.cmd "C:\path\to\interview.mp4"
```

## Runtime estimate

Before transcription starts, the CLI prints a rough estimate based on audio
length, model size, and detected device (CUDA via `nvidia-smi`, else CPU):

```
Runtime estimate (rough — your hardware may vary):
  Audio length:    50:00
  Device:          CPU
  Model load:      ~0:20
  Transcription:   40:00 – 1:40:00
  Diarization:     2:30 – 7:30
  ─────
  Estimated total: 42:50 – 1:47:50
```

Ctrl-C if it's too long. Pass `--skip-estimate` to suppress.

## Resource throttling

To keep the machine responsive while transcription runs, use:

```bash
.\transcribe.cmd --threads 2 --compute-type int8 "https://..."
```

| Flag                                 | Effect                                                                 |
|--------------------------------------|------------------------------------------------------------------------|
| `--device <auto\|cpu\|cuda>`         | Force device for transcription. Default: auto.                         |
| `--threads <n>`                      | Cap CPU threads. Default: `min(cores, 4)`. Try `2` to barely touch CPU.|
| `--compute-type <int8\|float16\|…>`  | Quantization. `int8` is much faster on CPU with mild accuracy loss.    |
| `--diarize-device <auto\|cpu\|cuda>` | Force diarization device.                                              |

Quick recipes:

- **Don't pin my CPU**: `--threads 2 --compute-type int8`
- **GPU sweet spot**: `--device cuda --compute-type float16`
- **Pure CPU even if a GPU is around**: `--device cpu --diarize-device cpu`

## Chunked mode (resumable, slow-CPU friendly)

For long videos on slow machines, transcribe in pieces with on-disk
state. Resume any time:

```bash
# 1. Pull audio + see the estimate.
.\transcribe.cmd --download-only --num-speakers 2 "URL"

# 2. Try one chunk to gauge speed/quality.
.\transcribe.cmd --chunked --chunks one --num-speakers 2 "URL"

# 3. Continue one at a time, or rip through everything remaining.
.\transcribe.cmd --chunked --chunks one "URL"
.\transcribe.cmd --chunked "URL"
```

How it works:

- Audio is split into overlapping pieces (default 60 s, 5 s overlap)
  saved under `projects/<title>/temp/chunks/0001.m4a`, etc.
- Diarization runs **once** on the full audio (`--diarize_only`) so
  speaker IDs stay consistent across chunks. The output lives at
  `projects/<title>/temp/`.
- Each chunk is transcribed independently to `0001.json` (with
  word-level timestamps). Re-running skips any chunk whose JSON exists.
- After the last chunk, results are stitched (overlap deduped at the
  midpoint, timestamps re-based to global) and speakers are mapped
  from the global diarization. Final outputs land in the project root.

Flags: `--chunked`, `--chunk-seconds <n>`, `--chunk-overlap <n>`,
`--chunks <one|all|N>` (default: `all`), `--diarize-mode <global|per-chunk>`
(default: `global`).

**`--diarize-mode global`** runs diarization once on the full audio (~5–15%
of audio length) before any chunk transcription. Speaker IDs stay
consistent end-to-end. Best for clean, robust output.

**`--diarize-mode per-chunk`** skips the upfront pass: each chunk runs its
own diarization, then a reconciliation step uses the 5 s overlap region
between adjacent chunks to map local labels (`SPEAKER_00`, `SPEAKER_01`)
to globally consistent ones. No upfront wait — you see results as soon as
the first chunk finishes — but reconciliation can drift if a speaker is
silent across an entire overlap region.

## CLI options (full)

```
Source/diarization:
  --model <name>           Whisper model (default: large-v3).
  --diarize <backend>      pyannote_v3.0 | pyannote_v3.1 | reverb_v1 | reverb_v2
                           (default: reverb_v2 — bundled, no internet needed).
  --language <code>        Force a language (e.g. "en"). Auto-detect when omitted.
  --num-speakers <n>       Hint when speaker count is known.
  --min-speakers <n>       Lower bound on speaker count.
  --max-speakers <n>       Upper bound on speaker count.
  --speaker-label <text>   Replace the "SPEAKER" prefix in outputs (e.g. "S").
  --project-name <name>    Override the auto-derived project folder name.

Resource limits:
  --device <auto|cpu|cuda>
  --threads <n>
  --compute-type <int8|float16|...>
  --diarize-device <auto|cpu|cuda>

Other:
  --skip-estimate          Don't print the runtime estimate at the start.
```

## Models already bundled

`tools/whisper/_models/` ships with:

- `faster-whisper-medium` — Whisper transcription model (medium)
- `reverb-diarization-v2` — Purfview's diarization model (works fully offline)

Other models (`large-v3`, `pyannote_v3.1`, etc.) download on first use into
`tools/whisper/_models/`.

## Programmatic API

```ts
import { transcribe } from "video-to-text";

const result = await transcribe({
  input: "https://www.youtube.com/watch?v=...",
  model: "large-v3",
  diarize: "reverb_v2",
  threads: 2,
  computeType: "int8",
});
console.log(result.txtPath, result.mdPath);
```

## Editing project.yaml in your editor

Each project's `project.yaml` is validated against
`schemas/project.schema.json`. In VS Code, the recommended Red Hat YAML
extension auto-loads the schema (configured via `.vscode/settings.json`),
so you get inline descriptions, autocomplete, and type validation while
editing any `projects/*/project.yaml`.

Other editors that support the `# yaml-language-server` modeline (Neovim,
Helix, IntelliJ, etc.) pick up the schema automatically — every generated
`project.yaml` starts with:

```yaml
# yaml-language-server: $schema=../../schemas/project.schema.json
```

## See also

- `docs/embeddings-and-naming.md` — shelved roadmap for embedding-based
  speaker reconciliation, `--diarize_dump`/`--return_embeddings` file
  formats, and the speaker-naming feature.

## Development

This project uses [Vite+](https://viteplus.dev/guide/). See `CLAUDE.md` for
the agent-facing review checklist.

```bash
vp install      # install dependencies
vp check        # format, lint, type-check
vp test         # run vitest
vp pack         # build dist/
```
