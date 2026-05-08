import { describe, expect, test } from "vite-plus/test";

import {
  loadProjectMeta,
  mergeSpeakers,
  parseProjectYaml,
  relativizeForMeta,
  renderProjectYaml,
} from "../src/lib/project-meta.ts";

describe("renderProjectYaml", () => {
  test("URL source: full metadata round-trips", () => {
    const yaml = renderProjectYaml({
      createdAt: "2026-05-08T12:34:56Z",
      source: {
        url: "https://www.youtube.com/watch?v=abc123",
        title: "Title with: a colon",
        duration: "1:02:05",
      },
      options: {
        pipeline: { chunked: true, chunkSeconds: 60, chunkOverlap: 5 },
        whisper: { model: "large-v3", diarize: "reverb_v2", language: "en" },
      },
      outputs: {
        audio: "./audio.m4a",
        json: "./audio.json",
        srt: "./audio.srt",
        txt: "./audio.txt",
        transcriptTxt: "./audio.transcript.txt",
        transcriptMd: "./audio.transcript.md",
      },
    });

    expect(yaml).toMatch(/^# yaml-language-server/);
    expect(yaml).toContain('url: "https://www.youtube.com/watch?v=abc123"');
    expect(yaml).toContain('title: "Title with: a colon"');
    expect(yaml).toContain('duration: "1:02:05"');
    expect(yaml).toContain("model: large-v3");
    expect(yaml).toContain("transcript_md: ./audio.transcript.md");
  });

  test("file source: minimal metadata, undefined fields are omitted", () => {
    const yaml = renderProjectYaml({
      createdAt: "2026-05-08T00:00:00Z",
      source: {
        path: "C:\\polygon\\OTHER\\video-to-text\\projects\\foo\\foo.mp4",
        title: "foo",
      },
      options: { whisper: { model: "medium", diarize: "reverb_v2" } },
    });

    expect(yaml).toContain("foo.mp4");
    expect(yaml).toContain("title: foo");
    expect(yaml).not.toMatch(/\nlanguage:/);
    expect(yaml).not.toMatch(/\noutputs:/);
  });

  test("strings that look like reserved words or bare numbers get quoted", () => {
    const yaml = renderProjectYaml({
      createdAt: "2026-05-08T00:00:00Z",
      source: { path: "/tmp/yes.mp4", title: "yes" },
      options: { whisper: { model: "123", diarize: "reverb_v2" } },
    });
    expect(yaml).toContain('title: "yes"');
    expect(yaml).toContain('model: "123"');
  });
});

describe("relativizeForMeta", () => {
  test("returns ./relative form for paths inside the project dir", () => {
    expect(relativizeForMeta("/a/b", "/a/b/c.txt")).toBe("./c.txt");
    expect(relativizeForMeta("/a/b", "/a/b/sub/c.txt")).toBe("./sub/c.txt");
  });
});

describe("speakers section", () => {
  test("renders the speakers map with sorted, unquoted keys and quoted-when-needed values", () => {
    const yaml = renderProjectYaml({
      createdAt: "2026-05-08T00:00:00Z",
      source: { path: "/tmp/foo.mp4", title: "foo" },
      speakers: {
        SPEAKER_01: "Scott Talinsky",
        SPEAKER_00: "Wes",
      },
    });
    // Section header present.
    expect(yaml).toContain("speakers:");
    // Keys are emitted verbatim (no camelCase or quoting), in sorted order.
    const idx00 = yaml.indexOf("SPEAKER_00:");
    const idx01 = yaml.indexOf("SPEAKER_01:");
    expect(idx00).toBeGreaterThan(0);
    expect(idx01).toBeGreaterThan(idx00); // sorted
    // Plain names render unquoted; names containing only spaces between words don't need quoting.
    expect(yaml).toMatch(/SPEAKER_00:\s+Wes/);
    expect(yaml).toMatch(/SPEAKER_01:\s+Scott Talinsky/);
  });

  test("round-trips through parseProjectYaml without camelizing speaker keys", () => {
    const yaml = renderProjectYaml({
      createdAt: "2026-05-08T00:00:00Z",
      source: { path: "/tmp/foo.mp4", title: "foo" },
      speakers: {
        SPEAKER_00: "Wes",
        SPEAKER_01: "Scott",
        host_a: "Alice",
      },
    });
    const parsed = parseProjectYaml(yaml) as {
      speakers?: Record<string, unknown>;
    };
    expect(parsed.speakers).toBeDefined();
    expect(parsed.speakers!.SPEAKER_00).toBe("Wes");
    expect(parsed.speakers!.SPEAKER_01).toBe("Scott");
    // Snake_case keys must be preserved here; camelization is suppressed for
    // the speakers subtree because keys are user-chosen labels.
    expect(parsed.speakers!.host_a).toBe("Alice");
    expect(parsed.speakers!.hostA).toBeUndefined();
  });

  test("loadProjectMeta preserves speakers keys verbatim end-to-end", async () => {
    // Write a project.yaml in a temp dir, then load it back.
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const path = await import("node:path");
    const os = await import("node:os");
    const dir = await mkdtemp(path.join(os.tmpdir(), "vtt-meta-test-"));
    const yaml = renderProjectYaml({
      createdAt: "2026-05-08T00:00:00Z",
      source: { path: "/tmp/foo.mp4", title: "foo" },
      speakers: { SPEAKER_00: "Wes", host_a: "Alice" },
    });
    await writeFile(path.join(dir, "project.yaml"), yaml, "utf8");
    const meta = await loadProjectMeta(dir);
    expect(meta?.speakers?.SPEAKER_00).toBe("Wes");
    expect(meta?.speakers?.host_a).toBe("Alice");
  });

  test("section is omitted when speakers is undefined", () => {
    const yaml = renderProjectYaml({
      createdAt: "2026-05-08T00:00:00Z",
      source: { path: "/tmp/foo.mp4", title: "foo" },
    });
    expect(yaml).not.toMatch(/\nspeakers:/);
  });
});

describe("mergeSpeakers", () => {
  test("populates placeholders for new canonicals", () => {
    const merged = mergeSpeakers(undefined, ["SPEAKER_00", "SPEAKER_01"]);
    expect(merged).toEqual({
      SPEAKER_00: "SPEAKER_00",
      SPEAKER_01: "SPEAKER_01",
    });
  });

  test("preserves existing user-edited names", () => {
    const merged = mergeSpeakers({ SPEAKER_00: "Wes" }, ["SPEAKER_00", "SPEAKER_01"]);
    expect(merged.SPEAKER_00).toBe("Wes"); // user edit preserved
    expect(merged.SPEAKER_01).toBe("SPEAKER_01"); // new placeholder
  });

  test("keeps orphan entries (label no longer in transcript)", () => {
    // User had named SPEAKER_02 but reconciliation collapsed to 2 canonicals
    // this run. The name stays — harmless, may reappear next run.
    const merged = mergeSpeakers({ SPEAKER_00: "Wes", SPEAKER_02: "Guest" }, [
      "SPEAKER_00",
      "SPEAKER_01",
    ]);
    expect(merged.SPEAKER_02).toBe("Guest");
    expect(merged.SPEAKER_01).toBe("SPEAKER_01");
  });
});
