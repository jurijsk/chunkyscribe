import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Resolves the project root by walking up from this file until a directory
 * containing `tools/whisper/faster-whisper-xxl.exe` is found.
 *
 * Works for both `src/lib/paths.ts` (dev) and `dist/cli.mjs` (built) because
 * neither location is more than three levels deep from the repo root.
 */
export function findProjectRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  let dir = here;
  for (let i = 0; i < 6; i++) {
    if (existsSync(path.join(dir, "tools", "whisper", "faster-whisper-xxl.exe"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(
    `Could not locate project root from ${here} (looking for tools/whisper/faster-whisper-xxl.exe).`,
  );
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
