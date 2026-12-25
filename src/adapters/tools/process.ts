import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

import { FactoryError } from "../../domain/index.js";

import { toolError } from "./errors.js";

export interface BoundedStream {
  content: string;
  bytes: number;
  sha256: string;
  truncated: boolean;
}

export interface ProcessResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stdout: BoundedStream;
  stderr: BoundedStream;
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function collector(maxBytes: number): {
  add(chunk: Buffer): void;
  result(): BoundedStream;
} {
  const hash = createHash("sha256");
  const chunks: Buffer[] = [];
  let retained = 0;
  let bytes = 0;
  return {
    add(chunk) {
      bytes += chunk.length;
      hash.update(chunk);
      if (retained < maxBytes) {
        const part = chunk.subarray(0, maxBytes - retained);
        chunks.push(part);
        retained += part.length;
      }
    },
    result() {
      return {
        content: Buffer.concat(chunks).toString("utf8"),
        bytes,
        sha256: hash.digest("hex"),
        truncated: bytes > maxBytes,
      };
    },
  };
}

export async function runProcess(options: {
  executable: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal: AbortSignal;
  maxStdoutBytes: number;
  maxStderrBytes: number;
}): Promise<ProcessResult> {
  if (isAborted(options.signal)) {
    throw toolError("cancelled", "Process execution was cancelled");
  }

  const stdout = collector(options.maxStdoutBytes);
  const stderr = collector(options.maxStderrBytes);
  const child = spawn(options.executable, [...options.args], {
    cwd: options.cwd,
    env: options.env,
    shell: false,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stdout.on("data", (chunk: Buffer) => {
    stdout.add(chunk);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr.add(chunk);
  });

  let timedOut = false;
  const state = { cancelled: false };
  const terminate = (): void => {
    if (child.pid === undefined || child.killed) return;
    try {
      if (process.platform !== "win32") process.kill(-child.pid, "SIGTERM");
      else child.kill("SIGTERM");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
    setTimeout(() => {
      try {
        if (child.pid !== undefined && process.platform !== "win32") {
          process.kill(-child.pid, "SIGKILL");
        } else {
          child.kill("SIGKILL");
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
          // The process has already been reaped in normal races.
        }
      }
    }, 250).unref();
  };
  const timeout = setTimeout(() => {
    timedOut = true;
    terminate();
  }, options.timeoutMs);
  timeout.unref();
  const abort = (): void => {
    state.cancelled = true;
    terminate();
  };
  options.signal.addEventListener("abort", abort, { once: true });

  try {
    const completion = await new Promise<{
      exitCode: number | null;
      signal: NodeJS.Signals | null;
    }>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (exitCode, signal) => {
        resolve({ exitCode, signal });
      });
    });
    if (state.cancelled || isAborted(options.signal)) {
      throw toolError("cancelled", "Process execution was cancelled");
    }
    return {
      ...completion,
      timedOut,
      stdout: stdout.result(),
      stderr: stderr.result(),
    };
  } catch (cause) {
    if (cause instanceof FactoryError && cause.code === "cancelled") {
      throw cause;
    }
    if (state.cancelled || isAborted(options.signal)) {
      throw toolError(
        "cancelled",
        "Process execution was cancelled",
        null,
        cause,
      );
    }
    throw toolError(
      "tool_error",
      "Unable to execute constrained process",
      {
        executable: options.executable,
      },
      cause,
    );
  } finally {
    clearTimeout(timeout);
    options.signal.removeEventListener("abort", abort);
  }
}
