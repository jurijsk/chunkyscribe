# Speaker Embeddings & Diarization Dump — Findings and Future Plan

> **Status:** _shelved._ The current pipeline works without these signals.
> This document is a roadmap for future enhancements when (a) the simple
> overlap-based reconciler fails on a real project, or (b) we want to add
> auto-naming of speakers ("SPEAKER_00 → Wes Boss").

## Why this is shelved

For a clean 2-speaker conversation (e.g. a podcast), the existing
`speaker-reconcile.ts` correctly handles cross-chunk label consistency
using only the overlap region. The hard case it can't handle is a speaker
being completely silent across an entire 5-second overlap — but in
conversational content this almost never happens.

What the embedding-based approach buys us is **robustness in edge cases**
and **new features** (naming, cross-project speaker memory). Worth
building when we hit a project where overlap-only fails, or when we want
to surface the named-speakers feature.

---

## File formats Purfview's faster-whisper-xxl writes

Triggered by passing `--diarize <backend> --diarize_dump --return_embeddings`
to `faster-whisper-xxl.exe`. Files land in `--output_dir` next to the
transcript JSON/SRT/TXT.

For an input audio `0001.m4a`, the additional output files are:

```
0001.m4a_diarize_<backend>_dump.txt           # diarization timeline
0001.m4a_diarize_<backend>_SPEAKER_00.txt     # speaker 0's embedding
0001.m4a_diarize_<backend>_SPEAKER_01.txt     # speaker 1's embedding
...                                           # one per detected speaker
```

The exact filename keeps the original audio extension as part of the stem
(e.g. `0001.m4a_diarize_reverb_v2_SPEAKER_00.txt`, not `0001_diarize_...`).

### Dump file (`*_dump.txt`)

Plain text. One line per detected speaker turn. Custom format:

```
[ HH:MM:SS.ms -->  HH:MM:SS.ms] <letter> <SPEAKER_label>
```

Real example from `0001.m4a` with `reverb_v2`:

```
[ 00:00:00.012 -->  00:00:14.992] A SPEAKER_00
[ 00:00:14.992 -->  00:01:00.992] B SPEAKER_01
```

Notes:

- **Two leading spaces** before the second timestamp. Always present.
- The bracketed letter (`A`, `B`, …) appears to be a per-speaker friendly
  alias separate from the numeric label.
- Boundaries are sub-segment-precise — the diarizer's _native_ timeline,
  before being projected onto Whisper segments. Slightly different from the
  speaker tags inline in the transcript JSON.

Trivial parser:

```ts
const re = /^\[\s*(\d{2}):(\d{2}):(\d{2}\.\d+)\s*-->\s*(\d{2}):(\d{2}):(\d{2}\.\d+)\]\s+\S+\s+(SPEAKER_\d+)/;
function parseDumpLine(line: string) {
  const m = re.exec(line);
  if (!m) return null;
  const [, h1, m1, s1, h2, m2, s2, speaker] = m;
  const start = Number(h1) * 3600 + Number(m1) * 60 + Number(s1);
  const end   = Number(h2) * 3600 + Number(m2) * 60 + Number(s2);
  return { start, end, speaker };
}
```

### Embedding files (`*_SPEAKER_NN.txt`)

Plain text, one float per line. **One file per detected speaker.**

- 256 floats per file (last line typically empty → ~255 actual lines).
- Each float is the standard 64-bit decimal representation produced by
  Python's `repr(float)` (e.g. `-0.42909500002861023`).
- Total file size is ~5.4 KB per speaker per chunk.
- Vector model: WavLM-based wespeaker (`wespeaker_voxceleb_resnet34_LM.onnx`,
  bundled at `tools/whisper/_xxl_data/faster_whisper/assets/`).

Trivial parser:

```ts
const text = await readFile(filePath, "utf8");
const vec = text
  .split(/\r?\n/)
  .filter(Boolean)
  .map(Number);
// vec.length === 256
```

### Behavior gotcha: `reverb_v2` and `--diarize_dump`

In our first probe with `--model_dir <relative\path>`, pyannote's loader
treated the relative path as a HuggingFace repo ID and crashed. Pass
absolute paths to avoid this:

```
--model_dir "C:\polygon\OTHER\video-to-text\tools\whisper\_models"
```

The bug is upstream in pyannote (`Pipeline.from_pretrained` doesn't
normalize Windows backslashes). Our orchestrator already passes an
absolute path via `resolveToolPaths()`, so this is only a concern for
manual one-off invocations.

---

## Use cases each format unlocks

