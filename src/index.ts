import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { estimate as runEstimate, formatEstimate, probeDurationSeconds } from "./lib/estimate.ts";
import { runChunked } from "./lib/chunked.ts";
import { formatMarkdown, formatSpeakerTxt, formatTimestamp, groupBySpeaker } from "./lib/format.ts";
import { resolveToolPaths } from "./lib/paths.ts";
import { ensureProjectDir, isUrl } from "./lib/project.ts";
import { mergeWithSavedOptions, resolveInput } from "./lib/resolve-input.ts";
import { resetTranscripts } from "./lib/reset.ts";
import {
  type ProjectMeta,
  type RunOptionsMeta,
  type SourceMeta,
  type SpeakersMeta,
  loadProjectMeta,
  mergeSpeakers,
  relativizeForMeta,
  writeProjectMeta,
} from "./lib/project-meta.ts";
import type { TranscribeOptions, TranscribeResult, TranscriptJson } from "./lib/types.ts";
import { runWhisper } from "./lib/whisper.ts";
import { downloadAudio, fetchMetadata, type YouTubeMetadata } from "./lib/youtube.ts";

export type {
  ComputeType,
  Device,
  DiarizeBackend,
  ResourceLimits,
  TranscribeOptions,
  TranscribeResult,
  TranscriptJson,
  TranscriptSegment,
  WhisperModel,
} from "./lib/types.ts";

export {
  formatMarkdown,
  formatSpeakerTxt,
  formatTimestamp,
  groupBySpeaker,
  type SpeakerTurn,
} from "./lib/format.ts";

export {
  PROJECT_YAML_FILENAME,
  type ProjectMeta,
  type RunOptionsMeta,
  type SourceMeta,
  type SpeakersMeta,
  loadProjectMeta,
  mergeSpeakers,
  parseProjectYaml,
  renderProjectYaml,
} from "./lib/project-meta.ts";

export { mergeWithSavedOptions, resolveInput, type ResolvedInput } from "./lib/resolve-input.ts";

export {
  detectCuda,
  type Estimate,
  estimate,
  formatEstimate,
  probeDurationSeconds,
} from "./lib/estimate.ts";

/**
 * End-to-end pipeline: take a YouTube URL or local file path, produce a
 * speaker-labeled .txt and .md inside a project folder under `projects/`.
 *
 * Side-effects (in order):
 *   1. Fetch URL metadata (title/duration) or treat the input as a file path.
 *   2. Create projects/<slug>/ and write a project.yaml stub with source info.
 *   3. Download audio (URL flow). For file flow, audioPath is used as-is.
 *   4. Probe the audio duration (ffmpeg) and print a runtime estimate.
 *   5. If options.downloadOnly: update project.yaml and bail before whisper.
 *   6. Run faster-whisper-xxl with diarization.
 *   7. Post-process the JSON into speaker-labeled .txt + .md.
 *   8. Update project.yaml with output paths and detected speaker count.
 */
