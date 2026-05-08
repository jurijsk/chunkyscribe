import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, rename, stat } from "node:fs/promises";
import path from "node:path";

import { resolveToolPaths } from "./paths.ts";
import type { DiarizeBackend, Device } from "./types.ts";

export interface SpeakerTurn {
  speaker: string;
  start: number;
  end: number;
}

export interface RunDiarizeOnlyArgs {
  audioPath: string;
  outputDir: string;
  backend?: DiarizeBackend;
  device?: Device;
  numSpeakers?: number;
  minSpeakers?: number;
  maxSpeakers?: number;
  speakerLabel?: string;
}

/**
 * Run faster-whisper-xxl with --diarize_only on the full audio. Writes a
 * diarization file alongside the input audio in `outputDir`.
 *
 * The exact output filename varies by backend; this function picks the most
 * recently-modified diarization-looking file and returns its path.
 */
export async function runDiarizeOnly(args: RunDiarizeOnlyArgs): Promise<string> {
  const {
    audioPath,
    outputDir,
    backend = "reverb_v2",
    device,
    numSpeakers,
    minSpeakers,
    maxSpeakers,
    speakerLabel,
  } = args;

  const { whisperExe, whisperModelsDir } = resolveToolPaths();
  if (!existsSync(whisperExe)) {
    throw new Error(`faster-whisper-xxl.exe not found at ${whisperExe}`);
  }

  const cli: string[] = [
    audioPath,
    "--model_dir",
    whisperModelsDir,
    "--output_dir",
    outputDir,
    "--diarize",
    backend,
    "--diarize_only",
    "--check_files",
    "--beep_off",
    "-pp",
  ];
  if (device && device !== "auto") cli.push("--diarize_device", device);
  if (numSpeakers !== undefined) cli.push("--num_speakers", String(numSpeakers));
  if (minSpeakers !== undefined) cli.push("--min_speakers", String(minSpeakers));
  if (maxSpeakers !== undefined) cli.push("--max_speakers", String(maxSpeakers));
  if (speakerLabel) cli.push("--speaker", speakerLabel);

  const beforeSnapshot = await snapshotDir(outputDir);
  return new Promise((resolve, reject) => {
    const child = spawn(whisperExe, cli, { stdio: "inherit" });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`faster-whisper-xxl --diarize_only exited with code ${code}`));
        return;
      }
      void (async () => {
        try {
          const found = await resolveDiarizeOutput(outputDir, beforeSnapshot, audioPath);
          const ext = path.extname(found) || ".rttm";
          const canonical = path.join(outputDir, `diarize${ext}`);
          if (found !== canonical) {
            await rename(found, canonical);
          }
          resolve(canonical);
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      })();
    });
  });
}

/**
 * Parse RTTM (Rich Transcription Time Marked) lines into speaker turns.
 * RTTM format: SPEAKER <name> <ch> <start> <duration> <ortho> <stype> <speaker> <conf> <slat>
 */
export function parseRttm(text: string): SpeakerTurn[] {
  const turns: SpeakerTurn[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("SPEAKER")) continue;
    const parts = line.split(/\s+/);
    // parts[0]=SPEAKER, [3]=start, [4]=duration, [7]=speaker label
    if (parts.length < 8) continue;
    const start = Number(parts[3]);
    const duration = Number(parts[4]);
    const speaker = parts[7] ?? "SPEAKER_UNKNOWN";
    if (Number.isFinite(start) && Number.isFinite(duration)) {
      turns.push({ speaker, start, end: start + duration });
    }
  }
  return turns.sort((a, b) => a.start - b.start);
}

/**
 * Parse a diarization JSON. Best-effort: handles a few common shapes.
 * - An array of {speaker, start, end}
 * - {segments: [{speaker, start, end}, ...]}
 * - {turns:    [{speaker, start, end}, ...]}
 */
