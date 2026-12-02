import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve(import.meta.dirname, "../bin/transcribe");

let tmpDir: string;
let fakeFfmpegPath: string;
let fakeNemoPath: string;

function writeExecutable(filePath: string, content: string): void {
  fs.writeFileSync(filePath, content, { mode: 0o755 });
}

interface CliRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runCli(
  args: string[],
  envOverrides: Record<string, string> = {}
): Promise<CliRunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(CLI_PATH, args, {
      env: {
        ...process.env,
        FFMPEG_BIN: fakeFfmpegPath,
        NEMO_SPEECH_BIN: fakeNemoPath,
        ...envOverrides,
      },
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof e.code === "number" ? e.code : 1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
    };
  }
}

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dialogger-cli-test-"));

  // Stub ffmpeg: records invocation and writes a valid dummy WAV to the output arg.
  fakeFfmpegPath = path.join(tmpDir, "fake-ffmpeg");
  writeExecutable(
    fakeFfmpegPath,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.includes("-version")) {
  process.stdout.write("ffmpeg version stub\\n");
  process.exit(0);
}
if (process.env.FAKE_FFMPEG_FAIL === "1") {
  process.stderr.write("Invalid data found when processing input\\n");
  process.exit(1);
}
const outPath = args[args.length - 1];
fs.writeFileSync(outPath, Buffer.from("RIFF0000WAVEfmt "));
if (process.env.FAKE_FFMPEG_LOG) {
  fs.writeFileSync(process.env.FAKE_FFMPEG_LOG, JSON.stringify(args));
}
`
  );

  // Stub nemo-speech: inspects arguments and emits configurable JSON output.
  fakeNemoPath = path.join(tmpDir, "fake-nemo-speech");
  writeExecutable(
    fakeNemoPath,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("nemo-speech 0.1.0-stub\\n");
  process.exit(0);
}
if (process.env.FAKE_NEMO_LOG) {
  fs.writeFileSync(process.env.FAKE_NEMO_LOG, JSON.stringify(args));
}
if (process.env.FAKE_NEMO_FAIL === "1") {
  process.stderr.write("Model inference failed\\n");
  process.exit(1);
}
const wavArg = args[1];
if (!wavArg || !fs.existsSync(wavArg)) {
  process.stderr.write("Missing wav input: " + wavArg + "\\n");
  process.exit(1);
}
if (process.env.FAKE_NEMO_PREFIX) {
  process.stdout.write(process.env.FAKE_NEMO_PREFIX);
}
const payload = process.env.FAKE_NEMO_JSON || JSON.stringify({
  text: "Hello there. Hi back!",
  duration: 4.5,
  words: [
    { word: "Hello", start: 0.2, end: 0.6, speaker: 1 },
    { word: "there", start: 0.6, end: 1.0, speaker: 1 },
    { word: ".", start: 1.0, end: 1.1, speaker: 1 },
    { word: "Hi", start: 1.8, end: 2.2, speaker: 2 },
    { word: "back", start: 2.2, end: 2.7, speaker: 2 },
    { word: "!", start: 2.7, end: 2.8, speaker: 2 },
  ],
});
process.stdout.write(payload + "\\n");
`
  );
});

