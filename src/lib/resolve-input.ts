import { existsSync } from "node:fs";
import path from "node:path";

import { isUrl } from "./project.ts";
import { flattenSavedOptions, loadProjectMeta, type ProjectMeta } from "./project-meta.ts";

export type ResolvedInputKind = "url" | "file" | "project";

export interface ResolvedInput {
  /** The actual URL or file path that downstream code should use. */
  input: string;
  kind: ResolvedInputKind;
  /** Set when we resolved via a project name lookup. */
  projectDir?: string;
  /** Loaded project.yaml content, if any was found. */
  projectMeta?: ProjectMeta;
}

/**
 * Resolve the user's positional argument:
 *   1. Looks like a URL (http/https) → URL.
 *   2. Matches `<projectsDir>/<positional>/project.yaml` → project name.
 *      The actual input is read from the saved source.
 *   3. Existing file path → file.
 *   4. Otherwise: error with guidance.
 */
export async function resolveInput(
  positional: string,
  projectsDir: string,
): Promise<ResolvedInput> {
  if (isUrl(positional)) {
    return { input: positional, kind: "url" };
  }
  // Project name lookup.
  const candidateProjectDir = path.join(projectsDir, positional);
  const meta = await loadProjectMeta(candidateProjectDir);
  if (meta) {
    const src = meta.source as unknown as Record<string, unknown>;
    const input =
      typeof src.url === "string" ? src.url : typeof src.path === "string" ? src.path : positional;
    return {
      input,
      kind: "project",
      projectDir: candidateProjectDir,
      projectMeta: meta,
    };
  }
  // File path.
  if (existsSync(path.resolve(positional))) {
    return { input: path.resolve(positional), kind: "file" };
  }
  throw new Error(
    `Could not resolve "${positional}". Expected one of:\n` +
      `  - a YouTube URL (https://...)\n` +
      `  - an existing audio/video file path\n` +
      `  - a project name (a folder under "${projectsDir}" containing project.yaml)`,
  );
}

import type { ProjectMeta as _PM } from "./project-meta.ts";
import type {
  ComputeType,
  Device,
  DiarizeBackend,
  TranscribeOptions,
  WhisperModel,
} from "./types.ts";

/**
 * Merge CLI-provided options with a previously-saved options block. CLI args
 * (when defined) take precedence; otherwise the saved value is used; otherwise
 * the field stays undefined and the downstream defaults apply.
 */
export function mergeWithSavedOptions(
  cli: TranscribeOptions,
  saved: _PM["options"] | undefined,
): TranscribeOptions {
  // Saved options may be nested (pipeline/whisper) or legacy flat. Flatten.
  const flat = flattenSavedOptions(saved) as Record<string, unknown> | undefined;
  if (!flat) return cli;
  return {
    ...cli,
    projectName: cli.projectName ?? (flat.projectName as string | undefined),
    model: (cli.model ?? (flat.model as WhisperModel | undefined)) as WhisperModel | undefined,
    diarize: (cli.diarize ?? (flat.diarize as DiarizeBackend | undefined)) as
      | DiarizeBackend
      | undefined,
    language: cli.language ?? (flat.language as string | undefined),
    numSpeakers: cli.numSpeakers ?? (flat.numSpeakers as number | undefined),
    minSpeakers: cli.minSpeakers ?? (flat.minSpeakers as number | undefined),
    maxSpeakers: cli.maxSpeakers ?? (flat.maxSpeakers as number | undefined),
    speakerLabel: cli.speakerLabel ?? (flat.speakerLabel as string | undefined),
    device: (cli.device ?? (flat.device as Device | undefined)) as Device | undefined,
    threads: cli.threads ?? (flat.threads as number | undefined),
    computeType: (cli.computeType ?? (flat.computeType as ComputeType | undefined)) as
      | ComputeType
      | undefined,
    diarizeDevice: (cli.diarizeDevice ?? (flat.diarizeDevice as Device | undefined)) as
      | Device
      | undefined,
    chunked: cli.chunked ?? (flat.chunked as boolean | undefined),
    chunkSeconds: cli.chunkSeconds ?? (flat.chunkSeconds as number | undefined),
    chunkOverlap: cli.chunkOverlap ?? (flat.chunkOverlap as number | undefined),
    outputFormats:
      cli.outputFormats ?? (flat.outputFormats as TranscribeOptions["outputFormats"] | undefined),
    diarizeMode: (cli.diarizeMode ?? (flat.diarizeMode as "global" | "per-chunk" | undefined)) as
      | "global"
      | "per-chunk"
      | undefined,
  };
}
