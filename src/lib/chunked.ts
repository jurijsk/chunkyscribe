import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { type ChunkPlan, ensureChunksDir, extractChunk, planChunks } from "./audio-split.ts";
import {
  findExistingDiarizeFile,
  runDiarizeOnly,
  readDiarizeFile,
  type SpeakerTurn,
} from "./diarize-only.ts";
import { probeDurationSeconds } from "./estimate.ts";
import { formatMarkdown, formatSpeakerTxt, formatTimestamp } from "./format.ts";
import type { SpeakersMeta } from "./project-meta.ts";
import { type ChunkInput, stitchChunks } from "./stitch.ts";
import { applySpeakers } from "./speaker-map.ts";
import {
  applyReconciliation,
  reconcileSpeakers,
  type ReconcileChunk,
} from "./speaker-reconcile.ts";
import type { DiarizeBackend, TranscribeOptions, TranscriptJson } from "./types.ts";
import { runWhisper } from "./whisper.ts";

export interface ChunkedRunArgs {
  audioPath: string;
  projectDir: string;
  options: TranscribeOptions;
  /** Existing canonical-label → display-name map from project.yaml. Substituted
   *  into the .txt and .md outputs. Caller is responsible for merging the
   *  canonicals returned in the result back into project.yaml. */
  speakers?: SpeakersMeta;
}

export interface ChunkedRunResult {
  /** True when every chunk has been transcribed and the stitch step ran. */
  complete: boolean;
  totalChunks: number;
  processedThisRun: number;
  pendingAfterRun: number;
  /** Language detected from the first available chunk JSON (for caching). */
  detectedLanguage?: string;
  /** Canonical speaker labels seen in the final stitched transcript. Useful
   *  for auto-populating the project.yaml speakers map with placeholders. */
  canonicalSpeakers?: ReadonlyArray<string>;
  /** Set only when `complete` is true. */
  finalJsonPath?: string;
  finalTxtPath?: string;
  finalMdPath?: string;
}

/**
 * Chunked, resumable transcription. Splits the source audio into overlapping
 * chunks under `projectDir/temp/chunks/`, runs --diarize_only once on the full
 * audio, then transcribes pending chunks individually. After the last chunk,
 * stitches everything into a single JSON, applies speakers from the global
 * diarization, and writes the final speaker-labeled .txt and .md.
 */