afterAll(() => {
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

describe("bin/transcribe CLI", () => {
  it("converts .m4a and writes <filename>.txt next to the input with Speaker 1..8 labels", async () => {
    const workDir = fs.mkdtempSync(path.join(tmpDir, "case-m4a-"));
    const input = path.join(workDir, "team.meeting.m4a");
    fs.writeFileSync(input, "fake m4a bytes");
    const nemoLog = path.join(workDir, "nemo-args.json");

    const res = await runCli([input], { FAKE_NEMO_LOG: nemoLog });

    expect(res.code).toBe(0);
    const expectedOut = path.join(workDir, "team.meeting.txt");
    expect(res.stdout.trim()).toBe(expectedOut);
    expect(fs.existsSync(expectedOut)).toBe(true);
    expect(fs.readFileSync(expectedOut, "utf8")).toBe(
      "[00:00 - 00:01] Speaker 1: Hello there.\n" +
        "[00:01 - 00:02] Speaker 2: Hi back!\n"
    );

    // Verify nemo-speech received expected model/diarization flags and temp WAV was cleaned up
    const nemoArgs = JSON.parse(fs.readFileSync(nemoLog, "utf8")) as string[];
    expect(nemoArgs[0]).toBe("transcribe");
    expect(nemoArgs).toContain("--diarize");
    expect(nemoArgs).toContain("--diar-model");
    expect(nemoArgs).toContain("nemotron-3-diarization");
    expect(nemoArgs).toContain("parakeet-tdt");
    expect(fs.existsSync(nemoArgs[1])).toBe(false);
  });

  it("handles multiple files (.m4a, .mp3) and writes a .txt file for each", async () => {
    const workDir = fs.mkdtempSync(path.join(tmpDir, "case-multi-"));
    const f1 = path.join(workDir, "clip1.m4a");
    const f2 = path.join(workDir, "clip2.mp3");
    fs.writeFileSync(f1, "a");
    fs.writeFileSync(f2, "b");

    const res = await runCli(["-q", f1, f2]);

    expect(res.code).toBe(0);
    expect(res.stderr).toBe("");
    const out1 = path.join(workDir, "clip1.txt");
    const out2 = path.join(workDir, "clip2.txt");
    expect(res.stdout.trim().split("\n")).toEqual([out1, out2]);
    expect(fs.existsSync(out1)).toBe(true);
    expect(fs.existsSync(out2)).toBe(true);
  });

  it("normalizes speaker labels strictly to Speaker 1 through Speaker 8", async () => {
    const workDir = fs.mkdtempSync(path.join(tmpDir, "case-speakers-"));
    const input = path.join(workDir, "panel.mp3");
    fs.writeFileSync(input, "audio");

    // 9 distinct speaker IDs (including skipped numbers and a mid-turn missing speaker)
    const words = [
      { word: "One", start: 0, end: 1, speaker: 3 },
      { word: "cont", start: 1, end: 1.5 }, // missing speaker inherits current (Speaker 1)
      { word: "Two", start: 2, end: 3, speaker: 5 },
      { word: "Three", start: 3, end: 4, speaker: 1 },
      { word: "Four", start: 4, end: 5, speaker: 2 },
      { word: "Five", start: 5, end: 6, speaker: 4 },
      { word: "Six", start: 6, end: 7, speaker: 6 },
      { word: "Seven", start: 7, end: 8, speaker: 7 },
      { word: "Eight", start: 8, end: 9, speaker: 8 },
      { word: "Nine", start: 9, end: 10, speaker: 11 }, // clamped to Speaker 8
    ];

    const res = await runCli(["--no-timestamps", "--stdout", input], {
      FAKE_NEMO_JSON: JSON.stringify({ words, duration: 10 }),
    });

    expect(res.code).toBe(0);
    expect(res.stdout).toBe(
      [
        "Speaker 1: One cont",
        "Speaker 2: Two",
        "Speaker 3: Three",
        "Speaker 4: Four",
        "Speaker 5: Five",
        "Speaker 6: Six",
        "Speaker 7: Seven",
        "Speaker 8: Eight Nine",
      ].join("\n") + "\n"
    );
  });

  it("aligns words to diarization segments when words have no speaker field", async () => {
    const workDir = fs.mkdtempSync(path.join(tmpDir, "case-align-"));
    const input = path.join(workDir, "call.m4a");
    fs.writeFileSync(input, "audio");

    const payload = {
      words: [
        { word: "Morning", start: 0.1, end: 0.6 },
        { word: "everyone", start: 0.6, end: 1.2 },
        { word: "Ready", start: 2.1, end: 2.6 },
      ],
      segments: [
        { start: 0.0, end: 1.5, speaker: 1 },
        { start: 2.0, end: 3.0, speaker: 2 },
      ],
    };

    const res = await runCli(["-o", "-", input], {
      FAKE_NEMO_JSON: JSON.stringify(payload),
    });

    expect(res.code).toBe(0);
    expect(res.stdout).toBe(
      "[00:00 - 00:01] Speaker 1: Morning everyone\n" +
        "[00:02 - 00:02] Speaker 2: Ready\n"
    );
  });

  it("ignores non-JSON status prefixes from nemo-speech and formats >=1h timestamps", async () => {
    const workDir = fs.mkdtempSync(path.join(tmpDir, "case-hours-"));
    const input = path.join(workDir, "long.mp3");
    fs.writeFileSync(input, "audio");

    const payload = {
      words: [
        { word: "Start", start: 5, end: 7, speaker: 1 },
        { word: "Later", start: 3665, end: 3670, speaker: 2 },
      ],
    };

    const customOut = path.join(workDir, "nested", "custom.txt");
    const res = await runCli(["-o", customOut, input], {
      FAKE_NEMO_PREFIX: "[nemo-speech] loading model...\n",
      FAKE_NEMO_JSON: JSON.stringify(payload),
    });

    expect(res.code).toBe(0);
    expect(fs.readFileSync(customOut, "utf8")).toBe(
      "[0:00:05 - 0:00:07] Speaker 1: Start\n" +
        "[1:01:05 - 1:01:10] Speaker 2: Later\n"
    );
  });

  it("falls back to Speaker 1 when nemo-speech returns only plain text", async () => {
    const workDir = fs.mkdtempSync(path.join(tmpDir, "case-fallback-"));
    const input = path.join(workDir, "note.wav");
    fs.writeFileSync(input, "audio");

    const res = await runCli(["--stdout", input], {
      FAKE_NEMO_JSON: JSON.stringify({ text: "Quick voice memo.", duration: 3.4 }),
    });

    expect(res.code).toBe(0);
    expect(res.stdout).toBe("[00:00 - 00:03] Speaker 1: Quick voice memo.\n");
  });

  it("cleans up temporary WAV file when nemo-speech fails", async () => {
    const workDir = fs.mkdtempSync(path.join(tmpDir, "case-fail-"));
    const input = path.join(workDir, "broken.m4a");
    fs.writeFileSync(input, "audio");
    const nemoLog = path.join(workDir, "nemo-args.json");

    const res = await runCli([input], {
      FAKE_NEMO_FAIL: "1",
      FAKE_NEMO_LOG: nemoLog,
    });

    expect(res.code).toBe(1);
    expect(res.stderr).toContain("Model inference failed");
    const nemoArgs = JSON.parse(fs.readFileSync(nemoLog, "utf8")) as string[];
    expect(fs.existsSync(nemoArgs[1])).toBe(false);
  });

  it("rejects invalid invocations cleanly", async () => {
    const noArgs = await runCli([]);
    expect(noArgs.code).toBe(2);
    expect(noArgs.stderr).toContain("Usage: transcribe");

    const missing = await runCli([path.join(tmpDir, "does-not-exist.m4a")]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("Input file not found");

    const multiWithOut = await runCli(["-o", "out.txt", "a.m4a", "b.mp3"]);
    expect(multiWithOut.code).toBe(2);
    expect(multiWithOut.stderr).toContain("--output cannot be used");

    const txtInput = path.join(tmpDir, "already.txt");
    fs.writeFileSync(txtInput, "hello");
    const overwrite = await runCli([txtInput]);
    expect(overwrite.code).toBe(1);
    expect(overwrite.stderr).toContain("Refusing to overwrite");
  });

  it("converts a real generated .m4a file through real ffmpeg", async () => {
    const workDir = fs.mkdtempSync(path.join(tmpDir, "case-real-ffmpeg-"));
    const m4aPath = path.join(workDir, "sample.m4a");
    const nemoLog = path.join(workDir, "nemo-args.json");

    // Generate a tiny valid 0.5s silent .m4a with real ffmpeg
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=44100:cl=stereo",
      "-t",
      "0.5",
      "-c:a",
      "aac",
      m4aPath,
    ]);

    const res = await runCli([m4aPath], {
      FFMPEG_BIN: "ffmpeg",
      FAKE_NEMO_LOG: nemoLog,
    });

    expect(res.code).toBe(0);
    const outTxt = path.join(workDir, "sample.txt");
    expect(res.stdout.trim()).toBe(outTxt);
    expect(fs.readFileSync(outTxt, "utf8")).toContain("Speaker 1: Hello there.");
    // Temp wav removed after completion
    const nemoArgs = JSON.parse(fs.readFileSync(nemoLog, "utf8")) as string[];
    expect(fs.existsSync(nemoArgs[1])).toBe(false);
  });
});
