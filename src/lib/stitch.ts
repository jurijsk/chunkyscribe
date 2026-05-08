import type { TranscriptJson, TranscriptSegment, WordTimestamp } from "./types.ts";

export interface ChunkInput {
  /** 1-based chunk index. */
  index: number;
  /** Global start time of this chunk in the parent audio (seconds). */
  globalStart: number;
  /** Global end time of this chunk (seconds). */
  globalEnd: number;
  /** The faster-whisper JSON for this chunk (timestamps are local). */
  json: TranscriptJson;
}

/**
 * Stitch per-chunk JSONs into a single global transcript. Two-step approach:
 *
 *  1. **Midpoint ownership** decides which chunk each segment belongs to.
 *     The boundary between chunk N and N+1 is **chunk N+1's first segment
 *     global start** — not chunk N+1's planned globalStart. This matters
 *     when Whisper's VAD trimmed leading silence: chunk N+1's first segment
 *     can start well past its chunk's planned start, leaving an unseen gap.
 *     Using the actual first-segment start lets chunk N keep content there
 *     instead of dropping it on the floor.
 *
 *  2. **Text-based prefix dedup**: where two kept adjacent segments overlap
 *     in time (chunk N's tail and chunk N+1's head transcribing the same
 *     audio), find the longest sequence of words at the END of the prev
 *     segment that matches the START of the next segment, and drop those
 *     words from the start of the next segment. Fixes the duplicated-words-
 *     at-seam case ("...Another thing, / Another thing, what makes…" →
 *     "...Another thing, / what makes…"). When the texts don't match (the
 *     two chunks transcribed different content over the overlap window —
 *     normal Whisper drift), keep both segments whole; the time overlap is
 *     benign since the words don't repeat.
 */
export function stitchChunks(chunks: ChunkInput[]): TranscriptJson {
  if (chunks.length === 0) {
    return { language: "en", text: "", segments: [] };
  }
  const sorted = [...chunks].sort((a, b) => a.index - b.index);

  const out: TranscriptSegment[] = [];
  let language = sorted[0]!.json.language;

  for (let i = 0; i < sorted.length; i++) {
    const chunk = sorted[i]!;
    if (chunk.json.language) language = chunk.json.language;

    // Right edge: chunk N+1's first segment global start (where chunk N+1
    // actually begins transcribing), falling back to its planned globalStart
    // when it has no segments yet (mid-resume).
    const ownedEnd =
      i + 1 < sorted.length
        ? (firstSegmentGlobalStart(sorted[i + 1]!) ?? sorted[i + 1]!.globalStart)
        : Number.POSITIVE_INFINITY;
    const ownedStart = chunk.globalStart;
    const offset = chunk.globalStart;

    for (const seg of chunk.json.segments) {
      const start = seg.start + offset;
      const end = seg.end + offset;
      const mid = (start + end) / 2;
      if (mid < ownedStart || mid >= ownedEnd) continue;
      if (seg.text.trim().length === 0) continue;
      out.push({
        ...seg,
        id: out.length + 1,
        start,
        end,
        text: seg.text,
        words: seg.words?.map((w) => ({
          ...w,
          start: w.start + offset,
          end: w.end + offset,
        })),
      });
    }
  }

  // Defensive sort: midpoint ownership normally yields sorted output.
  out.sort((a, b) => a.start - b.start);

  const dedup = dedupAdjacentOverlaps(out);
  for (let i = 0; i < dedup.length; i++) dedup[i]!.id = i + 1;

  const text = dedup
    .map((s) => s.text.trim())
    .join(" ")
    .trim();
  return { language, text, segments: dedup };
}

function firstSegmentGlobalStart(c: ChunkInput): number | undefined {
  const first = c.json.segments[0];
  if (!first) return undefined;
  return first.start + c.globalStart;
}

/**
 * Where adjacent kept segments overlap in time, look for word-text overlap
 * at the seam (prev's last K words == next's first K words after
 * normalisation). When found, drop the matching prefix from the next segment.
 * When no match is found, keep both as-is — the time overlap is just chunk
 * audio overlap that produced different transcriptions, not literal word
 * duplication, so dropping anything would lose content.
 */
function dedupAdjacentOverlaps(segs: TranscriptSegment[]): TranscriptSegment[] {
  const out: TranscriptSegment[] = [];
  for (const seg of segs) {
    const prev = out[out.length - 1];
    if (!prev || seg.start >= prev.end) {
      out.push(seg);
      continue;
    }
    const drop =
      prev.words && prev.words.length > 0 && seg.words && seg.words.length > 0
        ? matchingPrefixLength(prev.words, seg.words)
        : 0;
    if (drop === 0) {
      out.push(seg);
      continue;
    }
    const keptWords = seg.words!.slice(drop);
    if (keptWords.length === 0) continue; // cur fully subsumed
    out.push({
      ...seg,
      words: keptWords,
      start: keptWords[0]!.start,
      text: keptWords.map((w) => w.word).join(""),
    });
  }
  return out;
}

/**
 * Longest k such that prev's last k words match cur's first k words after
 * normalisation (lowercase, strip punctuation/whitespace). Returns 0 if no
 * non-trivial match. Capped at the segments' lengths; in practice seam
 * overlaps are at most a handful of words.
 */
function matchingPrefixLength(prev: WordTimestamp[], cur: WordTimestamp[]): number {
  const norm = (w: string): string =>
    w
      .toLowerCase()
      // Punctuation, whitespace, common quote/dash glyphs.
      .replaceAll(/[\s.,!?;:"'“”‘’…—–-]/g, "");
  const maxK = Math.min(prev.length, cur.length);
  for (let k = maxK; k >= 1; k--) {
    let match = true;
    for (let i = 0; i < k; i++) {
      const p = norm(prev[prev.length - k + i]!.word);
      const c = norm(cur[i]!.word);
      if (!p || !c || p !== c) {
        match = false;
        break;
      }
    }
    if (match) return k;
  }
  return 0;
}
