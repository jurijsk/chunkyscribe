import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";

import { resolveToolPaths } from "./paths.ts";

export interface ChunkPlan {
  /** 1-based chunk number, used in filenames as 4-digit zero-padded. */
  index: number;
  /** Global start time in seconds. */
  start: number;
  /** Global end time in seconds. */
  end: number;
  /** Absolute path the chunk audio will be written to. */
  audioPath: string;
}

export interface PlanChunksArgs {
  audioDurationSeconds: number;
  chunkSeconds: number;
  chunkOverlap: number;
  chunksDir: string;
  /** Extension to use for chunk files (default: same as input). */
  extension?: string;
}

/**
 * Compute the list of chunks for an audio file. Pure: no I/O.
 *
 * Layout: chunk N covers [N*step, N*step + chunkSeconds) where step =
 * chunkSeconds - chunkOverlap. The last chunk is clamped to the audio's end.
 */
export function planChunks(args: PlanChunksArgs): ChunkPlan[] {
  const { audioDurationSeconds, chunkSeconds, chunkOverlap, chunksDir } = args;
  if (chunkSeconds <= 0) {
    throw new Error(`chunkSeconds must be > 0, got ${chunkSeconds}`);
  }
  if (chunkOverlap < 0 || chunkOverlap >= chunkSeconds) {
    throw new Error(
      `chunkOverlap must be in [0, chunkSeconds), got ${chunkOverlap}`,
    );
  }
  const step = chunkSeconds - chunkOverlap;
  const ext = args.extension ?? "m4a";
  const plans: ChunkPlan[] = [];
  let i = 1;
  for (let start = 0; start < audioDurationSeconds; start += step) {
    const end = Math.min(start + chunkSeconds, audioDurationSeconds);
    plans.push({
      index: i,
      start,
      end,
      audioPath: path.join(chunksDir, `${String(i).padStart(4, "0")}.${ext}`),
    });
    i += 1;
    if (end >= audioDurationSeconds) break;
  }
  return plans;
}

/**
 * Invoke ffmpeg with `-ss <start> -t <len> -c copy` to slice a chunk without
 * re-encoding. Idempotent: if the chunk file already exists, we no-op.
 */
export function extractChunk(plan: ChunkPlan, sourceAudio: string): Promise<void> {
  if (existsSync(plan.audioPath)) return Promise.resolve();
  const { ffmpeg } = resolveToolPaths();
  const length = plan.end - plan.start;
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-ss",
    String(plan.start),
    "-t",
    String(length),
    "-i",
    sourceAudio,
    "-c",
    "copy",
    plan.audioPath,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg failed (code ${code}) for chunk ${plan.index}: ${stderr}`));
    });
  });
}

/** Ensure projects/<title>/temp/chunks/ exists. Returns the absolute path. */
export async function ensureChunksDir(projectDir: string): Promise<string> {
  const dir = path.join(projectDir, "temp", "chunks");
  await mkdir(dir, { recursive: true });
  return dir;
}

/** List per-chunk JSONs already on disk (4-digit padded names). */
export async function listChunkJsons(chunksDir: string): Promise<string[]> {
  if (!existsSync(chunksDir)) return [];
  const entries = await readdir(chunksDir);
  return entries
    .filter((f) => /^\d{4}\.json$/.test(f))
    .sort()
    .map((f) => path.join(chunksDir, f));
}
