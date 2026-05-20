import { spawn } from "child_process";
import ffmpegStaticPath from "ffmpeg-static";

/**
 * Audio transcoding for cross-platform voice notes.
 *
 * The web recorder (MediaRecorder on Chrome / Firefox / desktop Safari)
 * produces WebM/Opus or OGG/Opus. iOS AVPlayer cannot decode either
 * container or codec, so a voice note recorded on the web would arrive
 * silently dead on every iPhone. To fix that for ALL members regardless
 * of who records or who listens, we transcode unsupported audio to AAC
 * inside an MP4 container at upload time.
 *
 * Native iOS recordings (m4a / mp4 / aac), and the formats that already
 * play everywhere (mp3, wav), are passed through untouched.
 *
 * Implementation: spawn ffmpeg from the bundled `ffmpeg-static` package
 * so production deploys do not depend on a system-wide ffmpeg being
 * installed at a particular PATH. FFMPEG_PATH overrides for ops/testing.
 * Source bytes are piped on stdin, transcoded output is collected on
 * stdout — no temp files.
 */

// ffmpeg-static's default export is the absolute path to its bundled
// binary, or null on platforms it does not support. Fall back to PATH
// only as a last resort (e.g. unsupported arch in CI).
const FFMPEG_BIN: string =
  process.env.FFMPEG_PATH ||
  (ffmpegStaticPath as unknown as string | null) ||
  "ffmpeg";

const NEEDS_TRANSCODE = new Set([
  "audio/webm",
  "audio/ogg",
  "audio/opus",
  "audio/x-opus",
]);

export const TRANSCODED_CONTENT_TYPE = "audio/mp4";

/** Returns true for audio container/codec combos AVPlayer cannot decode. */
export function needsAudioTranscode(contentType: string): boolean {
  if (!contentType) return false;
  const base = contentType.split(";")[0].trim().toLowerCase();
  return NEEDS_TRANSCODE.has(base);
}

/**
 * Transcode an arbitrary audio buffer to AAC inside an MP4 container so
 * iOS AVPlayer can play it back. Resolves with the new buffer plus the
 * content-type to persist (`audio/mp4`).
 *
 * Throws if ffmpeg is missing or the input cannot be decoded.
 */
export async function transcodeAudioToM4a(
  input: Buffer,
): Promise<{ data: Buffer; contentType: string }> {
  if (input.length === 0) {
    throw new Error("transcode input is empty");
  }

  return new Promise((resolve, reject) => {
    // -i pipe:0    -> read source bytes from stdin
    // -vn          -> drop any video stream (just in case)
    // -c:a aac     -> encode audio with AAC
    // -b:a 96k     -> 96kbps is a fine sweet spot for voice
    // -ac 1        -> mono is enough for voice notes and halves size
    // -movflags    -> faststart + frag_keyframe lets us emit a valid
    //                 mp4 to a non-seekable stdout pipe
    // -f mp4       -> force the MP4 muxer (output is going to stdout)
    // pipe:1       -> write transcoded bytes to stdout
    const args = [
      "-hide_banner",
      "-loglevel", "error",
      "-i", "pipe:0",
      "-vn",
      "-c:a", "aac",
      "-b:a", "96k",
      "-ac", "1",
      "-movflags", "frag_keyframe+empty_moov+faststart",
      "-f", "mp4",
      "pipe:1",
    ];

    let proc;
    try {
      proc = spawn(FFMPEG_BIN, args, { stdio: ["pipe", "pipe", "pipe"] });
    } catch (err) {
      reject(new Error(`ffmpeg spawn failed: ${(err as Error).message}`));
      return;
    }

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    proc.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    proc.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    proc.on("error", (err) => {
      reject(new Error(`ffmpeg process error: ${err.message}`));
    });

    proc.on("close", (code) => {
      if (code === 0) {
        resolve({
          data: Buffer.concat(stdoutChunks),
          contentType: TRANSCODED_CONTENT_TYPE,
        });
      } else {
        const stderr = Buffer.concat(stderrChunks).toString("utf-8").trim();
        reject(new Error(`ffmpeg exited with code ${code}: ${stderr || "no stderr"}`));
      }
    });

    // Pipe the source bytes in and close stdin so ffmpeg knows the
    // input is finished.
    proc.stdin.on("error", (err) => {
      // EPIPE here usually means ffmpeg exited early (bad input). We let
      // the close handler reject with the real reason from stderr.
      if ((err as NodeJS.ErrnoException).code !== "EPIPE") {
        reject(new Error(`ffmpeg stdin error: ${err.message}`));
      }
    });
    proc.stdin.end(input);
  });
}
