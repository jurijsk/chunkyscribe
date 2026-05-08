#!/usr/bin/env node
import readline from "node:readline";
import { parseArgs } from "node:util";

import { transcribe } from "./index.ts";
import { NEW_PROJECT_DEFAULTS, pickOrCreateProject } from "./lib/interactive.ts";
import { resolveToolPaths } from "./lib/paths.ts";
import { checkTools, formatMissingReport } from "./lib/tools-check.ts";
import { formatInstallReport, installTools } from "./lib/tools-install.ts";
import type {
  ComputeType,
  Device,
  DiarizeBackend,
  TranscribeOptions,
  WhisperModel,
} from "./lib/types.ts";

const HELP = `\
chunkyscribe — transcribe a YouTube URL or local audio/video file with speaker separation

Usage:
  chunkyscribe <url-or-file-or-project> [options]

Positional: a YouTube URL, a local audio/video file, OR an existing
project name (a folder under projects/ with a project.yaml). When you
pass a project name, all options saved in project.yaml are reused —
you only need to pass flags you want to override.

Source/diarization:
  --model <name>           Whisper model (default: large-v3). First run downloads the model.
  --diarize <backend>      pyannote_v3.0 | pyannote_v3.1 | reverb_v1 | reverb_v2
                           (default: reverb_v2 — bundled, no internet needed).
  --language <code>        Force a language (e.g. "en"). Auto-detect when omitted.
  --num-speakers <n>       Hint when speaker count is known.
  --min-speakers <n>       Lower bound on speaker count.
  --max-speakers <n>       Upper bound on speaker count.
  --speaker-label <text>   Replace the "SPEAKER" prefix in outputs (e.g. "S").
  --project-name <name>    Override the auto-derived project folder name.
  --output-formats <csv>   Per-chunk + raw whisper formats. JSON is always
                           emitted. Default: txt. Add "srt" for subtitles.
                           Example: --output-formats txt,srt,vtt

Resource limits (use these to keep your machine responsive):
  --device <auto|cpu|cuda>          Force a transcription device. Default: auto.
  --threads <n>                     Cap CPU threads for transcription. Default:
                                    min(cores, 4). Set 1 or 2 to barely touch CPU.
  --compute-type <int8|float16|...> Quantization. "int8" is much faster on CPU
                                    with mild accuracy loss; "float16" is the
                                    GPU sweet spot.
  --diarize-device <auto|cpu|cuda>  Force a diarization device.

Chunked mode (resumable, good for slow CPUs):
  --chunked                Split audio into overlapping chunks and transcribe
                           one at a time, with on-disk state. Re-run the
                           same command to pick up where you left off.
  --chunk-seconds <n>      Chunk length. Default 60.
  --chunk-overlap <n>      Overlap seconds. Default 5.
  --chunks <one|all|N>     How many pending chunks to process this run.
                           Default: all.
  --diarize-mode <global|per-chunk>
                           Where diarization runs. "global" (default) runs
                           once on the full audio for stable speaker IDs.
                           "per-chunk" runs inside each chunk and reconciles
                           IDs from the overlap region — no upfront wait.

Other:
  --reset                  Delete existing transcripts (per-chunk JSONs and final
                           outputs) before transcribing. Keeps audio splits and
                           diarization. Useful when switching model.
  --download-only          Stop after downloading audio + showing the estimate.
                           Re-run without the flag (same URL) to transcribe;
                           yt-dlp skips the existing audio.
  --skip-estimate          Don't print the runtime estimate at the start.
  --setup                  Audit tools/ and (re-)install any missing third-party
                           binaries. Runs setup-only and exits without transcribing.
  --skip-tools-check       Skip the startup tools/ audit. Use if you've installed
                           binaries elsewhere on PATH or symlinked them.
  -h, --help               Show this help.
`;

interface CliArgs {
  help?: boolean;
  model?: string;
  diarize?: string;
  language?: string;
  "num-speakers"?: string;
  "min-speakers"?: string;
  "max-speakers"?: string;
  "speaker-label"?: string;
  "project-name"?: string;
  device?: string;
  threads?: string;
  "compute-type"?: string;
  "diarize-device"?: string;
  "skip-estimate"?: boolean;
  "download-only"?: boolean;
  chunked?: boolean;
  "chunk-seconds"?: string;
  "chunk-overlap"?: string;
  chunks?: string;
  "diarize-mode"?: string;
  setup?: boolean;
  "skip-tools-check"?: boolean;
  reset?: boolean;
  "output-formats"?: string;
}

