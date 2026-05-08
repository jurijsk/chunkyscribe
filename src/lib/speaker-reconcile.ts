import type { TranscriptSegment } from "./types.ts";

export interface ReconcileChunk {
  /** 1-based chunk index (matches plan.index). */
  index: number;
  globalStart: number;
  globalEnd: number;
  /** Segments with chunk-LOCAL timestamps and chunk-LOCAL speaker labels. */
  segments: TranscriptSegment[];
}

export interface ReconcileOptions {
  /** Known total speaker count. When set, canonical-label allocation is
   *  capped at this number: trailing locals (no overlap evidence) are reused
   *  from existing canonicals rather than minting fresh ones. Highly
   *  recommended for podcasts/interviews where you know the speaker count. */
  numSpeakers?: number;
}

export interface ReconcileResult {
  /** chunkIndex -> (localLabel -> canonicalLabel). */
  mapping: Map<number, Map<string, string>>;
  /** Number of distinct canonical speakers in the final output. */
  canonicalCount: number;
}

interface SpeakerInterval {
  speaker: string;
  start: number;
  end: number;
}

/**
 * Reconcile per-chunk speaker labels into globally-consistent canonical
 * labels. We use the audio overlap between adjacent chunks: when both chunks
 * cover the same global timestamp, they should attribute that speech to the
 * same speaker, even if they used different local labels.
 *
 * Algorithm:
 *   1. Chunk 1's labels are taken as canonical.
 *   2. For each subsequent chunk, build a co-occurrence matrix vs the
 *      previous chunk's canonicals over the global overlap region.
 *   3. **Optimal assignment** (brute force over permutations — speakers per
 *      chunk are tiny, typically ≤ 3) maps current-chunk locals to
 *      previous-chunk canonicals to maximize total overlap-time score.
 *      Replaces the older greedy approach which could grab the best match
 *      for one local and starve the rest.
 *   4. Remaining locals (no overlap evidence): try name match first, then
 *      — if `numSpeakers` is set and we'd exceed it — reuse an unused
 *      previous canonical, else mint a fresh canonical.
 *
 * The `numSpeakers` cap is what stops a 5-second overlap from blowing up
 * canonical count when one speaker dominates the seam: the OTHER speaker
 * gets no overlap evidence, but with the cap we know they must be one of
 * the existing canonicals, so we pick the unused one rather than spawning
 * a phantom new speaker on every chunk transition.
 */
export function reconcileSpeakers(
  chunks: ReconcileChunk[],
  options: ReconcileOptions = {},
): ReconcileResult {
  const sorted = [...chunks].sort((a, b) => a.index - b.index);
  const mapping = new Map<number, Map<string, string>>();
  if (sorted.length === 0) return { mapping, canonicalCount: 0 };

  // Chunk 0: canonical = local.
  const firstSpeakers = collectSpeakers(sorted[0]!.segments);
  const firstMap = new Map<string, string>();
  for (const s of firstSpeakers) firstMap.set(s, s);
  mapping.set(sorted[0]!.index, firstMap);

  const canonicalSet = new Set<string>(firstMap.values());
  // Insertion-ordered list of every canonical seen so far. Used as the
  // candidate pool for both the optimal-assignment search and the
  // numSpeakers-cap fallback. If we restricted ourselves to the previous
  // chunk's canonicals only, a chunk with one speaker would erase the
  // OTHER canonical from consideration for the chunk after it.
  const allCanonicals: string[] = uniquePreserveOrder(Array.from(firstMap.values()));
  let nextNewIdx = canonicalSet.size;
  const numSpeakers = options.numSpeakers;

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const cur = sorted[i]!;
    const overlapStart = Math.max(prev.globalStart, cur.globalStart);
    const overlapEnd = Math.min(prev.globalEnd, cur.globalEnd);

    const prevMap = mapping.get(prev.index)!;
    const curLabels = collectSpeakers(cur.segments);

    // Score: curLocal -> canonical -> overlap duration in seconds.
    const canonScore = new Map<string, Map<string, number>>();
    if (overlapEnd > overlapStart) {
      const cooc = cooccurrence(prev, cur, overlapStart, overlapEnd);
      for (const [curLocal, prevScores] of cooc) {
        const inner = new Map<string, number>();
        for (const [prevLocal, dur] of prevScores) {
          const canon = prevMap.get(prevLocal) ?? prevLocal;
          inner.set(canon, (inner.get(canon) ?? 0) + dur);
        }
        canonScore.set(curLocal, inner);
      }
    }

    const optimal = optimalAssignment(curLabels, allCanonicals, canonScore, 0.4);

    const curMap = new Map<string, string>();
    const usedCanonicals = new Set<string>();
    for (const [local, canon] of optimal) {
      if (!canon) continue;
      curMap.set(local, canon);
      usedCanonicals.add(canon);
    }

    // Trailing: handle locals not assigned by optimal (no usable overlap).
    for (const s of curLabels) {
      if (curMap.has(s)) continue;

      // 1. Name match: same local label as prev chunk → reuse its canonical.
      const fromPrev = prevMap.get(s);
      if (fromPrev && !usedCanonicals.has(fromPrev)) {
        curMap.set(s, fromPrev);
        usedCanonicals.add(fromPrev);
        continue;
      }

      // 2. numSpeakers cap: when known and full, pick an unused canonical
      // from the global pool instead of allocating a fresh one. The chunk
      // almost certainly has the same speakers as before; the "new" local
      // label is just a relabel.
      if (numSpeakers !== undefined && canonicalSet.size >= numSpeakers) {
        const unused = allCanonicals.find((c) => !usedCanonicals.has(c));
        if (unused) {
          curMap.set(s, unused);
          usedCanonicals.add(unused);
          continue;
        }
      }

      // 3. Fresh canonical.
      const newLabel = nextCanonicalLabel(canonicalSet, () => nextNewIdx++);
      curMap.set(s, newLabel);
      canonicalSet.add(newLabel);
      allCanonicals.push(newLabel);
      usedCanonicals.add(newLabel);
    }
    mapping.set(cur.index, curMap);
  }

  return { mapping, canonicalCount: canonicalSet.size };
}

