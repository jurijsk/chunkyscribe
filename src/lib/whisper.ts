import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { formatChunkTxt } from "./format.ts";
import { resolveToolPaths } from "./paths.ts";
import type {
  ComputeType,
  Device,
  DiarizeBackend,
  TranscriptJson,
  WhisperModel,
} from "./types.ts";

export interface RunWhisperArgs {
  audioPath: string;
  /** Output directory for the transcript files. */
  outputDir: string;
  model?: WhisperModel;
  diarize?: DiarizeBackend | "off";
  language?: string;
  numSpeakers?: number;
  minSpeakers?: number;
  maxSpeakers?: number;
  speakerLabel?: string;
  device?: Device;
  threads?: number;
  computeType?: ComputeType;
  diarizeDevice?: Device;
  /** Optional text fed to whisper as --prefix to seed decoding context. */
  prefix?: string;
  /** Output formats. JSON is always emitted regardless. Defaults to ["json","txt"]. */
  outputFormats?: ReadonlyArray<string>;
}

export interface RunWhisperResult {
  jsonPath: string;
  srtPath: string;
  txtPath: string;
}

/**
 * Invoke faster-whisper-xxl.exe to transcribe + diarize an audio file.
 *
 * Output filenames mirror the input audio's basename, so for
 * `audio.m4a` we get `audio.json`, `audio.srt`, `audio.txt`.
 */
export function runWhisper(args: RunWhisperArgs): Promise<RunWhisperResult> {
  const {
    audioPath,
    outputDir,
    model = "large-v3",
    diarize = "reverb_v2",
    language,
    numSpeakers,
    minSpeakers,
    maxSpeakers,
    speakerLabel,
    device,
    threads,
    computeType,
    diarizeDevice,
    prefix,
    outputFormats,
  } = args;

  const { whisperExe, whisperModelsDir } = resolveToolPaths();
  if (!existsSync(whisperExe)) {
    throw new Error(`faster-whisper-xxl.exe not found at ${whisperExe}`);
  }

  const cliArgs: string[] = [
    audioPath,
    "--model",
    model,
    "--model_dir",
    whisperModelsDir,
    "--output_dir",
    outputDir,
    "--standard",
    "--check_files",
    "--beep_off",
    "-pp",
  ];
  // Always include json (we need it for stitching); de-dup user-supplied list.
  const formats = Array.from(
    new Set(["json", ...(outputFormats ?? ["txt"])]),
  );
  cliArgs.splice(cliArgs.indexOf("--standard"), 0, "--output_format", ...formats);
  if (language) cliArgs.push("--language", language);
  if (numSpeakers !== undefined) cliArgs.push("--num_speakers", String(numSpeakers));
  if (minSpeakers !== undefined) cliArgs.push("--min_speakers", String(minSpeakers));
  if (maxSpeakers !== undefined) cliArgs.push("--max_speakers", String(maxSpeakers));
  if (speakerLabel) cliArgs.push("--speaker", speakerLabel);
  if (device && device !== "auto") cliArgs.push("--device", device);
  if (threads !== undefined && threads > 0) cliArgs.push("--threads", String(threads));
  if (computeType) cliArgs.push("--compute_type", computeType);
  if (diarize && diarize !== "off") {
    cliArgs.splice(cliArgs.indexOf("--standard"), 0, "--diarize", diarize, "--diarize_dump");
  }
  if (diarizeDevice && diarizeDevice !== "auto") {
    cliArgs.push("--diarize_device", diarizeDevice);
  }
  if (prefix && prefix.trim().length > 0) {
    cliArgs.push("--prefix", prefix.trim());
  }

  return new Promise((resolve, reject) => {
    const child = spawn(whisperExe, cliArgs, { stdio: "inherit" });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`faster-whisper-xxl exited with code ${code}`));
        return;
      }
      const base = path.basename(audioPath, path.extname(audioPath));
      const jsonPath = path.join(outputDir, `${base}.json`);
      const srtPath = path.join(outputDir, `${base}.srt`);
      const txtPath = path.join(outputDir, `${base}.txt`);
      // Whisper writes speaker labels to the .txt format but NOT to the JSON
      // segments. Patch the JSON ourselves using --diarize_dump output, then
      // overwrite the .txt with our own one-line-per-speaker-turn format
      // (Whisper's per-segment + word-wrap output is hard to skim).
      void (async () => {
        if (diarize && diarize !== "off") {
          try {
            await injectSpeakersFromDump(audioPath, outputDir, jsonPath);
          } catch (e) {
            process.stderr.write(
              `\n  Warning: couldn't inject speakers into ${path.basename(jsonPath)}: ${
                e instanceof Error ? e.message : String(e)
              }\n`,
            );
          }
        }
        try {
          await rewriteChunkTxtFromJson(jsonPath, txtPath);
        } catch (e) {
          process.stderr.write(
            `\n  Warning: couldn't rewrite ${path.basename(txtPath)}: ${
              e instanceof Error ? e.message : String(e)
            }\n`,
          );
        }
        resolve({ jsonPath, srtPath, txtPath });
      })();
    });
  });
}

