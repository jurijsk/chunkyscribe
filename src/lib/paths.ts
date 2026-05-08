import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Resolve the project root by walking up from this file until a directory
 * containing `package.json` is found. We anchor on `package.json` (not on a
 * tools/ binary) so that `resolveToolPaths()` works on a fresh clone too —
 * the setup flow needs to compute paths *before* the binaries exist.
 */
export function findProjectRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  let dir = here;
  for (let i = 0; i < 8; i++) {
    if (existsSync(path.join(dir, "package.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`Could not locate project root from ${here} (no package.json found above).`);
}

export interface ToolPaths {
  root: string;
  projectsDir: string;
  ytDlp: string;
  ffmpeg: string;
  whisperExe: string;
  whisperModelsDir: string;
}

export function resolveToolPaths(): ToolPaths {
  const root = findProjectRoot();
  return {
    root,
    projectsDir: path.join(root, "projects"),
    ytDlp: path.join(root, "tools", "yt-dlp.exe"),
    ffmpeg: path.join(root, "tools", "ffmpeg.exe"),
    whisperExe: path.join(root, "tools", "whisper", "faster-whisper-xxl.exe"),
    whisperModelsDir: path.join(root, "tools", "whisper", "_models"),
  };
}