function parseIntOrUndefined(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n)) {
    throw new Error(`Expected an integer, got "${value}"`);
  }
  return n;
}

function parseChunksFlag(value: string | undefined): "all" | number | undefined {
  if (value === undefined) return undefined;
  if (value === "all") return "all";
  if (value === "one") return 1;
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n) || n < 1) {
    throw new Error(`--chunks must be one | all | <positive int>, got "${value}"`);
  }
  return n;
}

function parseDiarizeMode(value: string | undefined): "global" | "per-chunk" | undefined {
  if (value === undefined) return undefined;
  if (value !== "global" && value !== "per-chunk") {
    throw new Error(`--diarize-mode must be global | per-chunk, got "${value}"`);
  }
  return value;
}

function parseOutputFormats(
  value: string | undefined,
): ReadonlyArray<"json" | "srt" | "txt" | "vtt" | "tsv" | "lrc"> | undefined {
  if (value === undefined) return undefined;
  const allowed = new Set(["json", "srt", "txt", "vtt", "tsv", "lrc"]);
  const parts = value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const p of parts) {
    if (!allowed.has(p)) {
      throw new Error(`Invalid output format "${p}". Allowed: json, srt, txt, vtt, tsv, lrc.`);
    }
  }
  return parts as ReadonlyArray<"json" | "srt" | "txt" | "vtt" | "tsv" | "lrc">;
}

function parseDevice(value: string | undefined): Device | undefined {
  if (value === undefined) return undefined;
  if (value !== "auto" && value !== "cpu" && value !== "cuda") {
    throw new Error(`Invalid device "${value}". Use auto | cpu | cuda.`);
  }
  return value;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      model: { type: "string" },
      diarize: { type: "string" },
      language: { type: "string" },
      "num-speakers": { type: "string" },
      "min-speakers": { type: "string" },
      "max-speakers": { type: "string" },
      "speaker-label": { type: "string" },
      "project-name": { type: "string" },
      device: { type: "string" },
      threads: { type: "string" },
      "compute-type": { type: "string" },
      "diarize-device": { type: "string" },
      "skip-estimate": { type: "boolean" },
      "download-only": { type: "boolean" },
      chunked: { type: "boolean" },
      "chunk-seconds": { type: "string" },
      "chunk-overlap": { type: "string" },
      chunks: { type: "string" },
      "diarize-mode": { type: "string" },
      reset: { type: "boolean" },
      "output-formats": { type: "string" },
      setup: { type: "boolean" },
      "skip-tools-check": { type: "boolean" },
    },
  });
  const args = values as CliArgs;

  if (args.help) {
    process.stdout.write(HELP);
    process.exit(0);
  }

  // Setup-only path: audit + install + exit.
  if (args.setup === true) {
    await runSetupFlow({ assumeYes: true });
    process.exit(0);
  }

  // Pre-run audit. If anything is missing, ask the user before doing
  // anything else (no point downloading audio if whisper isn't installed).
  if (args["skip-tools-check"] !== true) {
    const audit = checkTools();
    if (audit.missing.length > 0) {
      process.stdout.write(`\n${formatMissingReport(audit)}\n`);
      const proceed = await promptYesNo("Install the missing tools now?", true);
      if (!proceed) {
        process.stderr.write(
          "Aborting. Run `chunkyscribe --setup` later, or `--skip-tools-check` if you've installed them elsewhere.\n",
        );
        process.exit(1);
      }
      const ok = await runSetupFlow({ assumeYes: true });
      if (!ok) {
        process.stderr.write(
          "\nSome tools are still missing. Re-run after completing the manual steps above.\n",
        );
        process.exit(1);
      }
    }
  }
  let interactiveDefaults: Partial<TranscribeOptions> | undefined;
  let interactiveProjectName: string | undefined;
  if (positionals.length === 0) {
    const tools = resolveToolPaths();
    const picked = await pickOrCreateProject(tools.projectsDir);
    positionals.push(picked.input);
    if (picked.applyDefaults) interactiveDefaults = NEW_PROJECT_DEFAULTS;
    interactiveProjectName = picked.projectName;
  }

  if (positionals.length > 1) {
    process.stderr.write(
      `Expected exactly one input (URL or file path), got ${positionals.length}.\n\n${HELP}`,
    );
    process.exit(1);
  }

  const input = positionals[0]!;
  const options: TranscribeOptions = {
    input,
    model: args.model as WhisperModel | undefined,
    diarize: args.diarize as DiarizeBackend | undefined,
    language: args.language,
    numSpeakers: parseIntOrUndefined(args["num-speakers"]),
    minSpeakers: parseIntOrUndefined(args["min-speakers"]),
    maxSpeakers: parseIntOrUndefined(args["max-speakers"]),
    speakerLabel: args["speaker-label"],
    projectName: args["project-name"],
    device: parseDevice(args.device),
    threads: parseIntOrUndefined(args.threads),
    computeType: args["compute-type"] as ComputeType | undefined,
    diarizeDevice: parseDevice(args["diarize-device"]),
    skipEstimate: args["skip-estimate"] === true,
    downloadOnly: args["download-only"] === true,
    chunked: args.chunked,
    chunkSeconds: parseIntOrUndefined(args["chunk-seconds"]),
    chunkOverlap: parseIntOrUndefined(args["chunk-overlap"]),
    chunksThisRun: parseChunksFlag(args.chunks),
    diarizeMode: parseDiarizeMode(args["diarize-mode"]),
    reset: args.reset === true,
    outputFormats: parseOutputFormats(args["output-formats"]),
  };
  // Apply interactive-mode defaults under any explicit CLI args.
  if (interactiveDefaults) {
    options.model ??= interactiveDefaults.model;
    options.threads ??= interactiveDefaults.threads;
    options.computeType ??= interactiveDefaults.computeType;
    options.chunked ??= interactiveDefaults.chunked;
    options.chunkSeconds ??= interactiveDefaults.chunkSeconds;
    options.chunkOverlap ??= interactiveDefaults.chunkOverlap;
    options.diarizeMode ??= interactiveDefaults.diarizeMode;
    options.outputFormats ??= interactiveDefaults.outputFormats;
  }
  if (interactiveProjectName) {
    options.projectName ??= interactiveProjectName;
  }

  process.stdout.write(`> Transcribing: ${input}\n`);
  const result = await transcribe(options);

  process.stdout.write("\n");
  if (result.transcribed) {
    process.stdout.write("Done.\n");
    process.stdout.write(`  Project dir : ${result.projectDir}\n`);
    process.stdout.write(`  Audio       : ${result.audioPath}\n`);
    process.stdout.write(`  Transcript  : ${result.txtPath ?? "(skipped)"}\n`);
    process.stdout.write(`  Markdown    : ${result.mdPath ?? "(skipped)"}\n`);
    process.stdout.write(`  Raw JSON    : ${result.jsonPath ?? "(skipped)"}\n`);
  } else {
    process.stdout.write("Audio downloaded. Whisper not run (--download-only).\n");
    process.stdout.write(`  Project dir : ${result.projectDir}\n`);
    process.stdout.write(`  Audio       : ${result.audioPath}\n`);
    process.stdout.write("\nTo transcribe, re-run the same command without --download-only.\n");
  }
}

