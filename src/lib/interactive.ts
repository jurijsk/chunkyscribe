import { existsSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import * as readline from "node:readline/promises";

import { isUrl } from "./project.ts";
import type { TranscribeOptions } from "./types.ts";

/** Defaults applied to brand-new projects created via interactive setup. */
const NEW_PROJECT_DEFAULTS: Partial<TranscribeOptions> = {
  model: "large-v2",
  threads: 2,
  computeType: "int8",
  chunked: true,
  chunkSeconds: 60,
  chunkOverlap: 5,
  diarizeMode: "per-chunk",
  outputFormats: ["txt"],
};

const MEDIA_EXTS = new Set([
  ".mp3",
  ".m4a",
  ".wav",
  ".flac",
  ".ogg",
  ".opus",
  ".aac",
  ".mp4",
  ".mkv",
  ".webm",
  ".mov",
  ".avi",
]);

interface PickResult {
  /** Final positional input to feed into transcribe(). */
  input: string;
  /** When true, NEW_PROJECT_DEFAULTS should be applied on top of any saved options. */
  applyDefaults: boolean;
  /** Optional explicit project-name override (used when creating from a name). */
  projectName?: string;
}

/**
 * Run the interactive picker. Triggered when the CLI has no positional
 * argument. Lists existing projects, lets the user pick one, or creates a
 * brand-new project from a URL or a name (with file drop).
 *
 * Throws if stdin isn't a TTY (no way to prompt).
 */
export async function pickOrCreateProject(projectsDir: string): Promise<PickResult> {
  if (!process.stdin.isTTY) {
    throw new Error(
      "Interactive mode needs a terminal (TTY). Pass a URL, file path, or project name as an argument instead.",
    );
  }
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const projects = await listProjects(projectsDir);
    process.stdout.write("\n=== video-to-text ===\n\n");

    if (projects.length === 0) {
      process.stdout.write("No projects yet. Let's start a new one.\n\n");
      return await newProjectFlow(rl, projectsDir);
    }

    process.stdout.write("Select a project:\n\n");
    projects.forEach((name, i) => {
      process.stdout.write(`  ${String(i + 1).padStart(2)}.  ${name}\n`);
    });
    const newIndex = projects.length + 1;
    process.stdout.write(`  ${String(newIndex).padStart(2)}.  + New project\n\n`);

    const choice = await askForNumber(rl, "Pick a number: ", 1, newIndex);
    if (choice <= projects.length) {
      const projectName = projects[choice - 1]!;
      process.stdout.write(`\nResuming project: ${projectName}\n\n`);
      return { input: projectName, applyDefaults: false };
    }
    return await newProjectFlow(rl, projectsDir);
  } finally {
    rl.close();
  }
}

/** New-project sub-flow: URL or name (with file drop). */
async function newProjectFlow(rl: readline.Interface, projectsDir: string): Promise<PickResult> {
  process.stdout.write(
    "Source for the new project — paste a URL, or just type a name to use a local file:\n",
  );
  const raw = (await rl.question("> ")).trim();
  if (!raw) throw new Error("No input given.");

  if (isUrl(raw)) {
    process.stdout.write(`\nUsing URL: ${raw}\n\n`);
    return { input: raw, applyDefaults: true };
  }

  // Name path: create the project folder and wait for the user to drop a file.
  const projectDir = path.join(projectsDir, raw);
  await mkdir(projectDir, { recursive: true });
  process.stdout.write(`\nCreated: ${projectDir}\n`);
  process.stdout.write(`Drop your audio/video file into that folder, then come back here.\n`);

  for (let attempt = 0; attempt < 3; attempt++) {
    await rl.question("Press Enter when the file is in place… ");
    const found = await findNewMediaFile(projectDir);
    if (found) {
      process.stdout.write(`\nFound: ${path.basename(found)}\n\n`);
      return { input: found, applyDefaults: true, projectName: raw };
    }
    process.stdout.write(
      `\nNo audio/video file detected in that folder yet. Looking for: ${[...MEDIA_EXTS].join(", ")}\n`,
    );
  }
  throw new Error(`Gave up waiting for a media file in ${projectDir}.`);
}

async function listProjects(projectsDir: string): Promise<string[]> {
  if (!existsSync(projectsDir)) return [];
  const entries = await readdir(projectsDir);
  const names: string[] = [];
  for (const name of entries) {
    const dir = path.join(projectsDir, name);
    try {
      const s = await stat(dir);
      if (s.isDirectory() && existsSync(path.join(dir, "project.yaml"))) {
        names.push(name);
      }
    } catch {
      // ignore unreadable entries
    }
  }
  return names.sort((a, b) => a.localeCompare(b));
}

async function findNewMediaFile(dir: string): Promise<string | undefined> {
  const entries = await readdir(dir);
  const candidates: { path: string; mtime: number }[] = [];
  for (const name of entries) {
    const ext = path.extname(name).toLowerCase();
    if (!MEDIA_EXTS.has(ext)) continue;
    const full = path.join(dir, name);
    try {
      const s = await stat(full);
      if (s.isFile()) candidates.push({ path: full, mtime: s.mtimeMs });
    } catch {
      // ignore
    }
  }
  if (candidates.length === 0) return undefined;
  candidates.sort((a, b) => b.mtime - a.mtime);
  return candidates[0]!.path;
}

async function askForNumber(
  rl: readline.Interface,
  prompt: string,
  min: number,
  max: number,
): Promise<number> {
  for (let i = 0; i < 5; i++) {
    const raw = (await rl.question(prompt)).trim();
    const n = Number.parseInt(raw, 10);
    if (Number.isInteger(n) && n >= min && n <= max) return n;
    process.stdout.write(`Please enter a number between ${min} and ${max}.\n`);
  }
  throw new Error("Too many invalid attempts.");
}

export { NEW_PROJECT_DEFAULTS };