export function parseDiarizeJson(text: string): SpeakerTurn[] {
  const data = JSON.parse(text) as unknown;
  const candidates: unknown[] = Array.isArray(data)
    ? data
    : isObj(data) && Array.isArray((data as { segments?: unknown }).segments)
      ? (data as { segments: unknown[] }).segments
      : isObj(data) && Array.isArray((data as { turns?: unknown }).turns)
        ? (data as { turns: unknown[] }).turns
        : [];
  const turns: SpeakerTurn[] = [];
  for (const item of candidates) {
    if (!isObj(item)) continue;
    const start = Number((item as { start?: unknown }).start);
    const end = Number((item as { end?: unknown }).end);
    const rawSpeaker =
      (item as { speaker?: unknown }).speaker ?? (item as { label?: unknown }).label;
    const speaker = typeof rawSpeaker === "string" ? rawSpeaker : "SPEAKER_UNKNOWN";
    if (Number.isFinite(start) && Number.isFinite(end)) {
      turns.push({ speaker, start, end });
    }
  }
  return turns.sort((a, b) => a.start - b.start);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Read and parse a diarization file (RTTM or JSON, by extension/content). */
export async function readDiarizeFile(filePath: string): Promise<SpeakerTurn[]> {
  const text = await readFile(filePath, "utf8");
  if (/^\s*[[{]/.test(text)) return parseDiarizeJson(text);
  return parseRttm(text);
}

interface FileSnapshot {
  /** Mapping from filename → mtime (ms). Empty if dir didn't exist. */
  files: Map<string, number>;
}

async function snapshotDir(dir: string): Promise<FileSnapshot> {
  const files = new Map<string, number>();
  if (!existsSync(dir)) return { files };
  const entries = await readdir(dir);
  for (const name of entries) {
    try {
      const s = await stat(path.join(dir, name));
      if (s.isFile()) files.set(name, s.mtimeMs);
    } catch {
      // ignore unreadable entries
    }
  }
  return { files };
}

async function resolveDiarizeOutput(
  outputDir: string,
  before: FileSnapshot,
  audioPath: string,
): Promise<string> {
  const base = path.basename(audioPath, path.extname(audioPath));
  const audioBaseLower = base.toLowerCase();
  const after = await snapshotDir(outputDir);

  // 1. Files that didn't exist before (or were modified). Prefer ones that
  //    look like diarization output (.rttm, .json, .csv, names containing
  //    "diariz" or matching the audio basename).
  const newOrChanged: string[] = [];
  for (const [name, mtime] of after.files) {
    const prev = before.files.get(name);
    if (prev === undefined || mtime > prev) newOrChanged.push(name);
  }
  const score = (name: string): number => {
    let s = 0;
    const lower = name.toLowerCase();
    if (lower.startsWith(audioBaseLower)) s += 4;
    if (lower.includes("diariz")) s += 2;
    if (lower.endsWith(".rttm")) s += 3;
    if (lower.endsWith(".json")) s += 2;
    if (lower.endsWith(".csv")) s += 1;
    if (lower.endsWith(".txt")) s += 1;
    return s;
  };
  newOrChanged.sort((a, b) => score(b) - score(a));
  const best = newOrChanged.find((n) => score(n) > 0);
  if (best) return path.join(outputDir, best);

  // 2. Fall back to the legacy candidate list in case the file was already
  //    there from a previous run.
  const fallback = [
    path.join(outputDir, `${base}.diarize.json`),
    path.join(outputDir, `${base}.diarize.rttm`),
    path.join(outputDir, `${base}.json`),
    path.join(outputDir, `${base}.rttm`),
  ];
  const existing = fallback.find((p) => existsSync(p));
  if (existing) return existing;

  throw new Error(
    `Diarization succeeded but no diarization-looking output file appeared in ${outputDir}.\n` +
      `New/changed files: ${newOrChanged.length === 0 ? "(none)" : newOrChanged.join(", ")}\n` +
      `Tried legacy candidates: ${fallback.map((c) => path.basename(c)).join(", ")}`,
  );
}

/**
 * Scan `dir` for an existing diarization output file (RTTM / JSON / similar)
 * whose name plausibly matches the audio basename. Returns the path, or
 * undefined if nothing looks right. Used to avoid re-running --diarize_only
 * on subsequent invocations.
 */
export async function findExistingDiarizeFile(
  dir: string,
  audioBaseName: string,
): Promise<string | undefined> {
  if (!existsSync(dir)) return undefined;
  // Fast path: canonical filename written by an earlier successful run.
  for (const ext of [".rttm", ".json", ".csv", ".txt"]) {
    const canonical = path.join(dir, `diarize${ext}`);
    if (existsSync(canonical)) return canonical;
  }
  const entries = await readdir(dir);
  const target = audioBaseName.toLowerCase();
  const score = (name: string): number => {
    const lower = name.toLowerCase();
    let s = 0;
    if (lower.startsWith(target)) s += 4;
    if (lower.includes("diariz")) s += 2;
    if (lower.endsWith(".rttm")) s += 3;
    if (lower.endsWith(".json")) s += 2;
    return s;
  };
  const matches = entries
    .map((n) => ({ name: n, score: score(n) }))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score);
  return matches[0] ? path.join(dir, matches[0].name) : undefined;
}
