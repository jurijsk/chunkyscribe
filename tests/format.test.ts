import { describe, expect, test } from "vite-plus/test";

import {
  formatMarkdown,
  formatSpeakerTxt,
  formatTimestamp,
  groupBySpeaker,
} from "../src/lib/format.ts";
import type { TranscriptJson } from "../src/lib/types.ts";

const FIXTURE: TranscriptJson = {
  language: "en",
  text: "Hello world. Glad to be here. Same here.",
  segments: [
    {
      id: 1,
      start: 0,
      end: 1.5,
      text: " Hello world.",
      speaker: "SPEAKER_00",
    },
    {
      id: 2,
      start: 1.5,
      end: 3.2,
      text: " Glad to be here.",
      speaker: "SPEAKER_00",
    },
    {
      id: 3,
      start: 3.2,
      end: 4.8,
      text: " Same here.",
      speaker: "SPEAKER_01",
    },
    {
      id: 4,
      start: 4.8,
      end: 5.0,
      text: "   ",
      speaker: "SPEAKER_01",
    },
    {
      id: 5,
      start: 65,
      end: 67,
      text: " And later.",
      speaker: "SPEAKER_00",
    },
  ],
};

describe("formatTimestamp", () => {
  test("under an hour: M:SS", () => {
    expect(formatTimestamp(0)).toBe("0:00");
    expect(formatTimestamp(65)).toBe("1:05");
  });

  test("rounds to the nearest second", () => {
    expect(formatTimestamp(59.4)).toBe("0:59");
    expect(formatTimestamp(59.6)).toBe("1:00");
  });

  test("crosses an hour: H:MM:SS", () => {
    expect(formatTimestamp(3661)).toBe("1:01:01");
  });

  test("clamps negatives", () => {
    expect(formatTimestamp(-3)).toBe("0:00");
  });
});

describe("groupBySpeaker", () => {
  test("merges consecutive same-speaker segments", () => {
    const turns = groupBySpeaker(FIXTURE.segments);
    expect(turns).toHaveLength(3);
    expect(turns[0]?.speaker).toBe("SPEAKER_00");
    expect(turns[0]?.text).toBe("Hello world. Glad to be here.");
    expect(turns[0]?.start).toBe(0);
    expect(turns[0]?.end).toBe(3.2);
  });

  test("starts a new turn when the speaker changes", () => {
    const turns = groupBySpeaker(FIXTURE.segments);
    expect(turns[1]?.speaker).toBe("SPEAKER_01");
    expect(turns[1]?.text).toBe("Same here.");
  });

  test("drops blank segments", () => {
    const turns = groupBySpeaker(FIXTURE.segments);
    // SPEAKER_01's whitespace-only segment must not extend the turn or appear in text.
    expect(turns[1]?.end).toBe(4.8);
    expect(turns[1]?.text).not.toMatch(/\s\s/);
  });

  test("buckets missing speaker tags as UNKNOWN", () => {
    const turns = groupBySpeaker([
      { id: 1, start: 0, end: 1, text: " hi" },
      { id: 2, start: 1, end: 2, text: " there", speaker: "" },
    ]);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.speaker).toBe("UNKNOWN");
  });
});

describe("formatSpeakerTxt", () => {
  test("emits one labelled block per turn", () => {
    const txt = formatSpeakerTxt(FIXTURE);
    expect(txt).toContain("[SPEAKER_00] (0:00 – 0:03)");
    expect(txt).toContain("Hello world. Glad to be here.");
    expect(txt).toContain("[SPEAKER_01] (0:03 – 0:05)");
    expect(txt).toContain("[SPEAKER_00] (1:05 – 1:07)");
    // Blocks separated by a blank line.
    expect(txt).toMatch(/\n\n\[SPEAKER_01\]/);
  });

  test("substitutes display names from the speakers map", () => {
    const txt = formatSpeakerTxt(FIXTURE, {
      SPEAKER_00: "Wes",
      SPEAKER_01: "Scott",
    });
    expect(txt).toContain("[Wes] (0:00 – 0:03)");
    expect(txt).toContain("[Scott] (0:03 – 0:05)");
    expect(txt).toContain("[Wes] (1:05 – 1:07)");
    expect(txt).not.toContain("SPEAKER_00");
    expect(txt).not.toContain("SPEAKER_01");
  });

  test("falls through to the canonical label for unmapped or empty entries", () => {
    const txt = formatSpeakerTxt(FIXTURE, {
      SPEAKER_00: "Wes",
      SPEAKER_01: "  ", // whitespace only — treat as not assigned yet
    });
    expect(txt).toContain("[Wes]");
    // SPEAKER_01 wasn't given a real name, so its label survives.
    expect(txt).toContain("[SPEAKER_01]");
  });
});

describe("formatMarkdown", () => {
  test("includes header metadata and section per turn", () => {
    const md = formatMarkdown(FIXTURE, {
      title: "Test Talk",
      sourceUrl: "https://example.com/v",
      channel: "Example",
      uploadDate: "20250304",
      model: "large-v3",
      diarize: "reverb_v2",
      generatedAt: new Date("2026-05-08T00:00:00Z"),
    });
    expect(md).toContain("# Test Talk");
    expect(md).toContain("- Source: <https://example.com/v>");
    expect(md).toContain("- Uploaded: 2025-03-04");
    expect(md).toContain("- Speakers detected: 2");
    expect(md).toContain("## 0:00 – 0:03 · SPEAKER_00");
    expect(md).toContain("## 0:03 – 0:05 · SPEAKER_01");
    expect(md).toContain("## 1:05 – 1:07 · SPEAKER_00");
    // No runs of 3+ blank lines.
    expect(md).not.toMatch(/\n{4,}/);
  });

  test("falls back gracefully without metadata", () => {
    const md = formatMarkdown(FIXTURE);
    expect(md).toContain("# Transcript");
    expect(md).toContain("- Language: en");
  });

  test("substitutes speaker names in section headings when speakers map provided", () => {
    const md = formatMarkdown(FIXTURE, {
      title: "Test Talk",
      speakers: { SPEAKER_00: "Wes", SPEAKER_01: "Scott Talinsky" },
    });
    expect(md).toContain("## 0:00 – 0:03 · Wes");
    expect(md).toContain("## 0:03 – 0:05 · Scott Talinsky");
    expect(md).not.toContain("· SPEAKER_00");
    expect(md).not.toContain("· SPEAKER_01");
  });
});
