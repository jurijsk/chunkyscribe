import { mkdir } from "node:fs/promises";
import path from "node:path";

const ILLEGAL_FILENAME_CHARS = /[<>:"/\\|?*]/g;

/**
 * Turn an arbitrary string (video title, filename) into a folder-safe slug.
 * - Strips characters Windows disallows in filenames: < > : " / \ | ? *
 * - Collapses runs of whitespace to a single space, trims edges.
 * - Trims trailing dots and whitespace (Windows rejects those).
 * - Preserves spaces and unicode — readable folder names like the existing
 *   "John Flach - On Deliberate Practice" still work.
 */
export function slugify(input: string): string {
  const cleaned = input
    .replace(ILLEGAL_FILENAME_CHARS, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/g, "");
  return cleaned || "untitled";
}

export async function ensureProjectDir(
  projectsDir: string,
  name: string,
): Promise<string> {
  const slug = slugify(name);
  const dir = path.join(projectsDir, slug);
  await mkdir(dir, { recursive: true });
  return dir;
}

export function isUrl(input: string): boolean {
  return /^https?:\/\//i.test(input.trim());
}
