import type { SpeakerTurn } from "./diarize-only.ts";
import type {
  TranscriptJson,
  TranscriptSegment,
  WordTimestamp,
} from "./types.ts";

/**
 * Decide which speaker turn a word belongs to.
 *
 * The midpoint of the word is compared against the diarization timeline:
 *   1. If the midpoint falls inside a turn, that's the answer.
 *   2. If it falls in a gap, return the closest turn's speaker (within 1 s).
 *   3. Otherwise, return undefined (caller decides what to do).
 */
export function speakerForWord(
  word: WordTimestamp,
  turns: SpeakerTurn[],
): string | undefined {
  if (turns.length === 0) return undefined;
  const mid = (word.start + word.end) / 2;
  // Linear scan is fine for typical talk lengths (hundreds of turns).
  for (const turn of turns) {
    if (mid >= turn.start && mid <= turn.end) return turn.speaker;
  }
  // Fallback: closest turn within 1 second.
  let best: { speaker: string; distance: number } | undefined;
  for (const turn of turns) {
    const distance =
      mid < turn.start ? turn.start - mid
      : mid > turn.end ? mid - turn.end
      : 0;
    if (!best || distance < best.distance) {
      best = { speaker: turn.speaker, distance };
    }
  }
  return best && best.distance <= 1 ? best.speaker : undefined;
}

/**
 * Assign speakers to every segment in `json` using `turns`. A segment's
 * speaker is the majority vote of its words. If a segment has no words,
 * the segment's midpoint is used.
 */
export function applySpeakers(
  json: TranscriptJson,
  turns: SpeakerTurn[],
): TranscriptJson {
  const segments: TranscriptSegment[] = json.segments.map((seg) => {
    const tally = new Map<string, number>();
    if (seg.words && seg.words.length > 0) {
      for (const w of seg.words) {
        const sp = speakerForWord(w, turns);
        if (!sp) continue;
        tally.set(sp, (tally.get(sp) ?? 0) + 1);
      }
    } else {
      const sp = speakerForWord({ start: seg.start, end: seg.end, word: "" }, turns);
      if (sp) tally.set(sp, 1);
    }
    let speaker: string | undefined;
    let max = 0;
    for (const [s, count] of tally) {
      if (count > max) {
        speaker = s;
        max = count;
      }
    }
    return { ...seg, speaker };
  });
  return { ...json, segments };
}
