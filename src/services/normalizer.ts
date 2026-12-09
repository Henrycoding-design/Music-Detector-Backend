import { spawn } from "child_process";
import fs from "fs/promises";
import { existsSync } from "node:fs";
import path from "path";
import crypto from "crypto";
import { ExecutableManager } from "./executableManager.js";

const arnndnModel = "models/arnndn/std.rnnn";

if (!existsSync(arnndnModel)) {
    throw new Error(`ARNNDN model not found: ${arnndnModel}`);
}

export async function normalizeAudio(inputPath: string): Promise<string> {
    await fs.mkdir("normalized", { recursive: true });

    const id = crypto.randomUUID();
    const outputPath = path.join("normalized", `${id}.mp3`);

    return new Promise((resolve, reject) => {

        const ffmpeg = spawn(ExecutableManager.ffmpeg, [
            "-y",

            "-i",
            inputPath,

            // try mid-section first
            // "-ss",
            // "5",
            // "-t",
            // "180",

            "-vn",
            "-acodec",
            "libmp3lame",
            "-b:a",
            "128k",
            // "-af",
            // "loudnorm",

            outputPath
        ]);

        let stderr = "";

        ffmpeg.stderr.on("data", (d) => {
            stderr += d.toString();
        });

        ffmpeg.on("close", (code) => {
            if (code !== 0) {
                return reject(new Error(stderr || "FFmpeg fallback failed"));
            }
            resolve(outputPath);
        });

        ffmpeg.on("error", reject);
    });
}

function runFfmpeg(args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
        const ff = spawn(ExecutableManager.ffmpeg, ["-nostdin", "-y", ...args]);
        let stderr = "";
        ff.stderr.on("data", (d) => (stderr += d.toString()));
        ff.on("error", reject);
        ff.on("close", (code) =>
            code === 0 ? resolve(stderr) : reject(new Error(stderr || `ffmpeg exited ${code}`))
        );
    });
}

const TARGET = "I=-16:TP=-1.5:LRA=11";

export async function normalizeRecording(inputPath: string): Promise<string> {
    await fs.mkdir("normalized", { recursive: true });
    const outputPath = path.join("normalized", `${crypto.randomUUID()}.wav`);

    // Denoise chain WITHOUT silenceremove, so measurement sees the same signal we'll boost
    const pre = [
        "highpass=f=80",
        "afftdn",
        // `arnndn=model=${arnndnModel}`,
    ].join(",");

    // Pass 1: measure loudness after denoising
    const stderr = await runFfmpeg([
        "-i", inputPath,
        "-vn",
        "-af", `${pre},loudnorm=${TARGET}:print_format=json`,
        "-f", "null", "-",
    ]);

    const json = stderr.match(/\{[^{}]*"input_i"[^{}]*\}/s)?.[0];
    if (!json) throw new Error("Could not parse loudnorm measurement");
    const m = JSON.parse(json);

    // Pass 2: apply measured linear gain, then trim leading silence
    const loudnorm =
        `loudnorm=${TARGET}` +
        `:measured_I=${m.input_i}:measured_TP=${m.input_tp}` +
        `:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}` +
        `:offset=${m.target_offset}:linear=true`;

    await runFfmpeg([
        "-i", inputPath,
        "-vn",
        "-af", [
            pre,
            loudnorm,
            "silenceremove=start_periods=1:start_duration=0.3:start_threshold=-50dB",
        ].join(","),
        "-ac", "1",
        "-ar", "44100",          // applied after loudnorm, so its internal upsampling is undone
        "-c:a", "pcm_s16le",
        outputPath,
    ]);

    return outputPath;
}