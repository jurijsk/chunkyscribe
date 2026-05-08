import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Subset of YAML this module emits (flat or one-level-nested objects with
 * scalar leaves). We hand-roll the writer to avoid an extra dependency and
 * because the shape is fixed and tiny.
 */
type Scalar = string | number | boolean | null | undefined;
type YamlValue = Scalar | YamlObject;
interface YamlObject {
  [key: string]: YamlValue;
}

export interface SourceMetaUrl {
  /** Source URL (presence of `url` vs `path` discriminates). */
  url: string;
  /** Friendly title (yt-dlp video title or audio basename). */
  title?: string;
  /** Human-readable duration, formatted M:SS or H:MM:SS. */
  duration?: string;
}

export interface SourceMetaFile {
  /** Absolute path to the local audio/video file. */
  path: string;
  title?: string;
  duration?: string;
}

export type SourceMeta = SourceMetaUrl | SourceMetaFile;

export interface OutputsMeta {
  audio?: string;
  json?: string;
  srt?: string;
  txt?: string;
  transcriptTxt?: string;
  transcriptMd?: string;
}

/** Pipeline-level settings (orchestration, output shape) — these belong to us. */
export interface PipelineMeta {
  projectName?: string;
  chunked?: boolean;
  chunkSeconds?: number;
  chunkOverlap?: number;
  diarizeMode?: string;
  outputFormats?: ReadonlyArray<string>;
}

/** Settings forwarded to faster-whisper-xxl. Keep these isolated so it's clear
 *  what's a passthrough vs what's our orchestration.
 *
 *  Caveat: `numSpeakers` is intentionally NOT forwarded to whisper in
 *  per-chunk diarize mode — see schema description and chunked.ts. We keep
 *  it here so it's persisted, drives reconciliation cap, and feeds
 *  --max_speakers as a soft ceiling. In global diarize mode it IS forwarded
 *  to the one-shot diarization pass (where the full audio justifies the
 *  exact-count hint). */
export interface WhisperMeta {
  model?: string;
  language?: string;
  numSpeakers?: number;
  minSpeakers?: number;
  maxSpeakers?: number;
  speakerLabel?: string;
  device?: string;
  threads?: number;
  computeType?: string;
  diarize?: string;
  diarizeDevice?: string;
}

export interface RunOptionsMeta {
  pipeline?: PipelineMeta;
  whisper?: WhisperMeta;
}

/** Flatten a saved options block (which may be in either nested or legacy
 *  flat shape) into the runtime options view used elsewhere. */
export function flattenSavedOptions(
  o: RunOptionsMeta | undefined | null,
): Record<string, unknown> | undefined {
  if (!o || typeof o !== "object") return undefined;
  const obj = o as Record<string, unknown>;
  const merged: Record<string, unknown> =
    obj.pipeline || obj.whisper
      ? { ...(obj.pipeline as object), ...(obj.whisper as object) }
      : { ...obj }; // legacy flat shape
  // outputFormats is persisted as a comma-string in YAML; split it back.
  if (typeof merged.outputFormats === "string") {
    merged.outputFormats = (merged.outputFormats as string)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return merged;
}

/**
 * Map of canonical speaker label (e.g. "SPEAKER_00") → display name. Edit the
 * values in project.yaml to substitute real names into the transcript output.
 * Keys not present in the map fall through unchanged.
 */
export type SpeakersMeta = Record<string, string>;

export interface ProjectMeta {
  createdAt: string;
  source: SourceMeta;
  /** Speaker label → display name. Auto-populated with placeholder
   *  identity entries on first run; user edits are preserved on resume. */
  speakers?: SpeakersMeta;
  /** Snapshot of CLI options used to start this run. Saved so a later run
   *  can resume with the same configuration. */
  options?: RunOptionsMeta;
  outputs?: OutputsMeta;
}

/**
 * Merge an existing speakers map with the canonicals observed in this run.
 * - Existing entries are preserved (user edits win).
 * - New canonicals get a placeholder entry mapping the label to itself.
 * - Orphan entries (label no longer in the transcript) are kept too — they're
 *   harmless and may reappear on the next run.
 */
export function mergeSpeakers(
  existing: SpeakersMeta | undefined,
  canonicalLabels: Iterable<string>,
): SpeakersMeta {
  const out: SpeakersMeta = { ...existing };
  for (const label of canonicalLabels) {
    if (!(label in out)) out[label] = label;
  }
  return out;
}

export const PROJECT_YAML_FILENAME = "project.yaml";

/** Quote a string for YAML if it contains anything that would confuse a parser. */
function quoteIfNeeded(value: string): string {
  if (value === "") return '""';
  // Anything that could be misread as another type, or contains structural chars.
  const needsQuotes =
    /^(?:true|false|null|yes|no|on|off|~)$/i.test(value) ||
    /^-?\d+(?:\.\d+)?$/.test(value) ||
    /[:#&*!|>'"%@`\n\t]/.test(value) ||
    /^[\s-]/.test(value) ||
    /\s$/.test(value);
  if (!needsQuotes) return value;
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function emitScalar(value: Scalar): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "null";
  }
  return quoteIfNeeded(value);
}

function emitObject(obj: YamlObject, indent: number): string {
  const pad = "  ".repeat(indent);
  const lines: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue;
    if (value !== null && typeof value === "object") {
      const nested = emitObject(value, indent + 1);
      if (nested.trim() === "") {
        lines.push(`${pad}${key}: {}`);
      } else {
        lines.push(`${pad}${key}:`);
        lines.push(nested);
      }
    } else {
      lines.push(`${pad}${key}: ${emitScalar(value)}`);
    }
  }
  return lines.join("\n");
}

