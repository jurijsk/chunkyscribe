import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";

export interface ResetResult {
  deletedFiles: string[];
}

/**
 * Delete existing transcripts so the next run produces them fresh.
 *
 * Keeps:
 *  - source audio (e.g. `<title>.m4a` in the project root)
 *  - audio splits (`temp/chunks/*.m4a`)
 *  - global diarization output (`temp/diarize.*`) — full-audio one-shot
 *  - `project.yaml`
 *
 * Deletes:
 *  - per-chunk transcripts: `temp/chunks/*.json`, `*.srt`, `*.txt`, `*.vtt`, `*.tsv`, `*.lrc`
 *  - per-chunk diarize dumps: `temp/chunks/*_diarize_*_dump.txt` — these hold
 *    the per-chunk speaker labels; without wiping them a re-run could
 *    accidentally inject stale labels if whisper skipped re-diarizing.
 *  - project-root final outputs whose basename matches `audioBaseName` and ends in
 *    `.json`, `.srt`, `.txt`, `.vtt`, `.tsv`, `.lrc`, `.speakers.txt`, `.speakers.md`
 */
export async function resetTranscripts(
  projectDir: string,
  audioBaseName: string,
): Promise<ResetResult> {
  const deleted: string[] = [];

  // Per-chunk transcripts and per-chunk diarize dumps under temp/chunks/.
  const chunksDir = path.join(projectDir, "temp", "chunks");
  if (existsSync(chunksDir)) {
    for (const name of await readdir(chunksDir)) {
      const isTranscript = /^\d+\.(json|srt|txt|vtt|tsv|lrc)$/i.test(name);
      const isDiarizeDump = /^\d+\..+_diarize_.+_dump\.txt$/i.test(name);
      if (isTranscript || isDiarizeDump) {
        const full = path.join(chunksDir, name);
        await rm(full);
        deleted.push(full);
      }
    }
  }

  // Project-root final outputs whose basename matches the audio.
  if (existsSync(projectDir)) {
    const baseLower = audioBaseName.toLowerCase();
    const finalSuffixes = [
      // legacy / alternate naming kept for backward compat
      ".speakers.txt",
      ".speakers.md",
      // current naming
      ".transcript.json",
      ".transcript.txt",
      ".transcript.md",
      ".transcript.in-progress.json",
      ".transcript.in-progress.txt",
      ".transcript.in-progress.md",
      // raw whisper outputs (non-chunked path)
      ".json",
      ".srt",
      ".txt",
      ".vtt",
      ".tsv",
      ".lrc",
    ];
    for (const name of await readdir(projectDir)) {
      const lower = name.toLowerCase();
      if (!lower.startsWith(baseLower)) continue;
      const tail = lower.slice(baseLower.length);
      if (finalSuffixes.includes(tail)) {
        const full = path.join(projectDir, name);
        await rm(full);
        deleted.push(full);
      }
    }
  }

  return { deletedFiles: deleted };
}
