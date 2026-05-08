import { describe, expect, test } from "vite-plus/test";

import { stitchChunks } from "../src/lib/stitch.ts";
import type { TranscriptJson } from "../src/lib/types.ts";

function chunk(
  index: number,
  globalStart: number,
  globalEnd: number,
  segments: {
    start: number;
    end: number;
    text: string;
    speaker?: string;
    words?: { start: number; end: number; word: string }[];
  }[],
): { index: number; globalStart: number; globalEnd: number; json: TranscriptJson } {
  return {
    index,
    globalStart,
    globalEnd,
    json: {
      language: "en",
      text: segments.map((s) => s.text).join(" "),
      segments: segments.map((s, i) => ({
        id: i + 1,
        start: s.start,
        end: s.end,
        text: s.text,
        speaker: s.speaker,
        words: s.words ?? [],
      })),
    },
  };
}

/** Synthesize evenly-spaced word timestamps inside [start, end] for a text. */
function wordsFor(
  start: number,
  end: number,
  text: string,
): { start: number; end: number; word: string }[] {
  const tokens = text.trim().split(/\s+/);
  const dur = (end - start) / tokens.length;
  return tokens.map((w, i) => ({
    start: start + i * dur,
    end: start + (i + 1) * dur,
    word: ` ${w}`,
  }));
}

