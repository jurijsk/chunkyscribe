import { spawn } from "node:child_process";

import { formatTimestamp } from "./format.ts";
import { resolveToolPaths } from "./paths.ts";
import type { DiarizeBackend, WhisperModel } from "./types.ts";

export type Device = "cpu" | "cuda";

export interface EstimateInputs {
  audioSeconds: number;
  model: WhisperModel;
  diarize: DiarizeBackend;
  /** "auto" or undefined ⇒ probe CUDA. */
  device?: Device | "auto";
  /** Whisper's --threads. 0/undefined ⇒ default (min(cores, 4)). */
  threads?: number;
}

export interface Estimate {
  device: Device;
  audioSeconds: number;
  modelLoadSeconds: number;
  transcribeLow: number;
  transcribeHigh: number;
  diarizeLow: number;
  diarizeHigh: number;
  totalLow: number;
  totalHigh: number;
}

/**
 * Real-time factor (transcribe seconds / audio seconds), rough ranges based
 * on published faster-whisper benchmarks. Treat as ballpark, not promise.
 */
const TRANSCRIBE_RTF: Record<string, { cpu: [number, number]; cuda: [number, number] }> = {
  tiny: { cpu: [0.03, 0.08], cuda: [0.005, 0.02] },
  base: { cpu: [0.06, 0.15], cuda: [0.01, 0.03] },
  small: { cpu: [0.15, 0.35], cuda: [0.015, 0.035] },
  medium: { cpu: [0.35, 0.8], cuda: [0.025, 0.06] },
  "large-v1": { cpu: [0.8, 2.0], cuda: [0.04, 0.1] },
  "large-v2": { cpu: [0.8, 2.0], cuda: [0.04, 0.1] },
  "large-v3": { cpu: [0.8, 2.0], cuda: [0.04, 0.1] },
  "large-v3-turbo": { cpu: [0.4, 1.0], cuda: [0.02, 0.05] },
};

const DIARIZE_RTF: Record<DiarizeBackend, [number, number]> = {
  reverb_v1: [0.05, 0.15],
  reverb_v2: [0.05, 0.15],
  "pyannote_v3.0": [0.08, 0.2],
  "pyannote_v3.1": [0.08, 0.2],
};

const MODEL_LOAD_SECONDS: Record<string, number> = {
  tiny: 2,
  base: 3,
  small: 5,
  medium: 10,
  "large-v1": 20,
  "large-v2": 20,
  "large-v3": 20,
  "large-v3-turbo": 15,
};

/** Probe whether nvidia-smi reports any GPU. Resolves false on any error. */
export function detectCuda(): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(
      "nvidia-smi",
      ["--query-gpu=name", "--format=csv,noheader"],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.on("error", () => {
      resolve(false);
    });
    child.on("close", (code) => {
      resolve(code === 0 && output.trim().length > 0);
    });
  });
}

export async function estimate(inputs: EstimateInputs): Promise<Estimate> {
  const device: Device =
    inputs.device === "cpu"
      ? "cpu"
      : inputs.device === "cuda"
        ? "cuda"
        : (await detectCuda())
          ? "cuda"
          : "cpu";

  const modelKey = String(inputs.model);
  const rtf = TRANSCRIBE_RTF[modelKey] ?? TRANSCRIBE_RTF["large-v3"]!;
  const [rtfLow, rtfHigh] = rtf[device];

  // Thread scaling on CPU: faster-whisper-xxl defaults to min(cores, 4) threads.
  // Capping below 4 roughly scales runtime linearly.
  let threadFactor = 1;
  if (device === "cpu" && inputs.threads && inputs.threads > 0 && inputs.threads < 4) {
    threadFactor = 4 / inputs.threads;
  }

  const transcribeLow = inputs.audioSeconds * rtfLow * threadFactor;
  const transcribeHigh = inputs.audioSeconds * rtfHigh * threadFactor;

  const [dLow, dHigh] = DIARIZE_RTF[inputs.diarize];
  const diarizeLow = inputs.audioSeconds * dLow;
  const diarizeHigh = inputs.audioSeconds * dHigh;

  const modelLoad = MODEL_LOAD_SECONDS[modelKey] ?? 15;

  return {
    device,
    audioSeconds: inputs.audioSeconds,
    modelLoadSeconds: modelLoad,
    transcribeLow,
    transcribeHigh,
    diarizeLow,
    diarizeHigh,
    totalLow: modelLoad + transcribeLow + diarizeLow,
    totalHigh: modelLoad + transcribeHigh + diarizeHigh,
  };
}

export function formatEstimate(e: Estimate): string {
  const lines = [
    `  Audio length:    ${formatTimestamp(e.audioSeconds)}`,
    `  Device:          ${e.device.toUpperCase()}`,
    `  Model load:      ~${formatTimestamp(e.modelLoadSeconds)}`,
    `  Transcription:   ${formatTimestamp(e.transcribeLow)} – ${formatTimestamp(e.transcribeHigh)}`,
    `  Diarization:     ${formatTimestamp(e.diarizeLow)} – ${formatTimestamp(e.diarizeHigh)}`,
    `  ─────`,
    `  Estimated total: ${formatTimestamp(e.totalLow)} – ${formatTimestamp(e.totalHigh)}`,
  ];
  return lines.join("\n");
}

/**
 * Probe the duration of an audio/video file by parsing ffmpeg's stderr.
 * Returns 0 if the duration line couldn't be parsed.
 */
export function probeDurationSeconds(filePath: string): Promise<number> {
  const { ffmpeg } = resolveToolPaths();
  return new Promise((resolve) => {
    const child = spawn(ffmpeg, ["-hide_banner", "-i", filePath], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", () => {
      resolve(0);
    });
    child.on("close", () => {
      // ffmpeg prints "Duration: HH:MM:SS.SS, ..." on stderr.
      const match = /Duration:\s+(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr);
      if (!match) {
        resolve(0);
        return;
      }
      const [, h, m, s] = match;
      resolve(Number(h) * 3600 + Number(m) * 60 + Number(s));
    });
  });
}
