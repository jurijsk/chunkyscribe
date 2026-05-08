import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vite-plus/test";

import { stitchChunks } from "../src/lib/stitch.ts";
import type { ChunkInput } from "../src/lib/stitch.ts";
import type { TranscriptJson, WordTimestamp } from "../src/lib/types.ts";

/**
 * End-to-end invariants for chunk stitching. Two tiers:
 *
 *  1. Synthetic chunks covering the real-world seam patterns (always runs):
 *     duplicated phrase, transcription drift, VAD gap at chunk start,
 *     non-overlapping segments, etc.
 *
 *  2. Real-data sweep over any project under `projects/*` that has
 *     transcribed chunks. Auto-skips when none exist (e.g. CI).
 *
 * The two invariants asserted:
 *
 *   - **No duplication at seams.** For every pair of adjacent output
 *     segments that overlap in time, their words must share no matching
 *     suffix=prefix sequence (after the same normalisation `stitch.ts`
 *     uses internally). This catches dedup regressions.
 *
 *   - **No interior loss.** Every chunk segment whose midpoint is in the
 *     chunk's deep interior (away from both seams by `chunkOverlap`
 *     seconds) must appear verbatim in the output. Segments near a seam
 *     are excluded because dedup is allowed to trim them; deep-interior
 *     segments are not touched by any code path and must survive.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECTS_DIR = path.join(HERE, "..", "projects");

function normWord(w: string): string {
  return w.toLowerCase().replaceAll(/[\s.,!?;:"'“”‘’…—–-]/g, "");
}

/** Mirrors the matching logic inside stitch.ts. */
function matchingPrefixLength(prev: WordTimestamp[], cur: WordTimestamp[]): number {
  const maxK = Math.min(prev.length, cur.length);
  for (let k = maxK; k >= 1; k--) {
    let match = true;
    for (let i = 0; i < k; i++) {
      const p = normWord(prev[prev.length - k + i]!.word);
      const c = normWord(cur[i]!.word);
      if (!p || !c || p !== c) {
        match = false;
        break;
      }
    }
    if (match) return k;
  }
  return 0;
}

interface Invariants {
  segments: TranscriptJson["segments"];
  chunks: ChunkInput[];
  /** Overlap distance from each chunk edge that's considered "near a seam". */
  seamBuffer: number;
}

function assertNoSeamDuplication({ segments }: Invariants): void {
  for (let i = 1; i < segments.length; i++) {
    const prev = segments[i - 1]!;
    const cur = segments[i]!;
    if (cur.start >= prev.end) continue; // no time overlap
    if (!prev.words || !cur.words || prev.words.length === 0 || cur.words.length === 0) continue;
    const k = matchingPrefixLength(prev.words, cur.words);
    expect(
      k,
      `seam duplication: "${prev.text.trim().slice(-50)}" / "${cur.text.trim().slice(0, 50)}"`,
    ).toBe(0);
  }
}

function assertNoInteriorLoss({ segments, chunks, seamBuffer }: Invariants): void {
  const outputTexts = new Set(segments.map((s) => s.text.trim()));
  for (const c of chunks) {
    for (const seg of c.json.segments) {
      const start = seg.start + c.globalStart;
      const end = seg.end + c.globalStart;
      const mid = (start + end) / 2;
      const interior = mid >= c.globalStart + seamBuffer && mid < c.globalEnd - seamBuffer;
      if (!interior) continue;
      const text = seg.text.trim();
      if (text.length === 0) continue;
      expect(
        outputTexts.has(text),
        `interior segment from chunk ${c.index} lost: "${text.slice(0, 60)}"`,
      ).toBe(true);
    }
  }
}

function chunk(
  index: number,
  globalStart: number,
  globalEnd: number,
  segments: {
    start: number;
    end: number;
    text: string;
    words?: { start: number; end: number; word: string }[];
  }[],
): ChunkInput {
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
        words: s.words ?? [],
      })),
    },
  };
}

function wordsFor(
  globalStart: number,
  globalEnd: number,
  text: string,
): { start: number; end: number; word: string }[] {
  const tokens = text.trim().split(/\s+/);
  const dur = (globalEnd - globalStart) / tokens.length;
  return tokens.map((w, i) => ({
    start: globalStart + i * dur,
    end: globalStart + (i + 1) * dur,
    word: ` ${w}`,
  }));
}