describe("stitchChunks (midpoint ownership)", () => {
  test("offsets per-chunk timestamps to global", () => {
    const c0 = chunk(1, 0, 60, [{ start: 0, end: 1.5, text: " hello world." }]);
    const c1 = chunk(2, 55, 115, [
      { start: 8, end: 9, text: " from mars." }, // global 63-64
    ]);
    const result = stitchChunks([c0, c1]);
    expect(result.segments[0]?.start).toBe(0);
    expect(result.segments[0]?.text.trim()).toBe("hello world.");
    expect(result.segments[1]?.start).toBe(63);
    expect(result.segments[1]?.text.trim()).toBe("from mars.");
  });

  test("chunk N+1 owns the overlap region; chunk N's overlap is dropped", () => {
    // chunks: [0,60] and [55,115]. Overlap = [55,60].
    // Chunk 1 has a buggy overlap-zone segment we want dropped.
    // Chunk 2 has the correct version.
    const c0 = chunk(1, 0, 60, [
      { start: 50, end: 54, text: " end of chunk one before overlap." },
      { start: 56, end: 58, text: " WRONG version of overlap line." },
    ]);
    const c1 = chunk(2, 55, 115, [
      { start: 1, end: 3, text: " correct version of overlap line." }, // global 56-58
      { start: 10, end: 12, text: " continuing after overlap." }, // global 65-67
    ]);
    const result = stitchChunks([c0, c1]);
    const texts = result.segments.map((s) => s.text.trim());
    expect(texts).toContain("end of chunk one before overlap.");
    expect(texts).toContain("correct version of overlap line.");
    expect(texts).toContain("continuing after overlap.");
    expect(texts).not.toContain("WRONG version of overlap line.");
  });

  test("a chunk-N segment whose midpoint falls in chunk N+1's region is dropped (chunk N+1 wins)", () => {
    // Chunks: [0,60] and [55,115]. Boundary = 55.
    // Chunk 1 has a long runaway segment [53, 62] whose midpoint (57.5) lies
    // in chunk 2's owned region — exactly the failure mode we observed in
    // production where Whisper produced a 9-second-wide first segment that
    // dominated the seam and stomped on chunk 2's clean content. Under
    // midpoint ownership, the runaway is dropped and chunk 2's segments
    // (whose midpoints all fall in [55, +Inf)) are kept.
    const c0 = chunk(1, 0, 60, [
      { start: 50, end: 54, text: " end of chunk one before overlap." }, // mid 52 -> chunk 1 owns
      { start: 53, end: 62, text: " runaway segment that crosses the seam." }, // mid 57.5 -> chunk 2 owns
    ]);
    const c1 = chunk(2, 55, 115, [
      { start: 0, end: 1, text: " correct overlap-region content." }, // global 55-56, mid 55.5 -> chunk 2 owns
      { start: 5, end: 6, text: " more overlap-region content." }, // global 60-61, mid 60.5 -> chunk 2 owns
      { start: 10, end: 11, text: " new content past chunk one." }, // global 65-66 -> chunk 2 owns
    ]);
    const result = stitchChunks([c0, c1]);
    const texts = result.segments.map((s) => s.text.trim());
    expect(texts).toContain("end of chunk one before overlap.");
    expect(texts).not.toContain("runaway segment that crosses the seam.");
    expect(texts).toContain("correct overlap-region content.");
    expect(texts).toContain("more overlap-region content.");
    expect(texts).toContain("new content past chunk one.");
  });

  test("returns an empty result for no chunks", () => {
    const result = stitchChunks([]);
    expect(result.segments).toEqual([]);
    expect(result.text).toBe("");
  });

  test("word-level trim removes duplicated words at chunk seam", () => {
    // Reproduces the production bug: chunk 1's last segment ends past chunk 2's
    // first segment start, so both transcribed "Another thing,". Without word-
    // level trimming, that phrase is emitted twice. With word-level trimming,
    // c0's words at/after the cut (= c1's first seg start) are dropped.
    const c0 = chunk(1, 0, 60, [
      {
        start: 49,
        end: 56.7,
        text: " Tight units. Another thing,",
        // Real-world-shaped word timing: long pause before "Another thing,",
        // pushing those two words past the boundary at global 55.
        words: [
          { start: 49.0, end: 49.5, word: " Tight" },
          { start: 49.5, end: 50.5, word: " units." },
          { start: 55.2, end: 55.7, word: " Another" },
          { start: 55.7, end: 56.7, word: " thing," },
        ],
      },
    ]);
    const c1 = chunk(2, 55, 115, [
      {
        start: 0,
        end: 6,
        text: " Another thing, what makes CSS maintainable.",
        words: wordsFor(55, 61, "Another thing, what makes CSS maintainable."),
      },
    ]);
    const result = stitchChunks([c0, c1]);
    const joined = result.segments.map((s) => s.text.trim()).join(" | ");
    expect(joined.match(/Another thing,/g)?.length).toBe(1);
    expect(joined).toContain("Tight units.");
    expect(joined).toContain("what makes CSS maintainable.");
  });

  test("uses next chunk's first-segment start as boundary, preserving content when next chunk skips its head", () => {
    // chunk 1: 0-60, with content right up to 59.
    // chunk 2: planned 55-115 but Whisper's VAD trimmed the leading silence
    // and chunk 2's first segment doesn't start until LOCAL 10 (= GLOBAL 65).
    // The old midpoint-vs-planned-start rule would drop chunk 1's segments
    // with mid >= 55 even though chunk 2 has nothing there. Under the new
    // rule, chunk 1 keeps content up to chunk 2's first seg start (65).
    const c0 = chunk(1, 0, 60, [
      { start: 50, end: 53, text: " safely before the boundary." },
      { start: 56, end: 60, text: " content in the gap chunk two skipped." },
    ]);
    const c1 = chunk(2, 55, 115, [
      { start: 10, end: 12, text: " chunk two finally starts speaking." }, // global 65-67
    ]);
    const result = stitchChunks([c0, c1]);
    const texts = result.segments.map((s) => s.text.trim());
    expect(texts).toContain("safely before the boundary.");
    expect(texts).toContain("content in the gap chunk two skipped.");
    expect(texts).toContain("chunk two finally starts speaking.");
  });

  test("does not drop content at the seam when word texts diverge (transcription drift, not duplication)", () => {
    // Real-world case from chunk 3↔4 of the bug report: chunk N ends with
    // "...will have in their projects." and chunk N+1 starts at the same
    // global time but with a different first phrase ("I feel like..."). The
    // overlap is in TIME but not in CONTENT, so dropping anything would lose
    // real words. The dedup must keep both whole.
    const c0 = chunk(1, 0, 60, [
      {
        start: 53,
        end: 56,
        text: " will have in their projects.",
        words: [
          { start: 53.0, end: 53.4, word: " will" },
          { start: 53.4, end: 53.7, word: " have" },
          { start: 53.7, end: 54.0, word: " in" },
          { start: 55.1, end: 55.3, word: " their" },
          { start: 55.3, end: 56.0, word: " projects." },
        ],
      },
    ]);
    const c1 = chunk(2, 55, 115, [
      {
        start: 0,
        end: 4,
        text: " I feel like it's less of an issue.",
        words: wordsFor(55, 59, "I feel like it's less of an issue."),
      },
    ]);
    const result = stitchChunks([c0, c1]);
    const joined = result.segments.map((s) => s.text.trim()).join(" | ");
    expect(joined).toContain("their projects.");
    expect(joined).toContain("I feel like");
  });

  test("matches and drops a long shared phrase at the seam (k > 2)", () => {
    // Reproduces chunk 8↔9 of the bug report: chunk N's tail and chunk N+1's
    // head share a 10-word phrase ("And what I mean by this is writing good
    // CSS"). The dedup must scan all k values, not stop at a small cap, or it
    // misses the match and emits the phrase twice.
    const phrase = "And what I mean by this is writing good CSS";
    const c0 = chunk(1, 0, 60, [
      {
        start: 50,
        end: 58,
        text: ` flex. ${phrase}`,
        words: wordsFor(50, 58, `flex. ${phrase}`),
      },
    ]);
    const c1 = chunk(2, 55, 115, [
      {
        start: 0,
        end: 7,
        text: ` ${phrase} means that your CSS will adapt.`,
        words: wordsFor(55, 62, `${phrase} means that your CSS will adapt.`),
      },
    ]);
    const result = stitchChunks([c0, c1]);
    const joined = result.segments.map((s) => s.text.trim()).join(" | ");
    expect(joined.match(new RegExp(phrase, "g"))?.length).toBe(1);
    expect(joined).toContain("flex.");
    expect(joined).toContain("means that your CSS will adapt.");
  });

  test("matching prefix is case- and punctuation-insensitive", () => {
    // Whisper sometimes flips capitalisation or adds/drops punctuation across
    // chunks (e.g. "CSS." vs "css"). Normalisation must catch these as the
    // same word, otherwise dedup misses the obvious match.
    const c0 = chunk(1, 0, 60, [
      {
        start: 50,
        end: 56,
        text: " So write good CSS.",
        words: [
          { start: 50, end: 51, word: " So" },
          { start: 51, end: 52, word: " write" },
          { start: 52, end: 53, word: " good" },
          { start: 53, end: 54, word: " CSS." },
        ],
      },
    ]);
    const c1 = chunk(2, 55, 115, [
      {
        start: 0,
        end: 5,
        text: " good css that scales.",
        words: [
          { start: 55, end: 56, word: " good" },
          { start: 56, end: 57, word: " css" },
          { start: 57, end: 58, word: " that" },
          { start: 58, end: 59, word: " scales." },
        ],
      },
    ]);
    const result = stitchChunks([c0, c1]);
    const joined = result.segments.map((s) => s.text.trim()).join(" | ");
    // "good CSS." in prev, "good css" should be dropped from cur, leaving
    // "that scales.".
    expect(joined).toContain("So write good CSS.");
    expect(joined).toContain("that scales.");
    // "css" should not appear after the trim (only "CSS." in prev).
    expect(joined.match(/css/gi)?.length).toBe(1);
  });

  test("drops the next segment entirely when its content is fully subsumed by prev's tail", () => {
    // Chunk N+1's first segment is a strict prefix of what chunk N already
    // ended with. After matching all of cur's words, nothing is left — drop
    // the segment so we don't emit an empty entry.
    const c0 = chunk(1, 0, 60, [
      {
        start: 50,
        end: 56,
        text: " hello world from earth.",
        words: wordsFor(50, 56, "hello world from earth."),
      },
    ]);
    const c1 = chunk(2, 55, 115, [
      {
        start: 0,
        end: 1,
        text: " from earth.",
        words: wordsFor(55, 56, "from earth."),
      },
      {
        start: 5,
        end: 7,
        text: " then mars.",
        words: wordsFor(60, 62, "then mars."),
      },
    ]);
    const result = stitchChunks([c0, c1]);
    const texts = result.segments.map((s) => s.text.trim());
    expect(texts).toContain("hello world from earth.");
    expect(texts).toContain("then mars.");
    // The subsumed segment ("from earth.") must not be emitted as a duplicate
    // or as an empty segment.
    expect(texts.filter((t) => t === "from earth.").length).toBe(0);
    expect(texts.every((t) => t.length > 0)).toBe(true);
  });

  test("keeps adjacent segments whole at a time overlap when word-level data is absent", () => {
    // Without word timestamps we can't tell duplication from drift, so the
    // conservative thing is to keep both. Risk of a stray repeated word > risk
    // of silently losing content.
    const c0 = chunk(1, 0, 60, [{ start: 50, end: 57, text: " end without word timestamps" }]);
    const c1 = chunk(2, 55, 115, [
      { start: 0, end: 5, text: " replacement content." }, // global 55-60, mid 57.5
    ]);
    const result = stitchChunks([c0, c1]);
    const texts = result.segments.map((s) => s.text.trim());
    expect(texts).toContain("end without word timestamps");
    expect(texts).toContain("replacement content.");
  });
});