/**
 * Render a ProjectMeta into a YAML string. We keep field ordering stable so
 * diffs across reruns are readable.
 */
export function renderProjectYaml(meta: ProjectMeta): string {
  const root: YamlObject = {
    created_at: meta.createdAt,
    source: sourceToYaml(meta.source),
    speakers: meta.speakers ? speakersToYaml(meta.speakers) : undefined,
    options: meta.options ? optionsToYaml(meta.options) : undefined,
    outputs: meta.outputs ? outputsToYaml(meta.outputs) : undefined,
  };
  const body = emitObject(root, 0);
  return (
    "# yaml-language-server: $schema=../../schemas/project.schema.json\n" +
    "# Generated by video-to-text. Hand-edits below are kept until the next run.\n" +
    `${body}\n`
  );
}

function sourceToYaml(src: SourceMeta): YamlObject {
  if ("url" in src) {
    return {
      url: src.url,
      title: src.title,
      duration: src.duration,
    };
  }
  return {
    path: src.path,
    title: src.title,
    duration: src.duration,
  };
}

/** Render the speakers map. Keys (`SPEAKER_00` etc.) are emitted verbatim;
 *  values pass through `quoteIfNeeded` via the scalar emitter. Empty maps
 *  emit nothing (caller should pass undefined to omit the section). */
function speakersToYaml(s: SpeakersMeta): YamlObject {
  const sorted = Object.entries(s).sort(([a], [b]) => a.localeCompare(b));
  const out: YamlObject = {};
  for (const [k, v] of sorted) out[k] = v;
  return out;
}

function outputsToYaml(o: OutputsMeta): YamlObject {
  return {
    audio: o.audio,
    json: o.json,
    srt: o.srt,
    txt: o.txt,
    transcript_txt: o.transcriptTxt,
    transcript_md: o.transcriptMd,
  };
}

/** Write `project.yaml` into `projectDir`. */
export async function writeProjectMeta(projectDir: string, meta: ProjectMeta): Promise<string> {
  const dest = path.join(projectDir, PROJECT_YAML_FILENAME);
  await writeFile(dest, renderProjectYaml(meta), "utf8");
  return dest;
}

