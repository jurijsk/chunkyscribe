import type { TranscriptJson, TranscriptSegment } from "./types.ts";

const UNKNOWN_SPEAKER = "UNKNOWN";

export interface SpeakerTurn {
  speaker: string;
  start: number;
  end: number;
  text: string;
}

/** Map of canonical speaker label → display name. Used by the formatters
 *  to substitute "SPEAKER_00" with e.g. "Wes" in transcript output. */
export type SpeakerNameMap = Record<string, string>;

export interface FormatMeta {
  title?: string;
  sourceUrl?: string;
  channel?: string;
  uploadDate?: string;
  model?: string;
  diarize?: string;
  generatedAt?: Date;
  /** When a chunked run is in progress, how many chunks have been merged in. */
  chunksDone?: number;
  /** When a chunked run is in progress, the total number of planned chunks. */
  chunksTotal?: number;
  /** Optional canonical-label → display-name map. Empty/missing values fall
   *  through to the canonical label. */
  speakers?: SpeakerNameMap;
}

/** Resolve a speaker label through a names map. Empty / missing entries
 *  return the original label so the transcript stays readable even if a
 *  speaker isn't named yet. */
function resolveSpeakerName(label: string, names?: SpeakerNameMap): string {
  if (!names) return label;
  const mapped = names[label];
  if (typeof mapped !== "string") return label;
  const trimmed = mapped.trim();
  return trimmed.length > 0 ? trimmed : label;
}

/** `123.456` → `"02:03"` for short clips, `"1:02:03"` once we cross an hour. */
export function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(h > 0 ? 2 : 1, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Collapse a sequence of segments into speaker turns: consecutive segments
 * with the same speaker label merge into one block. Segments missing a
 * `speaker` field are bucketed under `UNKNOWN`.
 */
export function groupBySpeaker(segments: TranscriptSegment[]): SpeakerTurn[] {
  const turns: SpeakerTurn[] = [];
  for (const seg of segments) {
    const speaker = seg.speaker?.trim() || UNKNOWN_SPEAKER;
    const text = seg.text.trim();
    if (!text) continue;
    const prev = turns.at(-1);
    if (prev && prev.speaker === speaker) {
      prev.end = seg.end;
      prev.text = `${prev.text} ${text}`.replace(/\s+/g, " ").trim();
    } else {
      turns.push({ speaker, start: seg.start, end: seg.end, text });
    }
  }
  return turns;
}

/**
 * `123.456` → `"02:03.456"` for short clips, `"1:02:03.456"` once we cross
 * an hour. Used for per-chunk .txt where Whisper's native format includes
 * milliseconds (e.g. `[00:01.640 --> 00:04.500]`).
 */
export function formatTimestampMs(seconds: number): string {
  const safe = Math.max(0, seconds);
  const totalWhole = Math.floor(safe);
  const ms = Math.round((safe - totalWhole) * 1000);
  const h = Math.floor(totalWhole / 3600);
  const m = Math.floor((totalWhole % 3600) / 60);
  const s = totalWhole % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  const mmm = String(ms).padStart(3, "0");
  return h > 0 ? `${h}:${mm}:${ss}.${mmm}` : `${mm}:${ss}.${mmm}`;
}

/**
 * Per-chunk .txt format. Whisper's own .txt is one segment per line BUT
 * word-wrapped at ~40 chars inside long segments, so a single sentence often
 * spans 2-3 lines. We rewrite to one segment per line, no internal wrapping.
 * Same shape as Whisper's `[start --> end] [SPEAKER]: text` so it still feels
 * familiar — just unwrapped.
 *
 *     [00:00.540 --> 00:01.640] [SPEAKER_00]: Welcome to Syntax.
 *     [00:01.680 --> 00:04.500] [SPEAKER_00]: Today, we're talking about writing maintainable CSS.
 *     [00:04.800 --> 00:09.620] [SPEAKER_00]: How to structure your project, how to write CSS so that you don't end up
 */
export function formatChunkTxt(json: TranscriptJson): string {
  const lines: string[] = [];
  for (const seg of json.segments) {
    const text = seg.text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    const speaker = seg.speaker?.trim() || UNKNOWN_SPEAKER;
    const start = formatTimestampMs(seg.start);
    const end = formatTimestampMs(seg.end);
    lines.push(`[${start} --> ${end}] [${speaker}]: ${text}`);
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

/**
 * Plain text with one labeled block per speaker turn. Easy to skim, easy to
 * paste into a doc. Pass `speakers` to substitute display names (e.g.
 * `{ SPEAKER_00: "Wes" }`); unmapped labels render as-is.
 */
export function formatSpeakerTxt(json: TranscriptJson, speakers?: SpeakerNameMap): string {
  const turns = groupBySpeaker(json.segments);
  const blocks = turns.map((turn) => {
    const name = resolveSpeakerName(turn.speaker, speakers);
    const range = `${formatTimestamp(turn.start)} – ${formatTimestamp(turn.end)}`;
    return `[${name}] (${range})\n${turn.text}`;
  });
  return `${blocks.join("\n\n")}\n`;
}

/**
 * Markdown variant with frontmatter-ish header, then `## [time] SPEAKER`
 * sections. Keeps the whole thing readable in any markdown viewer.
 */
export function formatMarkdown(json: TranscriptJson, meta: FormatMeta = {}): string {
  const turns = groupBySpeaker(json.segments);
  const speakerCount = new Set(turns.map((t) => t.speaker)).size;
  const generatedAt = (meta.generatedAt ?? new Date()).toISOString();

  const lines: string[] = [];
  lines.push(`# ${meta.title ?? "Transcript"}`);
  lines.push("");
  if (meta.sourceUrl) lines.push(`- Source: <${meta.sourceUrl}>`);
  if (meta.channel) lines.push(`- Channel: ${meta.channel}`);
  if (meta.uploadDate) lines.push(`- Uploaded: ${formatUploadDate(meta.uploadDate)}`);
  lines.push(`- Language: ${json.language}`);
  if (meta.model) lines.push(`- Model: ${meta.model}`);
  if (meta.diarize) lines.push(`- Diarization: ${meta.diarize}`);
  if (meta.chunksDone !== undefined && meta.chunksTotal !== undefined) {
    const status = meta.chunksDone < meta.chunksTotal ? "in progress" : "complete";
    lines.push(`- Status: ${status} (${meta.chunksDone}/${meta.chunksTotal} chunks)`);
  }
  lines.push(`- Speakers detected: ${speakerCount}`);
  lines.push(`- Generated: ${generatedAt}`);
  lines.push("");
  lines.push("---");
  lines.push("");

  for (const turn of turns) {
    const name = resolveSpeakerName(turn.speaker, meta.speakers);
    const range = `${formatTimestamp(turn.start)} – ${formatTimestamp(turn.end)}`;
    lines.push(`## ${range} · ${name}`);
    lines.push("");
    lines.push(turn.text);
    lines.push("");
  }

  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n")}\n`;
}

/** yt-dlp's upload_date is `YYYYMMDD`; render as `YYYY-MM-DD`. */
function formatUploadDate(raw: string): string {
  if (/^\d{8}$/.test(raw)) {
    return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
  }
  return raw;
}