| Capability | Needs dump? | Needs embeddings? |
|---|---|---|
| Cross-chunk label reconciliation when ≥1 speaker is in the overlap | no | no (already done via co-occurrence) |
| Reconciliation when a speaker is silent across a full overlap | helpful | **yes** (cosine sim is the only signal) |
| Detect that the diarizer split one person into two clusters | no | **yes** (cosine sim within a chunk > 0.95) |
| Name speakers automatically ("SPEAKER_00" → "Wes Boss") | no | **yes** (match each chunk's centroid against named anchors) |
| Cross-project speaker memory (recognize hosts across episodes) | no | **yes** (persisted named centroids) |
| Sub-segment-precise speaker timeline (frame-accurate boundaries) | **yes** | no |

---

## Future implementation plan

Two new modules. Both are **isolated, additive, and don't change current
defaults.** They light up only when the user opts in.

### `src/lib/embeddings.ts` (~80 lines)

```ts
export interface ChunkEmbeddings {
  /** Map: chunk-LOCAL label like "SPEAKER_00" → 256-d vector. */
  byLabel: Map<string, number[]>;
}

/**
 * Find and load all `<chunkAudio>_diarize_*_SPEAKER_*.txt` files alongside
 * `chunkAudioPath`. Returns the per-speaker embedding vectors for that chunk.
 */
export async function loadChunkEmbeddings(
  chunkAudioPath: string,
): Promise<ChunkEmbeddings>;

/** Standard, numerically stable cosine similarity. */
export function cosineSim(a: number[], b: number[]): number;

/**
 * Greedy bipartite assignment: each `cur` label maps to the prev-label
 * with the highest cosine similarity. Returns
 *   curLocal → prev canonical OR new fresh canonical (if best match < threshold).
 *
 * Threshold rationale: wespeaker embeddings give ~0.7-0.95 within-speaker
 * and ~0.1-0.4 across speakers. Threshold = 0.5 has wide margin both ways.
 */
export function reconcileByEmbeddings(
  prev: ChunkEmbeddings,
  cur: ChunkEmbeddings,
  prevCanonicalMap: Map<string, string>,
  threshold?: number,
): Map<string, string>;
```

### `src/lib/diarize-dump.ts` (~30 lines)

```ts
export interface DumpTurn {
  speaker: string;        // "SPEAKER_00" etc.
  start: number;          // seconds
  end: number;            // seconds
}

export function parseDiarizeDump(text: string): DumpTurn[];

/** Find the dump file alongside a chunk audio. */
export async function loadChunkDumpPath(
  chunkAudioPath: string,
): Promise<string | undefined>;
```

### Wiring (when activated)

Add a new opt-in flag:

```
--reconcile-mode <overlap|embeddings|hybrid>   default: overlap
```

In `chunked.ts`'s reconciliation phase:

- **overlap** — current behavior (`speaker-reconcile.ts` only)
- **embeddings** — load each chunk's embeddings, build canonical centroids
  online, match next chunk's locals via cosine sim
- **hybrid** — use overlap matching by default; fall back to embeddings when
  overlap is ambiguous (best match has < 60% co-occurrence dominance)

Persist canonical centroids and label history in `temp/speakers.json`:

```json
{
  "canonical": {
    "SPEAKER_00": { "centroid": [...256 floats...], "chunkCount": 12 },
    "SPEAKER_01": { "centroid": [...], "chunkCount": 12 }
  },
  "perChunk": {
    "1": { "SPEAKER_00": "SPEAKER_00", "SPEAKER_01": "SPEAKER_01" },
    "2": { "SPEAKER_00": "SPEAKER_01", "SPEAKER_01": "SPEAKER_00" },
    ...
  }
}
```

Resume-friendly: the file is rebuilt from the on-disk embedding files if
missing, so deleting it triggers a re-reconcile but no re-transcription.

### Speaker naming (future user-facing feature)

Persisted at `<project>/speakers.yaml`:

```yaml
speakers:
  - canonical: SPEAKER_00
    name: Wes Boss
    centroid_source: chunks/0001/SPEAKER_00
  - canonical: SPEAKER_01
    name: Scott Tolinski
    centroid_source: chunks/0001/SPEAKER_01
```

User workflow:

1. Run a transcription, get `SPEAKER_00`/`SPEAKER_01` in the outputs.
2. Listen to one identifiable utterance from each, write `name:` in
   `speakers.yaml`.
3. Re-run any post-processing step → `.transcript.txt` and `.transcript.md`
   substitute the human names in place of `SPEAKER_xx`.
4. **Cross-project memory**: at run start, scan
   `projects/*/speakers.yaml` for centroids. New chunks' centroids are
   matched against the global pool — if a recurring speaker is recognized,
   they're auto-named (with confidence threshold).

### Tests

- `tests/embeddings.test.ts` — cosine sim sanity, threshold-based new-vs-
  match decisions, canonical centroid blending stability.
- `tests/diarize-dump.test.ts` — parse the actual dump line format,
  including double-space separator and missing-newline edge cases.

### Estimated effort

- Embeddings + diarize-dump parsing + tests: ~30 min.
- Hybrid reconciler integrated into `chunked.ts`: ~30 min.
- Speaker naming feature with `speakers.yaml`: ~45 min.
- Cross-project memory: ~45 min.

Total for the full vision: ~2.5 hours of focused work.

---

## Reference: probe artefacts

The probe that generated the format intel:

```
.\tools\whisper\faster-whisper-xxl.exe `
  "C:\polygon\OTHER\video-to-text\projects\Writing Maintainable CSS\temp\chunks\0001.m4a" `
  --model large-v3 `
  --model_dir "C:\polygon\OTHER\video-to-text\tools\whisper\_models" `
  --output_dir "C:\polygon\OTHER\video-to-text\projects\Writing Maintainable CSS\temp\probe" `
  --output_format json srt txt `
  --diarize reverb_v2 --diarize_dump --return_embeddings `
  --num_speakers 2 --language en --threads 2 --compute_type int8 `
  --check_files --beep_off -pp
```

Sample outputs preserved at:

- `temp/chunks/0001.m4a_diarize_reverb_v2_dump.txt` (94 bytes — 2 turns)
- `temp/chunks/0001.m4a_diarize_reverb_v2_SPEAKER_00.txt` (~5.4 KB — 256 floats)
- `temp/chunks/0001.m4a_diarize_reverb_v2_SPEAKER_01.txt` (~5.4 KB — 256 floats)