interface DumpTurn {
  speaker: string;
  start: number;
  end: number;
}

/**
 * Find <chunk-audio-name>_diarize_<backend>_dump.txt next to the chunk audio,
 * parse its `[ HH:MM:SS.ms --> HH:MM:SS.ms] <letter> SPEAKER_xx` lines, and
 * return the speaker turns. Returns [] if no dump file is present.
 */
function findAndParseDump(audioPath: string, outputDir: string): DumpTurn[] {
  const audioName = path.basename(audioPath); // e.g. "0001.m4a"
  const candidates = readdirSync(outputDir).filter(
    (n) => n.startsWith(`${audioName}_diarize_`) && n.endsWith("_dump.txt"),
  );
  if (candidates.length === 0) return [];
  // Use the most recent.
  const dumpName = candidates.sort().at(-1)!;
  const dumpPath = path.join(outputDir, dumpName);
  let text: string;
  try {
    text = readFileSync(dumpPath, "utf8");
  } catch {
    return [];
  }
  const turns: DumpTurn[] = [];
  const re =
    /^\[\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)\s+-->\s+(\d+):(\d{2}):(\d{2}(?:\.\d+)?)\]\s+\S+\s+(SPEAKER_\d+)/;
  for (const line of text.split(/\r?\n/)) {
    const m = re.exec(line);
    if (!m) continue;
    const start = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    const end = Number(m[4]) * 3600 + Number(m[5]) * 60 + Number(m[6]);
    turns.push({ speaker: m[7]!, start, end });
  }
  return turns;
}

interface JsonSegment {
  start?: number;
  end?: number;
  speaker?: string;
  [k: string]: unknown;
}
interface JsonShape {
  segments?: JsonSegment[];
  [k: string]: unknown;
}

/**
 * Read the per-chunk JSON, look up each segment's speaker from the dump's
 * timeline (by segment midpoint), write the JSON back. No-op if there's no
 * dump file or no segments.
 */
async function injectSpeakersFromDump(
  audioPath: string,
  outputDir: string,
  jsonPath: string,
): Promise<void> {
  if (!existsSync(jsonPath)) return;
  const turns = findAndParseDump(audioPath, outputDir);
  if (turns.length === 0) return;
  const json = JSON.parse(await readFile(jsonPath, "utf8")) as JsonShape;
  if (!Array.isArray(json.segments)) return;
  let patched = 0;
  for (const seg of json.segments) {
    if (typeof seg.start !== "number" || typeof seg.end !== "number") continue;
    const mid = (seg.start + seg.end) / 2;
    let chosen: string | undefined;
    for (const t of turns) {
      if (mid >= t.start && mid <= t.end) {
        chosen = t.speaker;
        break;
      }
    }
    if (!chosen) {
      // Fall back to nearest turn within 1 s.
      let best: { speaker: string; d: number } | undefined;
      for (const t of turns) {
        const d =
          mid < t.start ? t.start - mid : mid > t.end ? mid - t.end : 0;
        if (!best || d < best.d) best = { speaker: t.speaker, d };
      }
      if (best && best.d <= 1) chosen = best.speaker;
    }
    if (chosen) {
      seg.speaker = chosen;
      patched += 1;
    }
  }
  await writeFile(jsonPath, JSON.stringify(json, null, 2), "utf8");
  process.stderr.write(
    `  Injected speakers into ${patched}/${json.segments.length} segments.\n`,
  );
}

/**
 * Replace Whisper's per-chunk .txt with our one-line-per-speaker-turn format,
 * generated from the (now speaker-labeled) JSON. No-op when the JSON or .txt
 * doesn't exist (e.g. user requested formats that exclude .txt).
 */
async function rewriteChunkTxtFromJson(
  jsonPath: string,
  txtPath: string,
): Promise<void> {
  if (!existsSync(jsonPath) || !existsSync(txtPath)) return;
  const json = JSON.parse(await readFile(jsonPath, "utf8")) as TranscriptJson;
  if (!Array.isArray(json.segments) || json.segments.length === 0) return;
  await writeFile(txtPath, formatChunkTxt(json), "utf8");
}

