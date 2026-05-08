import { existsSync } from "node:fs";
import path from "node:path";

import { findProjectRoot } from "./paths.ts";
import { getRequiredTools, type ToolSpec } from "./tools-spec.ts";

export interface ToolsCheckResult {
  /** Absolute path of the project's tools/ dir. */
  toolsDir: string;
  /** Tools whose expected file exists. */
  present: ToolSpec[];
  /** Tools whose expected file is missing. */
  missing: ToolSpec[];
}

/**
 * Audit the tools/ directory against the registry of required binaries.
 * Pure check — no side effects.
 */
export function checkTools(): ToolsCheckResult {
  const required = getRequiredTools();
  const toolsDir = path.join(findProjectRoot(), "tools");
  const present: ToolSpec[] = [];
  const missing: ToolSpec[] = [];
  for (const tool of required) {
    if (existsSync(tool.expectedPath)) present.push(tool);
    else missing.push(tool);
  }
  return { toolsDir, present, missing };
}

/**
 * Format a missing-tools summary for the terminal. Used by the CLI before
 * prompting for setup, and by the post-install retry path.
 */
export function formatMissingReport(result: ToolsCheckResult): string {
  if (result.missing.length === 0) {
    return `All required tools present in ${result.toolsDir}.`;
  }
  const lines: string[] = [`chunkyscribe needs the following binaries in ${result.toolsDir}:`, ""];
  for (const tool of result.missing) {
    lines.push(`  ❌ ${path.relative(result.toolsDir, tool.expectedPath).replaceAll("\\", "/")}`);
    lines.push(`     ${tool.description}`);
    lines.push("");
  }
  return lines.join("\n");
}
