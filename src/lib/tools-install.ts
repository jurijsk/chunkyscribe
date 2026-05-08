import { createWriteStream } from "node:fs";
import { mkdir, unlink } from "node:fs/promises";
import https from "node:https";
import path from "node:path";
import { pipeline } from "node:stream/promises";

import type { ToolSpec } from "./tools-spec.ts";

export interface InstallResult {
  tool: ToolSpec;
  /** "ok" — file is in place after this call.
   *  "manual" — auto-install isn't possible (archive); we printed instructions.
   *  "failed" — we tried and it didn't work; `error` has the reason. */
  status: "ok" | "manual" | "failed";
  error?: string;
}

/**
 * Try to auto-install each missing tool. Direct .exe downloads are fetched
 * straight to the expected path. Archive kinds (zip / 7z) are treated as
 * manual: we don't bundle an extractor, and silently driving the user's
 * 7z install creates more confusion than it saves. Manual instructions for
 * those are returned in the result so the caller can print them in one shot.
 *
 * Each attempt is reported live to the given write stream (defaults to
 * stdout) so a slow ~3 GB faster-whisper-xxl-style download doesn't look
 * frozen.
 */
export async function installTools(
  missing: ToolSpec[],
  out: NodeJS.WritableStream = process.stdout,
): Promise<InstallResult[]> {
  const results: InstallResult[] = [];
  for (const tool of missing) {
    out.write(`\n> Installing ${tool.id} (${tool.kind})\n`);
    if (tool.kind === "exe") {
      try {
        await mkdir(path.dirname(tool.expectedPath), { recursive: true });
        await downloadFile(tool.downloadUrl, tool.expectedPath, out);
        out.write(`  ✔ saved to ${tool.expectedPath}\n`);
        results.push({ tool, status: "ok" });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        out.write(`  ✗ download failed: ${msg}\n`);
        // Best-effort: clean up a half-written file.
        try {
          await unlink(tool.expectedPath);
        } catch {
          /* ignore */
        }
        results.push({ tool, status: "failed", error: msg });
      }
    } else {
      // zip / 7z — manual.
      out.write(`  · auto-install not supported for ${tool.kind} archives — manual step needed.\n`);
      results.push({ tool, status: "manual" });
    }
  }
  return results;
}

/**
 * Format a follow-up message after `installTools` finishes. Lists what
 * succeeded, what needs manual action (with instructions), and what failed.
 */
export function formatInstallReport(results: InstallResult[]): string {
  const ok = results.filter((r) => r.status === "ok");
  const manual = results.filter((r) => r.status === "manual");
  const failed = results.filter((r) => r.status === "failed");

  const lines: string[] = [];
  if (ok.length > 0) {
    lines.push("Installed automatically:");
    for (const r of ok) lines.push(`  ✔ ${r.tool.id}`);
    lines.push("");
  }
  if (manual.length > 0) {
    lines.push("Need manual install:");
    for (const r of manual) {
      lines.push(`  • ${r.tool.id} — ${r.tool.description}`);
      for (const line of r.tool.manualInstructions.split("\n")) {
        lines.push(`      ${line}`);
      }
      lines.push("");
    }
  }
  if (failed.length > 0) {
    lines.push("Failed (please retry or install manually):");
    for (const r of failed) {
      lines.push(`  ✗ ${r.tool.id} — ${r.error ?? "unknown error"}`);
      for (const line of r.tool.manualInstructions.split("\n")) {
        lines.push(`      ${line}`);
      }
      lines.push("");
    }
  }
  return lines.join("\n").trimEnd();
}

/** Stream a URL to a local file. Follows up to 5 redirects. Reports byte
 *  progress on the given stream every ~5 MB so big downloads don't look
 *  frozen. */
async function downloadFile(
  url: string,
  destPath: string,
  out: NodeJS.WritableStream,
  redirectsLeft = 5,
): Promise<void> {
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    const req = https.get(url, (res) => resolve(res));
    req.on("error", reject);
  });
  const status = response.statusCode ?? 0;
  if (status >= 300 && status < 400 && response.headers.location) {
    response.resume(); // drain the redirect body
    if (redirectsLeft <= 0) {
      throw new Error(`Too many redirects fetching ${url}`);
    }
    return downloadFile(response.headers.location, destPath, out, redirectsLeft - 1);
  }
  if (status !== 200) {
    response.resume();
    throw new Error(`HTTP ${status} fetching ${url}`);
  }

  const total = Number(response.headers["content-length"] ?? 0);
  let received = 0;
  let lastReported = 0;
  response.on("data", (chunk: Buffer) => {
    received += chunk.length;
    if (received - lastReported >= 5 * 1024 * 1024) {
      lastReported = received;
      const progress =
        total > 0
          ? `${((received / total) * 100).toFixed(1)}% (${formatBytes(received)} / ${formatBytes(total)})`
          : formatBytes(received);
      out.write(`  · ${progress}\n`);
    }
  });

  await pipeline(response, createWriteStream(destPath));
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`;
}