/**
 * Run the audit + install + retry-audit cycle. Returns `true` when every
 * required tool is present after the cycle, `false` when something still
 * needs manual action. Always reports per-tool outcomes to stdout.
 */
async function runSetupFlow(opts: { assumeYes: boolean }): Promise<boolean> {
  void opts;
  const audit = checkTools();
  if (audit.missing.length === 0) {
    process.stdout.write(`\nAll required tools are present in ${audit.toolsDir}.\n`);
    return true;
  }
  process.stdout.write(`\n${formatMissingReport(audit)}\n`);
  process.stdout.write(`Starting setup. Tools dir: ${audit.toolsDir}\n`);
  const results = await installTools(audit.missing);
  process.stdout.write(`\n${formatInstallReport(results)}\n`);

  // Re-audit so we don't claim success on a half-finished install.
  const post = checkTools();
  if (post.missing.length === 0) {
    process.stdout.write(`\n✔ All required tools are now installed.\n`);
    return true;
  }
  process.stdout.write(
    `\n${post.missing.length} tool(s) still missing after this run — see instructions above.\n`,
  );
  return false;
}

/**
 * Minimal y/n prompt. Defaults to `defaultYes` on empty input. Reads from
 * stdin via `readline`, mirrors the style of lib/interactive.ts.
 */
function promptYesNo(question: string, defaultYes: boolean): Promise<boolean> {
  const suffix = defaultYes ? "[Y/n]" : "[y/N]";
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(`${question} ${suffix} `, (answer) => {
      rl.close();
      const trimmed = answer.trim().toLowerCase();
      if (trimmed === "") return resolve(defaultYes);
      resolve(trimmed === "y" || trimmed === "yes");
    });
  });
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`\nError: ${message}\n`);
  process.exit(1);
});
