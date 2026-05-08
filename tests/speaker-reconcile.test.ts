import { describe, expect, test } from "vite-plus/test";

import { applyReconciliation, reconcileSpeakers } from "../src/lib/speaker-reconcile.ts";
import type { TranscriptSegment } from "../src/lib/types.ts";

function seg(id: number, speaker: string, start: number, end: number): TranscriptSegment {
  return { id, speaker, start, end, text: " x", words: [] };
}

describe("reconcileSpeakers", () => {
  test("identical labels across chunks: identity mapping", () => {
    const r = reconcileSpeakers([
      { index: 1, globalStart: 0, globalEnd: 10, segments: [seg(1, "SPEAKER_00", 0, 10)] },
      { index: 2, globalStart: 5, globalEnd: 15, segments: [seg(1, "SPEAKER_00", 0, 10)] },
    ]);
    expect(r.mapping.get(1)?.get("SPEAKER_00")).toBe("SPEAKER_00");
    expect(r.mapping.get(2)?.get("SPEAKER_00")).toBe("SPEAKER_00");
    expect(r.canonicalCount).toBe(1);
  });

  test("speaker labels swap across chunks: reconciled correctly", () => {
    // Same audio, but chunk 2 happened to label them in the opposite order.
    const r = reconcileSpeakers([
      {
        index: 1,
        globalStart: 0,
        globalEnd: 10,
        segments: [seg(1, "SPEAKER_00", 0, 5), seg(2, "SPEAKER_01", 5, 10)],
      },
      {
        index: 2,
        globalStart: 5,
        globalEnd: 15,
        segments: [seg(1, "SPEAKER_01", 0, 5), seg(2, "SPEAKER_00", 5, 10)],
      },
    ]);
    // In overlap [5,10]: chunk1.SPEAKER_01 ↔ chunk2.SPEAKER_01.
    expect(r.mapping.get(2)?.get("SPEAKER_01")).toBe("SPEAKER_01");
  });

  test("new speaker absent from overlap gets a fresh canonical label", () => {
    const r = reconcileSpeakers([
      {
        index: 1,
        globalStart: 0,
        globalEnd: 10,
        segments: [seg(1, "SPEAKER_00", 0, 3), seg(2, "SPEAKER_01", 3, 10)],
      },
      {
        index: 2,
        globalStart: 5,
        globalEnd: 15,
        // SPEAKER_00 in chunk 2 is the same person as SPEAKER_01 in chunk 1
        // (talking through the overlap). SPEAKER_01 in chunk 2 is a NEW person.
        segments: [seg(1, "SPEAKER_00", 0, 5), seg(2, "SPEAKER_01", 5, 10)],
      },
    ]);
    expect(r.mapping.get(2)?.get("SPEAKER_00")).toBe("SPEAKER_01");
    expect(r.mapping.get(2)?.get("SPEAKER_01")).not.toBe("SPEAKER_01");
    expect(r.canonicalCount).toBeGreaterThanOrEqual(3);
  });

  test("empty input returns empty mapping", () => {
    const r = reconcileSpeakers([]);
    expect(r.canonicalCount).toBe(0);
    expect(r.mapping.size).toBe(0);
  });

  test("numSpeakers caps canonical count: trailing local reuses unused canonical", () => {
    // Reproduces production behaviour: 2-speaker podcast, 5 s overlap
    // dominated by ONE speaker. The OTHER speaker has no overlap evidence
    // and would normally get a phantom new canonical. With numSpeakers=2,
    // we instead reuse the existing unused canonical (the only sensible
    // option when we know there are exactly 2 people).
    const r = reconcileSpeakers(
      [
        {
          index: 1,
          globalStart: 0,
          globalEnd: 60,
          // SPEAKER_00 only in the overlap region [55,60].
          segments: [
            seg(1, "SPEAKER_00", 0, 30),
            seg(2, "SPEAKER_01", 30, 50),
            seg(3, "SPEAKER_00", 55, 60),
          ],
        },
        {
          index: 2,
          globalStart: 55,
          globalEnd: 115,
          // chunk 2 SPEAKER_00 takes overlap; SPEAKER_01 only appears later.
          segments: [
            seg(1, "SPEAKER_00", 0, 5), // global 55-60, in overlap
            seg(2, "SPEAKER_01", 10, 30), // global 65-85, NO overlap evidence
          ],
        },
      ],
      { numSpeakers: 2 },
    );
    expect(r.canonicalCount).toBe(2);
    // Both chunk-2 locals must map to the original two canonicals.
    const ch2 = r.mapping.get(2)!;
    const canonicals = new Set(ch2.values());
    expect(canonicals.size).toBe(2);
    expect(canonicals.has("SPEAKER_00")).toBe(true);
    expect(canonicals.has("SPEAKER_01")).toBe(true);
  });

  test("single-speaker chunk in the middle does not drop the OTHER canonical from view", () => {
    // Production bug: when a chunk has only ONE local speaker, the previous
    // implementation only carried that chunk's canonicals forward to the next
    // chunk. The OTHER canonical (still real, just silent for one chunk) was
    // unreachable, so the next chunk would mint a phantom new canonical and
    // total speaker count would grow past numSpeakers.
    const r = reconcileSpeakers(
      [
        {
          index: 1,
          globalStart: 0,
          globalEnd: 60,
          segments: [seg(1, "SPEAKER_00", 0, 30), seg(2, "SPEAKER_01", 30, 60)],
        },
        {
          index: 2,
          globalStart: 55,
          globalEnd: 115,
          // Only ONE speaker active in this whole chunk.
          segments: [seg(1, "SPEAKER_00", 0, 60)],
        },
        {
          index: 3,
          globalStart: 110,
          globalEnd: 170,
          // Both speakers back. The previously-silent one ("SPEAKER_01"
          // canonically) has no overlap evidence with chunk 2. With the cap
          // we must still recognise it as the existing OTHER canonical.
          segments: [
            seg(1, "SPEAKER_00", 0, 5), // in overlap with chunk 2
            seg(2, "SPEAKER_01", 30, 60), // out of overlap, no evidence
          ],
        },
      ],
      { numSpeakers: 2 },
    );
    expect(r.canonicalCount).toBe(2);
    const ch3 = r.mapping.get(3)!;
    const canonicals = new Set(ch3.values());
    expect(canonicals.size).toBe(2);
    expect(canonicals.has("SPEAKER_00")).toBe(true);
    expect(canonicals.has("SPEAKER_01")).toBe(true);
  });

  test("optimal assignment: tie-broken to maximize total overlap score (no greedy starvation)", () => {
    // Greedy could grab the higher-scoring edge for one local and starve
    // the other. Bipartite optimum picks the assignment that maximizes the
    // SUM of scores. Here {00→A, 01→B} = 3 vs {00→B, 01→A} = 4.
    const r = reconcileSpeakers([
      {
        index: 1,
        globalStart: 0,
        globalEnd: 10,
        segments: [seg(1, "A", 0, 4), seg(2, "B", 4, 10)],
      },
      {
        index: 2,
        globalStart: 0,
        globalEnd: 10,
        // ch2.SPEAKER_00 active in [0,3] and [5,7] — overlaps A 3 s, B 2 s.
        // ch2.SPEAKER_01 active in [4,8] — overlaps B 4 s.
        // Greedy would take 00→A (=3) and 01→B (=4) = 7.
        // 00→B (=2) and 01→? not assignable — total smaller. So expected
        // best is 00→A, 01→B.
        segments: [
          seg(1, "SPEAKER_00", 0, 3),
          seg(2, "SPEAKER_01", 4, 8),
          seg(3, "SPEAKER_00", 5, 7),
        ],
      },
    ]);
    const ch2 = r.mapping.get(2)!;
    expect(ch2.get("SPEAKER_00")).toBe("A");
    expect(ch2.get("SPEAKER_01")).toBe("B");
  });
});

describe("applyReconciliation", () => {
  test("rewrites speaker labels per the chunk's mapping", () => {
    const segs = [seg(1, "SPEAKER_00", 0, 5), seg(2, "SPEAKER_01", 5, 10)];
    const mapping = new Map([
      [
        1,
        new Map([
          ["SPEAKER_00", "SPEAKER_X"],
          ["SPEAKER_01", "SPEAKER_Y"],
        ]),
      ],
    ]);
    const out = applyReconciliation(segs, 1, mapping);
    expect(out[0]?.speaker).toBe("SPEAKER_X");
    expect(out[1]?.speaker).toBe("SPEAKER_Y");
  });

  test("unmapped chunk is left untouched", () => {
    const segs = [seg(1, "SPEAKER_00", 0, 5)];
    const mapping = new Map([[1, new Map([["SPEAKER_00", "SPEAKER_X"]])]]);
    const out = applyReconciliation(segs, 99, mapping);
    expect(out[0]?.speaker).toBe("SPEAKER_00");
  });
});
