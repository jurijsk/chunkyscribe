import { describe, expect, test } from "vite-plus/test";

import type { SpeakerTurn } from "../src/lib/diarize-only.ts";
import { applySpeakers, speakerForWord } from "../src/lib/speaker-map.ts";
import type { TranscriptJson } from "../src/lib/types.ts";

const TURNS: SpeakerTurn[] = [
  { speaker: "SPEAKER_00", start: 0, end: 10 },
  { speaker: "SPEAKER_01", start: 10, end: 20 },
  { speaker: "SPEAKER_00", start: 20, end: 30 },
];

describe("speakerForWord", () => {
  test("word fully inside a turn", () => {
    expect(speakerForWord({ start: 1, end: 2, word: "x" }, TURNS)).toBe("SPEAKER_00");
    expect(speakerForWord({ start: 12, end: 13, word: "y" }, TURNS)).toBe("SPEAKER_01");
  });

  test("word straddling a boundary uses midpoint", () => {
    // 9.5 to 10.5: midpoint = 10, exactly at the boundary; SPEAKER_00 ends at 10 inclusive.
    expect(speakerForWord({ start: 9.5, end: 10.5, word: "x" }, TURNS)).toBe("SPEAKER_00");
    // 10.5 to 11.5: midpoint 11, inside SPEAKER_01.
    expect(speakerForWord({ start: 10.5, end: 11.5, word: "y" }, TURNS)).toBe("SPEAKER_01");
  });

  test("word slightly outside any turn snaps to nearest within 1 second", () => {
    // 30.4 to 30.6: midpoint 30.5, just past last turn (ends at 30). Distance 0.5 ≤ 1.
    expect(speakerForWord({ start: 30.4, end: 30.6, word: "x" }, TURNS)).toBe("SPEAKER_00");
  });

  test("word too far outside any turn returns undefined", () => {
    expect(speakerForWord({ start: 100, end: 101, word: "x" }, TURNS)).toBeUndefined();
  });

  test("empty turns returns undefined", () => {
    expect(speakerForWord({ start: 1, end: 2, word: "x" }, [])).toBeUndefined();
  });
});

describe("applySpeakers", () => {
  test("majority-vote per segment using word timestamps", () => {
    const json: TranscriptJson = {
      language: "en",
      text: "...",
      segments: [
        {
          id: 1,
          start: 8,
          end: 12,
          text: " hello world",
          words: [
            { start: 8.0, end: 8.5, word: " hello" }, // SPEAKER_00
            { start: 9.0, end: 9.5, word: " world" }, // SPEAKER_00
            { start: 11.5, end: 12.0, word: " ok" }, // SPEAKER_01
          ],
        },
      ],
    };
    const result = applySpeakers(json, TURNS);
    expect(result.segments[0]?.speaker).toBe("SPEAKER_00");
  });

  test("falls back to segment midpoint when there are no words", () => {
    const json: TranscriptJson = {
      language: "en",
      text: "",
      segments: [{ id: 1, start: 13, end: 17, text: " x" }],
    };
    const result = applySpeakers(json, TURNS);
    expect(result.segments[0]?.speaker).toBe("SPEAKER_01");
  });
});