export async function runChunked(args: ChunkedRunArgs): Promise<ChunkedRunResult> {
  const { audioPath, projectDir, options, speakers } = args;
  const chunkSeconds = options.chunkSeconds ?? 60;
  const chunkOverlap = options.chunkOverlap ?? 5;
  const chunksThisRun = options.chunksThisRun ?? "all";
  const model = options.model ?? "large-v3";
  const diarizeBackend: DiarizeBackend = options.diarize ?? "reverb_v2";
  const diarizeMode = options.diarizeMode ?? "global";

  const tempDir = path.join(projectDir, "temp");
  await mkdir(tempDir, { recursive: true });
  const chunksDir = await ensureChunksDir(projectDir);

  const duration = await probeDurationSeconds(audioPath);
  if (duration <= 0) {
    throw new Error(`Could not probe audio duration for ${audioPath}`);
  }

  const ext = path.extname(audioPath).slice(1) || "m4a";
  const plans = planChunks({
    audioDurationSeconds: duration,
    chunkSeconds,
    chunkOverlap,
    chunksDir,
    extension: ext,
  });
  process.stdout.write(
    `\n=== Step 1/4: Splitting audio ===\nPlan: ${plans.length} chunk(s) of ${chunkSeconds}s with ${chunkOverlap}s overlap (audio = ${formatTimestamp(duration)}).\n`,
  );

  // Step 1 — split (idempotent).
  for (const plan of plans) {
    if (!existsSync(plan.audioPath)) {
      process.stdout.write(
        `  Splitting chunk ${formatChunkLabel(plan, plans.length)} [${formatTimestamp(plan.start)}–${formatTimestamp(plan.end)}]\n`,
      );
      await extractChunk(plan, audioPath);
    }
  }

  let turns: SpeakerTurn[] = [];
  if (diarizeMode === "global") {
    process.stdout.write("\n=== Step 2/4: Global diarization ===\n");
    const diarizePath = await ensureGlobalDiarization({
      audioPath,
      tempDir,
      backend: diarizeBackend,
      options,
    });
    turns = await readDiarizeFile(diarizePath);
    process.stdout.write(
      `  Diarization: ${turns.length} speaker turns covering ${new Set(turns.map((t) => t.speaker)).size} speaker(s).\n`,
    );
  } else {
    process.stdout.write(
      "\n=== Step 2/4: Per-chunk diarization ===\n  Skipping the upfront global pass — diarization runs inside each chunk\n  and labels are reconciled across chunks via the overlap region.\n",
    );
  }

  // Step 3 — transcribe pending chunks (limited by chunksThisRun).
  // If a previous run left some chunks transcribed, write a partial transcript
  // so the user has something to look at immediately on resume.
  const audioBaseEarly = path.basename(audioPath, path.extname(audioPath));
  const alreadyDone = plans.filter((p) => existsSync(jsonPathForChunk(p))).length;
  if (alreadyDone > 0) {
    process.stdout.write(
      `\n  Found ${alreadyDone}/${plans.length} chunk(s) already transcribed — writing partial transcript.\n`,
    );
    await buildAndWriteStitchedOutputs({
      plans,
      projectDir,
      audioBaseName: audioBaseEarly,
      diarizeMode,
      turns,
      diarizeBackend,
      model,
      numSpeakers: options.numSpeakers,
      speakers,
      partial: true,
    });
  }

  const pendingPlans = plans.filter((p) => !existsSync(jsonPathForChunk(p)));
  const toProcess =
    chunksThisRun === "all" ? pendingPlans : pendingPlans.slice(0, Math.max(0, chunksThisRun));

  process.stdout.write(
    `\n=== Step 3/4: Transcribing chunks ===\n  Pending: ${pendingPlans.length}/${plans.length}. Processing this run: ${toProcess.length}.\n\n`,
  );

  let effectiveLanguage = options.language;
  if (!effectiveLanguage && plans.length > 0) {
    const cachedLang = await tryReadChunkLanguage(jsonPathForChunk(plans[0]!));
    if (cachedLang) {
      process.stdout.write(`  Reusing language "${cachedLang}" cached from a previous chunk.\n`);
      effectiveLanguage = cachedLang;
    }
  }

  let processedThisRun = 0;
  const chunkStartedAt = Date.now();
  let lastPartial: BuildAndWriteResult | undefined;
  for (const plan of toProcess) {
    const label = formatChunkLabel(plan, plans.length);
    process.stdout.write(`> Transcribing chunk ${label}…\n`);
    const before = Date.now();
    // NOTE: --prefix priming was tried earlier but caused Whisper to
    // hallucinate chunk N+1's leading segments (continuing the prefix
    // narrative instead of transcribing audio). Disabled.
    // Per-chunk diarize: never pass --num_speakers. The diarizer is forced to
    // find that many clusters even when only one person speaks in the chunk,
    // so a single-speaker intro gets fake-split into two speakers (the chunk-1
    // bug). Pass numSpeakers as a soft ceiling via --max_speakers instead;
    // reconcileSpeakers enforces the exact total across chunks via its own
    // numSpeakers cap. For global mode this whisper call has diarize="off"
    // anyway — diarization runs separately in runDiarizeOnly with the exact
    // count, where the full audio gives the diarizer enough data.
    const perChunkMaxSpeakers =
      diarizeMode === "per-chunk" ? (options.maxSpeakers ?? options.numSpeakers) : undefined;
    await runWhisper({
      audioPath: plan.audioPath,
      outputDir: chunksDir,
      model,
      diarize: diarizeMode === "per-chunk" ? diarizeBackend : "off",
      language: effectiveLanguage,
      device: options.device,
      threads: options.threads,
      computeType: options.computeType,
      minSpeakers: diarizeMode === "per-chunk" ? options.minSpeakers : undefined,
      maxSpeakers: perChunkMaxSpeakers,
      outputFormats: options.outputFormats,
    });
    processedThisRun += 1;
    if (!effectiveLanguage) {
      const detected = await tryReadChunkLanguage(jsonPathForChunk(plan));
      if (detected) {
        effectiveLanguage = detected;
        process.stdout.write(
          `  Language detected: "${detected}". Will skip auto-detect on remaining chunks.\n`,
        );
      }
    }
    const took = (Date.now() - before) / 1000;
    const elapsed = (Date.now() - chunkStartedAt) / 1000;
    const remaining = pendingPlans.length - processedThisRun;
    const avgPerChunk = elapsed / processedThisRun;
    const etaSec = remaining * avgPerChunk;
    process.stdout.write(
      `  done in ${formatTimestamp(took)} — ${processedThisRun}/${pendingPlans.length} of pending, ETA ~${formatTimestamp(etaSec)} remaining\n`,
    );
    try {
      lastPartial = await buildAndWriteStitchedOutputs({
        plans,
        projectDir,
        audioBaseName: audioBaseEarly,
        diarizeMode,
        turns,
        diarizeBackend,
        model,
        numSpeakers: options.numSpeakers,
        speakers,
        partial: true,
      });
      process.stdout.write(
        `  Partial transcript updated: ${path.basename(lastPartial.mdPath)} (${lastPartial.chunkCount}/${plans.length} chunks)\n\n`,
      );
    } catch (err) {
      process.stdout.write(
        `  (couldn't update partial transcript: ${err instanceof Error ? err.message : String(err)})\n\n`,
      );
    }
  }

  const stillPending = pendingPlans.length - processedThisRun;
  if (stillPending > 0) {
    return {
      complete: false,
      totalChunks: plans.length,
      processedThisRun,
      pendingAfterRun: stillPending,
      detectedLanguage: effectiveLanguage,
      canonicalSpeakers: lastPartial?.canonicalSpeakers,
    };
  }

  // Stitch + apply speakers + write final outputs.
  process.stdout.write(`\n=== Step 4/4: Stitching ${plans.length} chunks ===\n`);
  const inputs: ChunkInput[] = await Promise.all(
    plans.map(async (p) => ({
      index: p.index,
      globalStart: p.start,
      globalEnd: p.end,
      json: JSON.parse(await readFile(jsonPathForChunk(p), "utf8")) as TranscriptJson,
    })),
  );
  let chunksForStitch = inputs;
  if (diarizeMode === "per-chunk") {
    const reconcileInputs: ReconcileChunk[] = inputs.map((c) => ({
      index: c.index,
      globalStart: c.globalStart,
      globalEnd: c.globalEnd,
      segments: c.json.segments,
    }));
    const reconcile = reconcileSpeakers(reconcileInputs, {
      numSpeakers: options.numSpeakers,
    });
    process.stdout.write(
      `  Reconciled ${reconcile.canonicalCount} canonical speaker(s) across ${inputs.length} chunks.\n`,
    );
    chunksForStitch = inputs.map((c) => ({
      ...c,
      json: {
        ...c.json,
        segments: applyReconciliation(c.json.segments, c.index, reconcile.mapping),
      },
    }));
  }
  const stitched = stitchChunks(chunksForStitch);
  const final = diarizeMode === "global" ? applySpeakers(stitched, turns) : stitched;

  const audioBase = path.basename(audioPath, path.extname(audioPath));
  const finalJsonPath = path.join(projectDir, `${audioBase}.json`);
  const finalTxtPath = path.join(projectDir, `${audioBase}.speakers.txt`);
  const finalMdPath = path.join(projectDir, `${audioBase}.speakers.md`);

  await writeFile(finalJsonPath, JSON.stringify(final, null, 2), "utf8");
  await writeFile(finalTxtPath, formatSpeakerTxt(final, speakers), "utf8");
  await writeFile(
    finalMdPath,
    formatMarkdown(final, { title: audioBase, model, diarize: diarizeBackend, speakers }),
    "utf8",
  );

  return {
    complete: true,
    totalChunks: plans.length,
    processedThisRun,
    pendingAfterRun: 0,
    detectedLanguage: effectiveLanguage,
    canonicalSpeakers: collectCanonicalSpeakers(final.segments),
    finalJsonPath,
    finalTxtPath,
    finalMdPath,
  };
}

