# chunkyscribe

YouTube URL or local audio file → **speaker-labeled, named-speaker, resumable
transcript** in `.txt` + `.md`. A thin TypeScript shell around `yt-dlp` and
[Faster-Whisper-XXL](https://github.com/Purfview/whisper-standalone-win) that
fixes the things that hurt when you use them directly.

## Why use this instead of raw whisper?

| Problem with raw whisper                                                                                      | What this adds                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **No resume.** Crash at minute 47 of a 50-min file → start over.                                              | Chunked mode: 60s overlapping pieces, each saved as it finishes. Re-run the same command, pick up where you left off.                                                                                                                     |
| **Diarization is per-clip.** Run twice, get different speaker IDs.                                            | Per-chunk diarization is reconciled across seams via the overlap region; canonical labels are stable end-to-end.                                                                                                                          |
| **`SPEAKER_00` everywhere.** No way to map to real names.                                                     | Edit `speakers:` in `project.yaml` (`SPEAKER_00: Wes`) — names land in the next render of `.txt` and `.md`.                                                                                                                               |
| **Forced speaker count splits monologues.** `--num_speakers 2` on a 60s host intro creates two fake clusters. | We never pass `--num_speakers` to per-chunk diarize; we use it as a `--max_speakers` ceiling, and enforce the exact total in our own reconciliation.                                                                                      |
| **Chunk seams duplicate or drop content.** Naive concat repeats words; naive trim loses sentences.            | Word-level prefix dedup at every seam (matches "And what I mean by this is writing good CSS" once across chunks 8↔9), and the chunk boundary tracks the _next_ chunk's first transcribed word so VAD-trimmed silence doesn't eat content. |
| **No source intake.** You bring the audio.                                                                    | Paste a YouTube URL — `yt-dlp` pulls the audio, project folder is auto-created.                                                                                                                                                           |
| **No persistence.** Flags live in your shell history.                                                         | All options persist in the project's `project.yaml`; resume with just the project name.                                                                                                                                                   |

## Quickstart (Windows)

```powershell
vp install                                                  # first time only
vp pack                                                     # build dist/cli.mjs
.\transcribe.cmd "https://www.youtube.com/watch?v=..."      # or a local file
```

The first time you run the CLI, it audits `tools/` for required binaries
(`yt-dlp.exe`, `ffmpeg.exe`, `faster-whisper-xxl.exe`). Anything missing is
reported with a download URL, and you're prompted to install. `yt-dlp.exe`
is fetched directly. `ffmpeg.exe` and `faster-whisper-xxl.exe` ship as
archives — the prompt prints exact extraction instructions. Run
`chunkyscribe --setup` any time to re-audit and (re-)install. Use
`--skip-tools-check` if you've put the binaries elsewhere on PATH and
symlinked them in.

That creates `projects/<title>/` with the audio, the chunks, and the final
`.transcript.txt` / `.transcript.md`. While transcription is running, an
`.transcript.in-progress.{txt,md,json}` is rewritten after every chunk so you
can read along.

To resume a project, just pass its folder name:

```powershell
.\transcribe.cmd "Writing Maintainable CSS"
```

It reads `project.yaml`, reuses the audio + transcribed chunks, and picks up
the remaining work.

## Naming the speakers

After the first run, `project.yaml` gets a placeholder map:

```yaml
speakers:
  SPEAKER_00: SPEAKER_00
  SPEAKER_01: SPEAKER_01
```

Edit the values (`SPEAKER_00: Wes`, `SPEAKER_01: Scott`) and re-run — names
appear in `.txt` and `.md`. Edits survive future runs. _"First to speak ⇒
`SPEAKER_00`"_ holds for typical podcast/interview audio; flip the map if
your file opens with a guest.

## Chunked mode (the default for long audio)

Long audio splits into overlapping pieces under `temp/chunks/`. Each chunk is
transcribed independently to JSON. After the last one, results are stitched
into a single transcript with seams cleaned up. Re-running skips any chunk
whose JSON exists.

```powershell
.\transcribe.cmd --chunked --chunk-seconds 60 --chunk-overlap 5 "URL"
```

Two diarization modes (in `project.yaml` or via `--diarize-mode`):

- **`global`** _(default)_ — one diarization pass on the full audio before
  any transcription. Best speaker quality. Costs 5–15% of audio length up
  front.
- **`per-chunk`** — diarize inside each chunk, reconcile across seams. No
  upfront wait, but quality depends on overlap evidence; reach for `global`
  when you can.

## Resource throttling

```powershell
.\transcribe.cmd --threads 2 --compute-type int8 "URL"      # barely touch CPU
.\transcribe.cmd --device cuda --compute-type float16 "URL" # GPU sweet spot
```

`--device`, `--threads`, `--compute-type`, `--diarize-device` all forward to
faster-whisper-xxl. Run `node dist/cli.mjs --help` for the full flag list.

## Programmatic API

```ts
import { transcribe } from "chunkyscribe";

const result = await transcribe({
  input: "https://www.youtube.com/watch?v=...",
  model: "large-v3",
  diarize: "reverb_v2",
  threads: 2,
  computeType: "int8",
});
console.log(result.txtPath, result.mdPath);
```

Also exported: `loadProjectMeta`, `mergeSpeakers`, `formatSpeakerTxt`,
`formatMarkdown`, `stitchChunks`, `reconcileSpeakers` — useful if you want to
post-process or reuse pieces.

## Project folder layout

```
projects/<title>/
├── project.yaml                                # source, options, speakers — committed
├── <title>.m4a                                 # downloaded audio — gitignored
├── <title>.transcript.txt                      # final speaker-labeled — committed
├── <title>.transcript.md                       # final speaker-labeled — committed
├── <title>.transcript.in-progress.{txt,md,json} # rewritten per chunk while running
└── temp/                                       # chunks, diarize dumps — gitignored
    └── chunks/0001.m4a, 0001.json, …
```

`project.yaml` is validated against `schemas/project.schema.json` (the Red Hat
YAML extension auto-loads it in VS Code, so you get hovers + autocomplete
while editing).

## Bundled bits

`tools/whisper/_models/` ships with `faster-whisper-medium` and
`reverb-diarization-v2` so the default config works fully offline. Other
models (`large-v3`, `pyannote_v3.1`, etc.) download into the same dir on
first use.

## Development

```powershell
vp install
vp check       # format, lint, type-check
vp test        # vitest
vp pack        # build dist/
```

The stitching/reconciliation logic has property-based invariant tests
(`tests/stitch-invariants.test.ts`) that auto-run against any project under
`projects/*/temp/chunks/` if present — handy for verifying changes against
real data without re-transcribing.

See `CLAUDE.md` for the agent-facing review checklist.
