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
 *  - diarization output (`temp/diarize.*`)
 *  - `project.yaml`
 *
 * Deletes:
 *  - per-chunk transcripts: `temp/chunks/*.json`, `*.srt`, `*.txt`, `*.vtt`, `*.tsv`, `*.lrc`
 *  - project-root final outputs whose basename matches `audioBaseName` and ends in
 *    `.json`, `.srt`, `.txt`, `.vtt`, `.tsv`, `.lrc`, `.speakers.txt`, `.speakers.md`
 */
export async function resetTranscripts(
  projectDir: string,
  audioBaseName: string,
): Promise<ResetResult> {
  const deleted: string[] = [];

  // Per-chunk transcripts under temp/chunks/.
  const chunksDir = path.join(projectDir, "temp", "chunks");
  if (existsSync(chunksDir)) {
    for (const name of await readdir(chunksDir)) {
      if (/^\d+\.(json|srt|txt|vtt|tsv|lrc)$/i.test(name)) {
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