function collectCanonicalSpeakers(segments: TranscriptJson["segments"]): ReadonlyArray<string> {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of segments) {
    if (!s.speaker) continue;
    if (seen.has(s.speaker)) continue;
    seen.add(s.speaker);
    out.push(s.speaker);
  }
  return out.sort();
}

interface EnsureGlobalDiarizationArgs {
  audioPath: string;
  tempDir: string;
  backend: DiarizeBackend;
  options: TranscribeOptions;
}

async function ensureGlobalDiarization(args: EnsureGlobalDiarizationArgs): Promise<string> {
  const base = path.basename(args.audioPath, path.extname(args.audioPath));
  const existing = await findExistingDiarizeFile(args.tempDir, base);
  if (existing) {
    process.stdout.write(`  Reusing diarization from a previous run: ${path.basename(existing)}\n`);
    return existing;
  }
  process.stdout.write(
    "\n  Running global diarization on the full audio. This is a ONE-TIME step\n" +
      "  needed for speaker IDs to stay consistent across chunks. Expect roughly\n" +
      "  5-15% of the audio length on CPU. The progress bar comes from\n" +
      "  faster-whisper-xxl below — if it looks frozen, give it a minute…\n\n",
  );
  const found = await runDiarizeOnly({
    audioPath: args.audioPath,
    outputDir: args.tempDir,
    backend: args.backend,
    device: args.options.diarizeDevice,
    numSpeakers: args.options.numSpeakers,
    minSpeakers: args.options.minSpeakers,
    maxSpeakers: args.options.maxSpeakers,
    speakerLabel: args.options.speakerLabel,
  });
  process.stdout.write(`  Diarization output saved: ${path.basename(found)}\n`);
  return found;
}

function jsonPathForChunk(plan: ChunkPlan): string {
  return plan.audioPath.replace(/\.[^.]+$/, ".json");
}