describe("stitchChunks invariants — synthetic seam patterns", () => {
  test("3-chunk run covering duplication, drift, and VAD gap survives both invariants", () => {
    // Chunks: [0,60], [55,115], [110,170]. Step 55, overlap 5.
    // Seam 1 (chunk1↔2): duplicated phrase ("Another thing,") in both chunks'
    //   transcriptions of the overlap audio.
    // Seam 2 (chunk2↔3): drift — chunk 2 ends with "their projects.", chunk 3
    //   starts with "I feel like" at global 110. No content match.
    // Chunk 3 also has VAD gap at its head: first segment doesn't start
    // until local 8 (= global 118), so chunk 2's tail must be preserved.
    const c0 = chunk(1, 0, 60, [
      {
        start: 5,
        end: 12,
        text: " interior content of chunk one.",
        words: wordsFor(5, 12, "interior content of chunk one."),
      },
      {
        start: 49,
        end: 56.7,
        text: " Tight units. Another thing,",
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
      {
        start: 20,
        end: 27,
        text: " interior content of chunk two.",
        words: wordsFor(75, 82, "interior content of chunk two."),
      },
      {
        start: 53,
        end: 56,
        text: " will have in their projects.",
        words: [
          { start: 108.0, end: 108.4, word: " will" },
          { start: 108.4, end: 108.7, word: " have" },
          { start: 108.7, end: 109.0, word: " in" },
          { start: 110.1, end: 110.3, word: " their" },
          { start: 110.3, end: 111.0, word: " projects." },
        ],
      },
    ]);
    const c2 = chunk(3, 110, 170, [
      // VAD gap: nothing transcribed for first 8 seconds of this chunk.
      {
        start: 8,
        end: 12,
        text: " I feel like it's less of an issue.",
        words: wordsFor(118, 122, "I feel like it's less of an issue."),
      },
      {
        start: 30,
        end: 38,
        text: " interior content of chunk three.",
        words: wordsFor(140, 148, "interior content of chunk three."),
      },
    ]);
    const stitched = stitchChunks([c0, c1, c2]);

    assertNoSeamDuplication({ segments: stitched.segments, chunks: [c0, c1, c2], seamBuffer: 5 });
    assertNoInteriorLoss({ segments: stitched.segments, chunks: [c0, c1, c2], seamBuffer: 5 });

    // Bonus: explicit checks for the specific seam outcomes.
    const joined = stitched.segments.map((s) => s.text.trim()).join(" | ");
    expect(joined.match(/Another thing,/g)?.length).toBe(1);
    expect(joined).toContain("their projects.");
    expect(joined).toContain("I feel like");
  });

  test("non-overlapping chunks: every segment present, no duplication possible", () => {
    const c0 = chunk(1, 0, 60, [
      { start: 5, end: 8, text: " a", words: wordsFor(5, 8, "a") },
      { start: 30, end: 32, text: " b", words: wordsFor(30, 32, "b") },
    ]);
    const c1 = chunk(2, 55, 115, [
      { start: 20, end: 22, text: " c", words: wordsFor(75, 77, "c") },
      { start: 40, end: 42, text: " d", words: wordsFor(95, 97, "d") },
    ]);
    const stitched = stitchChunks([c0, c1]);
    assertNoSeamDuplication({ segments: stitched.segments, chunks: [c0, c1], seamBuffer: 5 });
    assertNoInteriorLoss({ segments: stitched.segments, chunks: [c0, c1], seamBuffer: 5 });
  });
});

interface RealProject {
  name: string;
  chunks: ChunkInput[];
  chunkOverlap: number;
}

function loadRealProjects(): RealProject[] {
  if (!existsSync(PROJECTS_DIR)) return [];
  const out: RealProject[] = [];
  for (const name of readdirSync(PROJECTS_DIR)) {
    const dir = path.join(PROJECTS_DIR, name);
    const chunksDir = path.join(dir, "temp", "chunks");
    const yaml = path.join(dir, "project.yaml");
    if (!existsSync(chunksDir) || !existsSync(yaml)) continue;
    const yamlText = readFileSync(yaml, "utf8");
    const chunkSeconds = Number(/chunk_seconds:\s*(\d+)/.exec(yamlText)?.[1] ?? 60);
    const chunkOverlap = Number(/chunk_overlap:\s*(\d+)/.exec(yamlText)?.[1] ?? 5);
    const step = chunkSeconds - chunkOverlap;

    const files = readdirSync(chunksDir)
      .filter((f) => /^\d+\.json$/.test(f))
      .sort();
    if (files.length < 2) continue;

    const chunks: ChunkInput[] = [];
    for (const f of files) {
      const idx = Number.parseInt(f.replace(/\.json$/, ""), 10);
      const start = (idx - 1) * step;
      const end = start + chunkSeconds;
      const json = JSON.parse(readFileSync(path.join(chunksDir, f), "utf8")) as TranscriptJson;
      chunks.push({ index: idx, globalStart: start, globalEnd: end, json });
    }
    out.push({ name, chunks, chunkOverlap });
  }
  return out;
}

const realProjects = loadRealProjects();

describe.skipIf(realProjects.length === 0)(
  "stitchChunks invariants — real project chunks (skipped without local data)",
  () => {
    for (const { name, chunks, chunkOverlap } of realProjects) {
      describe(`project: ${name} (${chunks.length} chunks)`, () => {
        const stitched = stitchChunks(chunks);

        test("no duplicated word phrase at any seam", () => {
          assertNoSeamDuplication({
            segments: stitched.segments,
            chunks,
            seamBuffer: chunkOverlap,
          });
        });

        test("every chunk's deep-interior segments survive in the output", () => {
          assertNoInteriorLoss({
            segments: stitched.segments,
            chunks,
            seamBuffer: chunkOverlap,
          });
        });
      });
    }
  },
);
