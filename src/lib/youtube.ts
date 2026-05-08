import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";

import { resolveToolPaths } from "./paths.ts";

export interface YouTubeMetadata {
  id: string;
  title: string;
  channel?: string;
  uploadDate?: string;
  duration?: number;
  webpageUrl: string;
}

export interface DownloadResult {
  audioPath: string;
  metadata: YouTubeMetadata;
}

interface YtDlpJson {
  id: string;
  title: string;
  channel?: string;
  uploader?: string;
  upload_date?: string;
  duration?: number;
  webpage_url?: string;
  original_url?: string;
}

function runYtDlp(args: string[]): Promise<{ stdout: string; stderr: string }> {
  const { ytDlp, ffmpeg } = resolveToolPaths();
  if (!existsSync(ytDlp)) {
    throw new Error(`yt-dlp not found at ${ytDlp}`);
  }
  return new Promise((resolve, reject) => {
    const child = spawn(ytDlp, ["--ffmpeg-location", ffmpeg, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stderr += text;
      // Stream progress lines to the terminal so the user sees download progress.
      process.stderr.write(text);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`yt-dlp exited with code ${code}\n${stderr}`));
      }
    });
  });
}

export async function fetchMetadata(url: string): Promise<YouTubeMetadata> {
  const { stdout } = await runYtDlp(["--no-warnings", "--dump-single-json", url]);
  const raw = JSON.parse(stdout) as YtDlpJson;
  return {
    id: raw.id,
    title: raw.title,
    channel: raw.channel ?? raw.uploader,
    uploadDate: raw.upload_date,
    duration: raw.duration,
    webpageUrl: raw.webpage_url ?? raw.original_url ?? url,
  };
}

/**
 * Download the best audio from `url` into `destDir` as an .m4a file (no
 * re-encoding when the source is already AAC, falling back to ffmpeg when
 * extraction is required).
 */
export async function downloadAudio(
  url: string,
  destDir: string,
): Promise<DownloadResult> {
  const metadata = await fetchMetadata(url);
  const outputTemplate = path.join(destDir, "%(title)s.%(ext)s");

  await runYtDlp([
    "--no-warnings",
    "--no-playlist",
    "--no-overwrites",
    "--format",
    "bestaudio/best",
    "--extract-audio",
    "--audio-format",
    "m4a",
    "--audio-quality",
    "0",
    "--output",
    outputTemplate,
    url,
  ]);

  // yt-dlp sanitises titles its own way; find the freshly-written audio file.
  const entries = await readdir(destDir);
  const audio = entries
    .filter((name) => /\.(m4a|mp3|webm|opus|wav|aac)$/i.test(name))
    .map((name) => path.join(destDir, name))
    .pop();
  if (!audio) {
    throw new Error(`yt-dlp succeeded but no audio file found in ${destDir}`);
  }
  return { audioPath: audio, metadata };
}
