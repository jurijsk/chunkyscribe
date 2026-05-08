/**
 * Shared types for the video-to-text pipeline.
 *
 * The JSON shape mirrors what `faster-whisper-xxl.exe` writes when run with
 * `-f json` and (optionally) `--diarize`. With diarization enabled, segments
 * gain a `speaker` field like `"SPEAKER_00"`; without it that field is absent.
 */

export interface WordTimestamp {
  start: number;
  end: number;
  word: string;
  probability?: number;
  speaker?: string;
}

export interface TranscriptSegment {
  id: number;
  start: number;
  end: number;
  text: string;
  speaker?: string;
  words?: WordTimestamp[];
  avg_logprob?: number;
  no_speech_prob?: number;
}

export interface TranscriptJson {
  language: string;
  text: string;
  segments: TranscriptSegment[];
}

export type DiarizeBackend =
  | "pyannote_v3.0"
  | "pyannote_v3.1"
  | "reverb_v1"
  | "reverb_v2";

export type WhisperModel =
  | "tiny"
  | "base"
  | "small"
  | "medium"
  | "large-v1"
  | "large-v2"
  | "large-v3"
  | "large-v3-turbo"
  | (string & {});

export type Device = "auto" | "cpu" | "cuda";

export type ComputeType =
  | "default"
  | "auto"
  | "int8"
  | "int8_float16"
  | "int8_float32"
  | "int8_bfloat16"
  | "int16"
  | "float16"
  | "float32"
  | "bfloat16";

export interface ResourceLimits {
  /** Force a specific device for transcription. Default: auto. */
  device?: Device;
  /** Cap CPU threads for transcription (faster-whisper-xxl --threads). */
  threads?: number;
  /** Force quantization (e.g. "int8" trades accuracy for speed/RAM). */
  computeType?: ComputeType;
  /** Force a specific device for diarization. Default: auto. */
  diarizeDevice?: Device;
}

export interface TranscribeOptions extends ResourceLimits {
  /** YouTube URL or absolute path to an audio/video file. */
  input: string;
  /** Override the project folder name (defaults to the slugified title/filename). */
  projectName?: string;
  /** Whisper model. Defaults to "large-v3" — first run downloads ~3 GB. */
  model?: WhisperModel;
  /** Diarization backend. Defaults to "reverb_v2" (bundled, offline). */
  diarize?: DiarizeBackend;
  /** Force a specific language code (e.g. "en"). Auto-detected when omitted. */
  language?: string;
  /** Hint to diarizer when known. */
  numSpeakers?: number;
  minSpeakers?: number;
  maxSpeakers?: number;
  /** Replace the "SPEAKER" prefix shown in outputs (e.g. "S"). */
  speakerLabel?: string;
  /** Skip the runtime estimate print-out at the start of the run. */
  skipEstimate?: boolean;
  /** Stop after audio download + estimate. Useful for slow machines. */
  downloadOnly?: boolean;
  /** Delete existing transcripts (per-chunk JSONs and final outputs)
   *  before transcribing. Keeps source audio, audio splits, diarization,
   *  and project.yaml. Useful when switching model. Session-only. */
  reset?: boolean;
  /** Enable chunked transcription with on-disk resume. */
  chunked?: boolean;
  /** Chunk length in seconds (chunked mode). Default 60. */
  chunkSeconds?: number;
  /** Overlap between adjacent chunks in seconds (chunked mode). Default 5. */
  chunkOverlap?: number;
  /** How many pending chunks to process this run. */
  chunksThisRun?: "all" | number;
  /** Where diarization runs in chunked mode:
   *  - "global" (default): run once on full audio, consistent speaker IDs.
   *  - "per-chunk": run inside each chunk, then reconcile across chunks via overlap.
   */
  diarizeMode?: "global" | "per-chunk";
  /** Per-chunk and raw whisper output formats. JSON is always written
   *  (we need it for stitching). Defaults to ["json", "txt"]. Add "srt"
   *  if you want subtitles. Other choices: "vtt", "tsv", "lrc". */
  outputFormats?: ReadonlyArray<"json" | "srt" | "txt" | "vtt" | "tsv" | "lrc">;
}

export interface TranscribeResult {
  projectDir: string;
  audioPath: string;
  /** True when whisper actually ran; false in --download-only mode. */
  transcribed: boolean;
  jsonPath?: string;
  txtPath?: string;
  mdPath?: string;
  sourceUrl?: string;
}