export async function transcribe(cliOptions: TranscribeOptions): Promise<TranscribeResult> {
  const tools = resolveToolPaths();

  // Resolve the positional. Could be a URL, file path, or project name.
  const resolved = await resolveInput(cliOptions.input, tools.projectsDir);
  // Merge any saved options from the project.yaml. CLI args win.
  let options: TranscribeOptions = mergeWithSavedOptions(
    { ...cliOptions, input: resolved.input },
    resolved.projectMeta?.options,
  );
  if (resolved.projectMeta) {
    process.stdout.write(
      `> Resuming project: ${resolved.projectDir ?? "(derived)"} ` +
        `[loaded options from project.yaml]\n`,
    );
  }

  const model = options.model ?? "large-v3";
  const diarize = options.diarize ?? "reverb_v2";
  const createdAt = new Date().toISOString();

  const buildOptionsSnapshot = (language?: string): RunOptionsMeta => ({
    pipeline: {
      projectName: options.projectName,
      chunked: options.chunked,
      chunkSeconds: options.chunkSeconds,
      chunkOverlap: options.chunkOverlap,
      diarizeMode: options.diarizeMode,
      outputFormats: options.outputFormats,
    },
    whisper: {
      model,
      diarize,
      language: language ?? options.language,
      numSpeakers: options.numSpeakers,
      minSpeakers: options.minSpeakers,
      maxSpeakers: options.maxSpeakers,
      speakerLabel: options.speakerLabel,
      device: options.device,
      threads: options.threads,
      computeType: options.computeType,
      diarizeDevice: options.diarizeDevice,
    },
  });

  let audioPath: string;
  let projectDir: string;
  let metadata: YouTubeMetadata | undefined;
  let source: SourceMeta;

  // Speakers map carried across all writeProjectMeta calls in this run so
  // hand-edits in project.yaml (e.g. SPEAKER_00 → "Wes") survive resume.
  let preservedSpeakers: SpeakersMeta | undefined;

  if (isUrl(options.input)) {
    metadata = await fetchMetadata(options.input);
    const projectName = options.projectName ?? metadata.title;
    projectDir = await ensureProjectDir(tools.projectsDir, projectName);
    // If a project.yaml exists in this folder we haven't loaded yet, merge now.
    if (!resolved.projectMeta) {
      const meta = await loadProjectMeta(projectDir);
      if (meta?.options) {
        options = mergeWithSavedOptions(options, meta.options);
        process.stdout.write(`> Loaded saved options from ${projectDir}\n`);
      }
      preservedSpeakers = meta?.speakers;
    } else {
      preservedSpeakers = resolved.projectMeta.speakers;
    }
    source = {
      url: metadata.webpageUrl,
      title: metadata.title,
      duration: metadata.duration !== undefined ? formatTimestamp(metadata.duration) : undefined,
    };
    await writeProjectMeta(projectDir, {
      createdAt,
      source,
      speakers: preservedSpeakers,
      options: buildOptionsSnapshot(),
    });
    // Check whether a downloaded audio file is already in the project dir,
    // so we can either say "reusing existing audio" or "downloading…".
    const { readdir } = await import("node:fs/promises");
    const existingMedia = (await readdir(projectDir))
      .filter((n) => /\.(m4a|mp3|webm|opus|wav|aac)$/i.test(n))
      .map((n) => path.join(projectDir, n));
    if (existingMedia.length > 0) {
      process.stdout.write(`> Reusing existing audio: ${path.basename(existingMedia[0]!)}\n`);
    } else {
      process.stdout.write(
        `> Downloading audio for "${metadata.title}" (${metadata.duration ? Math.round(metadata.duration / 60) : "?"} min)...\n`,
      );
    }
    const result = await downloadAudio(options.input, projectDir);
    audioPath = result.audioPath;
  } else {
    audioPath = path.resolve(options.input);
    const baseName = path.basename(audioPath, path.extname(audioPath));
    const projectName = options.projectName ?? baseName;
    projectDir = await ensureProjectDir(tools.projectsDir, projectName);
    if (!resolved.projectMeta) {
      const meta = await loadProjectMeta(projectDir);
      if (meta?.options) {
        options = mergeWithSavedOptions(options, meta.options);
        process.stdout.write(`> Loaded saved options from ${projectDir}\n`);
      }
      preservedSpeakers = meta?.speakers;
    } else {
      preservedSpeakers = resolved.projectMeta.speakers;
    }
    source = {
      path: audioPath,
      title: baseName,
    };
    await writeProjectMeta(projectDir, {
      createdAt,
      source,
      speakers: preservedSpeakers,
      options: buildOptionsSnapshot(),
    });
  }

  if (options.reset) {
    const audioBaseName = path.basename(audioPath, path.extname(audioPath));
    const r = await resetTranscripts(projectDir, audioBaseName);
    process.stdout.write(
      `> --reset: deleted ${r.deletedFiles.length} transcript file(s); audio splits and diarization preserved.\n`,
    );
  }

  // Probe the on-disk audio for an authoritative duration. Falls back to
  // metadata.duration for URLs if probing fails for any reason.
  const probedDuration = await probeDurationSeconds(audioPath);
  const durationSeconds = probedDuration > 0 ? probedDuration : (metadata?.duration ?? 0);

  if (!options.skipEstimate && durationSeconds > 0) {
    const est = await runEstimate({
      audioSeconds: durationSeconds,
      model,
      diarize,
      device: options.device,
      threads: options.threads,
    });
    process.stdout.write("\nRuntime estimate (rough — your hardware may vary):\n");
    process.stdout.write(`${formatEstimate(est)}\n\n`);
  }

  if (options.downloadOnly) {
    await writeProjectMeta(projectDir, {
      createdAt,
      source,
      speakers: preservedSpeakers,
      options: buildOptionsSnapshot(),
      outputs: { audio: relativizeForMeta(projectDir, audioPath) },
    });
    return {
      projectDir,
      audioPath,
      transcribed: false,
      sourceUrl: metadata?.webpageUrl,
    };
  }

  if (options.chunked) {
    const chunkedResult = await runChunked({
      audioPath,
      projectDir,
      options,
      speakers: preservedSpeakers,
    });
    const mergedSpeakers = chunkedResult.canonicalSpeakers
      ? mergeSpeakers(preservedSpeakers, chunkedResult.canonicalSpeakers)
      : preservedSpeakers;
    if (!chunkedResult.complete) {
      // More chunks pending — bail without stitching.
      await writeProjectMeta(projectDir, {
        createdAt,
        source,
        speakers: mergedSpeakers,
        options: buildOptionsSnapshot(chunkedResult.detectedLanguage),
        outputs: { audio: relativizeForMeta(projectDir, audioPath) },
      });
      process.stdout.write(
        `\n${chunkedResult.processedThisRun} chunk(s) done this run, ${chunkedResult.pendingAfterRun} still pending.\n` +
          `Re-run the same command to continue.\n`,
      );
      return {
        projectDir,
        audioPath,
        transcribed: false,
        sourceUrl: metadata?.webpageUrl,
      };
    }

    await writeProjectMeta(projectDir, {
      createdAt,
      source,
      speakers: mergedSpeakers,
      options: buildOptionsSnapshot(chunkedResult.detectedLanguage),
      outputs: {
        audio: relativizeForMeta(projectDir, audioPath),
        json: chunkedResult.finalJsonPath
          ? relativizeForMeta(projectDir, chunkedResult.finalJsonPath)
          : undefined,
        transcriptTxt: chunkedResult.finalTxtPath
          ? relativizeForMeta(projectDir, chunkedResult.finalTxtPath)
          : undefined,
        transcriptMd: chunkedResult.finalMdPath
          ? relativizeForMeta(projectDir, chunkedResult.finalMdPath)
          : undefined,
      },
    });
    return {
      projectDir,
      audioPath,
      transcribed: true,
      jsonPath: chunkedResult.finalJsonPath,
      txtPath: chunkedResult.finalTxtPath,
      mdPath: chunkedResult.finalMdPath,
      sourceUrl: metadata?.webpageUrl,
    };
  }

  const whisper = await runWhisper({
    audioPath,
    outputDir: projectDir,
    model,
    diarize,
    language: options.language,
    numSpeakers: options.numSpeakers,
    minSpeakers: options.minSpeakers,
    maxSpeakers: options.maxSpeakers,
    speakerLabel: options.speakerLabel,
    device: options.device,
    threads: options.threads,
    computeType: options.computeType,
    diarizeDevice: options.diarizeDevice,
  });

  const json = JSON.parse(await readFile(whisper.jsonPath, "utf8")) as TranscriptJson;

  const audioBase = path.basename(audioPath, path.extname(audioPath));
  const txtPath = path.join(projectDir, `${audioBase}.transcript.txt`);
  const mdPath = path.join(projectDir, `${audioBase}.transcript.md`);

  const detectedCanonicals = Array.from(
    new Set(
      groupBySpeaker(json.segments)
        .map((t) => t.speaker)
        .filter((s) => s && s !== "UNKNOWN"),
    ),
  ).sort();
  const mergedSpeakers = mergeSpeakers(preservedSpeakers, detectedCanonicals);

  await writeFile(txtPath, formatSpeakerTxt(json, mergedSpeakers), "utf8");
  await writeFile(
    mdPath,
    formatMarkdown(json, {
      title: metadata?.title ?? audioBase,
      sourceUrl: metadata?.webpageUrl,
      channel: metadata?.channel,
      uploadDate: metadata?.uploadDate,
      model,
      diarize,
      speakers: mergedSpeakers,
    }),
    "utf8",
  );

  const finalMeta: ProjectMeta = {
    createdAt,
    source,
    speakers: mergedSpeakers,
    options: buildOptionsSnapshot(json.language),
    outputs: {
      audio: relativizeForMeta(projectDir, audioPath),
      json: relativizeForMeta(projectDir, whisper.jsonPath),
      srt: relativizeForMeta(projectDir, whisper.srtPath),
      txt: relativizeForMeta(projectDir, whisper.txtPath),
      transcriptTxt: relativizeForMeta(projectDir, txtPath),
      transcriptMd: relativizeForMeta(projectDir, mdPath),
    },
  };
  await writeProjectMeta(projectDir, finalMeta);

  return {
    projectDir,
    audioPath,
    transcribed: true,
    jsonPath: whisper.jsonPath,
    txtPath,
    mdPath,
    sourceUrl: metadata?.webpageUrl,
  };
}
