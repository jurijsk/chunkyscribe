import path from "node:path";

import { findProjectRoot } from "./paths.ts";

/**
 * Definition of a third-party binary chunkyscribe needs at runtime. We keep
 * this as a single registry so the check, the installer, and the manual-
 * setup instructions all read from the same source of truth.
 */
export interface ToolSpec {
  /** Human-readable id used in messages. */
  id: string;
  /** Absolute path the runtime expects this binary at. */
  expectedPath: string;
  /** Where to fetch it from (direct URL when possible; archive URL otherwise). */
  downloadUrl: string;
  /** How the download arrives. "exe" = direct executable, install in place.
   *  "zip" / "7z" = archive that needs extraction. */
  kind: "exe" | "zip" | "7z";
  /** When `kind` is an archive, where the binary lives inside the archive
   *  (relative path from archive root). */
  entryInsideArchive?: string;
  /** One-liner shown to the user. */
  description: string;
  /** Plain-prose instructions for a fully manual install (printed when we
   *  can't auto-install or auto-install fails). */
  manualInstructions: string;
}

/**
 * Required tools for a Windows install. Non-Windows is currently unsupported
 * (faster-whisper-xxl is Windows-only); see README for the Linux/Mac story.
 */
export function getRequiredTools(): ToolSpec[] {
  const root = findProjectRoot();
  const toolsDir = path.join(root, "tools");
  return [
    {
      id: "yt-dlp",
      expectedPath: path.join(toolsDir, "yt-dlp.exe"),
      downloadUrl: "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe",
      kind: "exe",
      description: "yt-dlp — pulls audio from YouTube URLs.",
      manualInstructions:
        "Download yt-dlp.exe from https://github.com/yt-dlp/yt-dlp/releases/latest and save it as tools/yt-dlp.exe.",
    },
    {
      id: "ffmpeg",
      expectedPath: path.join(toolsDir, "ffmpeg.exe"),
      downloadUrl:
        "https://github.com/GyanD/codexffmpeg/releases/latest/download/ffmpeg-release-essentials.zip",
      kind: "zip",
      entryInsideArchive: "bin/ffmpeg.exe",
      description: "ffmpeg — splits chunks and probes audio duration.",
      manualInstructions:
        "Download the 'release-essentials' Windows build from https://www.gyan.dev/ffmpeg/builds/ , extract the bin/ffmpeg.exe file, and save it as tools/ffmpeg.exe.",
    },
    {
      id: "faster-whisper-xxl",
      expectedPath: path.join(toolsDir, "whisper", "faster-whisper-xxl.exe"),
      downloadUrl: "https://github.com/Purfview/whisper-standalone-win/releases",
      kind: "7z",
      entryInsideArchive: "Faster-Whisper-XXL/",
      description:
        "faster-whisper-xxl — the actual transcription + diarization engine. ~3 GB download.",
      manualInstructions: [
        "Open https://github.com/Purfview/whisper-standalone-win/releases and download the latest",
        "'Faster-Whisper-XXL_*_windows.7z' archive. Extract its contents (the whole",
        "Faster-Whisper-XXL/ folder) into tools/whisper/, so that you end up with",
        "tools/whisper/faster-whisper-xxl.exe at the right path. The archive includes the bundled",
        "models (faster-whisper-medium, reverb-diarization-v2) under tools/whisper/_models/.",
      ].join("\n"),
    },
  ];
}