/**
 * Apply a reconciliation mapping: returns a new copy of `segments` with each
 * speaker rewritten to its canonical label.
 */
export function applyReconciliation(
  segments: TranscriptSegment[],
  chunkIndex: number,
  mapping: ReconcileResult["mapping"],
): TranscriptSegment[] {
  const localMap = mapping.get(chunkIndex);
  if (!localMap) return segments;
  return segments.map((seg) => {
    if (!seg.speaker) return seg;
    const canon = localMap.get(seg.speaker);
    return canon ? { ...seg, speaker: canon } : seg;
  });
}

/**
 * Brute-force optimal one-to-one assignment of `curLabels` to a subset of
 * `prevCanonicals` that maximizes the total score, with a per-edge floor
 * (`threshold`) below which an edge is treated as no evidence. Labels with
 * no above-threshold edge are left unassigned (caller handles them).
 *
 * Speakers per chunk are tiny (≤ ~4 in real podcasts), so the search tree
 * stays small. If you ever feed this hundreds of speakers, swap in
 * Hungarian/Kuhn-Munkres.
 */
function optimalAssignment(
  curLabels: string[],
  prevCanonicals: string[],
  scores: Map<string, Map<string, number>>,
  threshold: number,
): Map<string, string | undefined> {
  const result = new Map<string, string | undefined>();
  for (const l of curLabels) result.set(l, undefined);
  if (curLabels.length === 0 || prevCanonicals.length === 0) return result;

  let best: { score: number; assign: (string | undefined)[] } = {
    score: -Infinity,
    assign: curLabels.map(() => undefined),
  };
  const current: (string | undefined)[] = curLabels.map(() => undefined);
  const used = new Set<string>();

  function recurse(idx: number, runningScore: number): void {
    if (idx >= curLabels.length) {
      if (runningScore > best.score) {
        best = { score: runningScore, assign: [...current] };
      }
      return;
    }
    // Skip this label.
    current[idx] = undefined;
    recurse(idx + 1, runningScore);

    // Try each unused candidate above threshold.
    const inner = scores.get(curLabels[idx]!);
    if (inner) {
      for (const [canon, score] of inner) {
        if (score < threshold) continue;
        if (used.has(canon)) continue;
        used.add(canon);
        current[idx] = canon;
        recurse(idx + 1, runningScore + score);
        used.delete(canon);
        current[idx] = undefined;
      }
    }
  }
  recurse(0, 0);

  for (let i = 0; i < curLabels.length; i++) {
    result.set(curLabels[i]!, best.assign[i]);
  }
  return result;
}

function collectSpeakers(segments: TranscriptSegment[]): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const seg of segments) {
    if (seg.speaker && !seen.has(seg.speaker)) {
      seen.add(seg.speaker);
      order.push(seg.speaker);
    }
  }
  return order;
}

function uniquePreserveOrder(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of items) {
    if (seen.has(x)) continue;
    seen.add(x);
    out.push(x);
  }
  return out;
}

function nextCanonicalLabel(existing: Set<string>, idxGen: () => number): string {
  for (;;) {
    const candidate = `SPEAKER_${String(idxGen()).padStart(2, "0")}`;
    if (!existing.has(candidate)) return candidate;
  }
}

function intervalsInRegion(
  chunk: ReconcileChunk,
  regionStart: number,
  regionEnd: number,
): SpeakerInterval[] {
  const intervals: SpeakerInterval[] = [];
  for (const seg of chunk.segments) {
    if (!seg.speaker) continue;
    const segGlobalStart = seg.start + chunk.globalStart;
    const segGlobalEnd = seg.end + chunk.globalStart;
    const start = Math.max(segGlobalStart, regionStart);
    const end = Math.min(segGlobalEnd, regionEnd);
    if (end > start) intervals.push({ speaker: seg.speaker, start, end });
  }
  return intervals.sort((a, b) => a.start - b.start);
}

/**
 * Co-occurrence durations for the overlap region: returns a map keyed by the
 * CURRENT chunk's local label, whose value is a map keyed by the PREVIOUS
 * chunk's local label, holding the total duration both labels are
 * simultaneously active.
 */
function cooccurrence(
  prev: ReconcileChunk,
  cur: ReconcileChunk,
  regionStart: number,
  regionEnd: number,
): Map<string, Map<string, number>> {
  const prevIntervals = intervalsInRegion(prev, regionStart, regionEnd);
  const curIntervals = intervalsInRegion(cur, regionStart, regionEnd);
  const result = new Map<string, Map<string, number>>();
  for (const ci of curIntervals) {
    for (const pi of prevIntervals) {
      const start = Math.max(ci.start, pi.start);
      const end = Math.min(ci.end, pi.end);
      if (end <= start) continue;
      const dur = end - start;
      let inner = result.get(ci.speaker);
      if (!inner) {
        inner = new Map();
        result.set(ci.speaker, inner);
      }
      inner.set(pi.speaker, (inner.get(pi.speaker) ?? 0) + dur);
    }
  }
  return result;
}