/** Convert an absolute path to a `./relative` path for project.yaml entries. */
export function relativizeForMeta(projectDir: string, absPath: string): string {
  const rel = path.relative(projectDir, absPath).replaceAll("\\", "/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

/** outputFormats is persisted as a comma string in YAML. The runtime shape
 *  is `ReadonlyArray<string>`, but a freshly-loaded project.yaml that's been
 *  round-tripped without flattening can still hold the raw string — accept
 *  both so re-rendering doesn't crash. */
function formatsToYaml(value: ReadonlyArray<string> | string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (Array.isArray(value)) return value.join(",");
  return String(value);
}

function optionsToYaml(o: RunOptionsMeta): YamlObject {
  const pipeline: YamlObject = o.pipeline
    ? {
        project_name: o.pipeline.projectName,
        chunked: o.pipeline.chunked,
        chunk_seconds: o.pipeline.chunkSeconds,
        chunk_overlap: o.pipeline.chunkOverlap,
        diarize_mode: o.pipeline.diarizeMode,
        output_formats: formatsToYaml(o.pipeline.outputFormats),
      }
    : {};
  const whisper: YamlObject = o.whisper
    ? {
        model: o.whisper.model,
        diarize: o.whisper.diarize,
        language: o.whisper.language,
        num_speakers: o.whisper.numSpeakers,
        min_speakers: o.whisper.minSpeakers,
        max_speakers: o.whisper.maxSpeakers,
        speaker_label: o.whisper.speakerLabel,
        device: o.whisper.device,
        threads: o.whisper.threads,
        compute_type: o.whisper.computeType,
        diarize_device: o.whisper.diarizeDevice,
      }
    : {};
  return {
    pipeline: hasAnyDefined(pipeline) ? pipeline : undefined,
    whisper: hasAnyDefined(whisper) ? whisper : undefined,
  };
}

function hasAnyDefined(obj: YamlObject): boolean {
  return Object.values(obj).some((v) => v !== undefined);
}

/* -------------------------- Reading project.yaml ------------------------- */

/**
 * Hand-rolled YAML parser that round-trips with `renderProjectYaml`. We
 * intentionally support only the subset we emit:
 *  - top-level `key: value` lines
 *  - one level of nesting via `key:` followed by indented `  subkey: value`
 *  - scalar values: bare strings, numbers, booleans, null, double-quoted
 *    strings (with `\"` and `\\` escapes)
 *  - blank lines and `#` comments are ignored
 */
export function parseProjectYaml(text: string): unknown {
  type Frame = { indent: number; obj: Record<string, unknown>; pendingKey?: string };
  const root: Record<string, unknown> = {};
  const stack: Frame[] = [{ indent: -1, obj: root }];

  for (const rawLine of text.split(/\r?\n/)) {
    const noComment = stripComment(rawLine);
    if (!noComment.trim()) continue;
    const indentMatch = /^( *)/.exec(noComment);
    const indent = indentMatch ? indentMatch[1]!.length : 0;
    const line = noComment.slice(indent);
    const sep = line.indexOf(":");
    if (sep < 0) continue; // we don't support sequence/scalar-only docs

    const key = line.slice(0, sep).trim();
    const valueRaw = line.slice(sep + 1).trim();

    while (stack.length > 1 && indent <= stack.at(-1)!.indent) stack.pop();
    const parent = stack.at(-1)!;

    if (valueRaw === "") {
      // Open a new nested object.
      const child: Record<string, unknown> = {};
      parent.obj[key] = child;
      stack.push({ indent, obj: child });
    } else {
      parent.obj[key] = decodeScalar(valueRaw);
    }
  }
  return root;
}

function stripComment(line: string): string {
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== "\\") inStr = !inStr;
    if (ch === "#" && !inStr && (i === 0 || /\s/.test(line[i - 1] ?? ""))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function decodeScalar(raw: string): unknown {
  if (raw === "null" || raw === "~" || raw === "") return null;
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (/^"(?:\\.|[^"\\])*"$/.test(raw)) {
    return raw.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  if (/^-?\d+$/.test(raw)) return Number.parseInt(raw, 10);
  if (/^-?\d+\.\d+$/.test(raw)) return Number.parseFloat(raw);
  return raw;
}

/** Read and parse a `project.yaml` from a project directory. */
export async function loadProjectMeta(projectDir: string): Promise<ProjectMeta | undefined> {
  const filePath = path.join(projectDir, PROJECT_YAML_FILENAME);
  try {
    const text = await readFile(filePath, "utf8");
    const parsed = parseProjectYaml(text);
    if (!parsed || typeof parsed !== "object") return undefined;
    return camelizeKeys(parsed) as ProjectMeta;
  } catch {
    return undefined;
  }
}

function snakeToCamel(s: string): string {
  return s.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
}

/**
 * Recursively rewrite snake_case keys to camelCase. We emit YAML in
 * snake_case (idiomatic) but the TypeScript interfaces use camelCase, so
 * this transform makes the round-trip type-correct.
 *
 * The `speakers` subtree is exempted: its keys are user-chosen labels
 * (`SPEAKER_00`, but also potentially `host_a`, `guest_b`) that must round-
 * trip verbatim.
 */
function camelizeKeys(value: unknown, parentKey?: string): unknown {
  if (parentKey === "speakers") return value;
  if (Array.isArray(value)) return value.map((v) => camelizeKeys(v));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[snakeToCamel(k)] = camelizeKeys(v, k);
    }
    return out;
  }
  return value;
}
