import { describe, expect, test } from "vite-plus/test";

import { formatMissingReport, type ToolsCheckResult } from "../src/lib/tools-check.ts";
import type { ToolSpec } from "../src/lib/tools-spec.ts";
import { formatInstallReport, type InstallResult } from "../src/lib/tools-install.ts";

const ytDlp: ToolSpec = {
  id: "yt-dlp",
  expectedPath: "/repo/tools/yt-dlp.exe",
  downloadUrl: "https://example/yt-dlp.exe",
  kind: "exe",
  description: "yt-dlp — pulls audio from YouTube URLs.",
  manualInstructions: "Save yt-dlp.exe to tools/yt-dlp.exe.",
};

const ffmpeg: ToolSpec = {
  id: "ffmpeg",
  expectedPath: "/repo/tools/ffmpeg.exe",
  downloadUrl: "https://example/ffmpeg.zip",
  kind: "zip",
  description: "ffmpeg — splits chunks and probes audio duration.",
  manualInstructions: "Extract bin/ffmpeg.exe to tools/ffmpeg.exe.",
};

describe("formatMissingReport", () => {
  test("flags every missing tool with its description and a relative path", () => {
    const result: ToolsCheckResult = {
      toolsDir: "/repo/tools",
      present: [],
      missing: [ytDlp, ffmpeg],
    };
    const out = formatMissingReport(result);
    expect(out).toContain("/repo/tools");
    expect(out).toContain("yt-dlp.exe");
    expect(out).toContain("yt-dlp — pulls audio from YouTube URLs.");
    expect(out).toContain("ffmpeg.exe");
    expect(out).toContain("ffmpeg — splits chunks and probes audio duration.");
  });

  test("returns a clean all-present message when nothing is missing", () => {
    const out = formatMissingReport({
      toolsDir: "/repo/tools",
      present: [ytDlp, ffmpeg],
      missing: [],
    });
    expect(out).toContain("All required tools present");
    expect(out).toContain("/repo/tools");
  });
});

describe("formatInstallReport", () => {
  test("groups results by status with manual instructions for unfinished items", () => {
    const results: InstallResult[] = [
      { tool: ytDlp, status: "ok" },
      { tool: ffmpeg, status: "manual" },
    ];
    const out = formatInstallReport(results);
    expect(out).toContain("Installed automatically");
    expect(out).toContain("✔ yt-dlp");
    expect(out).toContain("Need manual install");
    expect(out).toContain("ffmpeg");
    expect(out).toContain("Extract bin/ffmpeg.exe to tools/ffmpeg.exe.");
  });

  test("surfaces the failure reason when a download errored out", () => {
    const results: InstallResult[] = [
      { tool: ytDlp, status: "failed", error: "HTTP 503 fetching upstream" },
    ];
    const out = formatInstallReport(results);
    expect(out).toContain("Failed");
    expect(out).toContain("yt-dlp");
    expect(out).toContain("HTTP 503 fetching upstream");
    // Manual fallback instructions should be shown so the user can recover.
    expect(out).toContain("Save yt-dlp.exe to tools/yt-dlp.exe.");
  });
});