function formatChunkLabel(plan: ChunkPlan, total: number): string {
  return `${String(plan.index).padStart(String(total).length, "0")}/${total}`;
}

/** Read an existing chunk JSON and extract its detected language, if any. */
async function tryReadChunkLanguage(jsonPath: string): Promise<string | undefined> {
  if (!existsSync(jsonPath)) return undefined;
  try {
    const j = JSON.parse(await readFile(jsonPath, "utf8")) as TranscriptJson;
    return typeof j.language === "string" && j.language.length > 0 ? j.language : undefined;
  } catch {
    return undefined;
  }
}

interface BuildAndWriteArgs {
  plans: ChunkPlan[];
  projectDir: string;
  audioBaseName: string;
  diarizeMode: "global" | "per-chunk";
  turns: SpeakerTurn[];
  diarizeBackend: DiarizeBackend;
  model: string;
  /** Known total speaker count (caps reconciliation in per-chunk mode). */
  numSpeakers?: number;
  /** Display-name map for substitution in .txt and .md. */
  speakers?: SpeakersMeta;
  /** false = write final .transcript.{json,txt,md} and clean up any in-progress
   *  files. true = write .transcript.in-progress.{json,txt,md} as a preview. */
  partial: boolean;
}

interface BuildAndWriteResult {
  /** Number of per-chunk JSONs found and merged. */
  chunkCount: number;
  /** Canonical speaker labels in the merged output. */
  canonicalSpeakers: ReadonlyArray<string>;
  jsonPath?: string;
  txtPath: string;
  mdPath: string;
}

/**
 * Read all available per-chunk JSONs, stitch them, apply speaker reconciliation,
 * and write transcript outputs. When `partial` is true, the files use the
 * `.in-progress` suffix and the metadata header reports progress; when false,
 * the final `.transcript.{json,txt,md}` are written and any partial files from
 * earlier in the run are deleted.
 *
 * Idempotent: safe to call multiple times during a chunked run.
 */
async function buildAndWriteStitchedOutputs(args: BuildAndWriteArgs): Promise<BuildAndWriteResult> {
  const inputs: ChunkInput[] = [];
  for (const p of args.plans) {
    const jsonPath = jsonPathForChunk(p);
    if (!existsSync(jsonPath)) continue;
    try {
      inputs.push({
        index: p.index,
        globalStart: p.start,
        globalEnd: p.end,
        json: JSON.parse(await readFile(jsonPath, "utf8")) as TranscriptJson,
      });
    } catch {
      // Mid-write JSON: skip this round.
    }
  }

  let chunksForStitch = inputs;
  if (args.diarizeMode === "per-chunk" && inputs.length > 0) {
    const reconcileInputs: ReconcileChunk[] = inputs.map((c) => ({
      index: c.index,
      globalStart: c.globalStart,
      globalEnd: c.globalEnd,
      segments: c.json.segments,
    }));
    const reconcile = reconcileSpeakers(reconcileInputs, {
      numSpeakers: args.numSpeakers,
    });
    chunksForStitch = inputs.map((c) => ({
      ...c,
      json: {
        ...c.json,
        segments: applyReconciliation(c.json.segments, c.index, reconcile.mapping),
      },
    }));
  }

  const stitched = stitchChunks(chunksForStitch);
  const finalJson = args.diarizeMode === "global" ? applySpeakers(stitched, args.turns) : stitched;

  const suffix = args.partial ? "transcript.in-progress" : "transcript";
  const jsonPath = path.join(args.projectDir, `${args.audioBaseName}.${suffix}.json`);
  const txtPath = path.join(args.projectDir, `${args.audioBaseName}.${suffix}.txt`);
  const mdPath = path.join(args.projectDir, `${args.audioBaseName}.${suffix}.md`);

  await writeFile(jsonPath, JSON.stringify(finalJson, null, 2), "utf8");
  await writeFile(txtPath, formatSpeakerTxt(finalJson, args.speakers), "utf8");
  await writeFile(
    mdPath,
    formatMarkdown(finalJson, {
      title: args.audioBaseName,
      model: args.model,
      diarize: args.diarizeBackend,
      chunksDone: inputs.length,
      chunksTotal: args.plans.length,
      speakers: args.speakers,
    }),
    "utf8",
  );

  if (!args.partial) {
    for (const ext of ["json", "txt", "md"] as const) {
      const partialPath = path.join(
        args.projectDir,
        `${args.audioBaseName}.transcript.in-progress.${ext}`,
      );
      if (existsSync(partialPath)) {
        try {
          await rm(partialPath);
        } catch {
          /* ignore */
        }
      }
    }
  }

  return {
    chunkCount: inputs.length,
    canonicalSpeakers: collectCanonicalSpeakers(finalJson.segments),
    jsonPath,
    txtPath,
    mdPath,
  };
}
