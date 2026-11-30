import type { execFile } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getGoogleAccessToken,
  invalidateGoogleAccessToken,
  resetGoogleAuthState,
} from "./googleAuth";

type ExecCallback = (
  err: NodeJS.ErrnoException | null,
  stdout: string,
  stderr: string,
) => void;

type ExecFileMock = (
  file: string,
  args: readonly string[],
  options: unknown,
  callback: ExecCallback,
) => void;

const { execFileMock } = vi.hoisted(() => ({
  execFileMock: vi.fn<ExecFileMock>(),
}));

// The real execFile carries a util.promisify.custom implementation resolving
// to { stdout, stderr }; the mock must too, or the module under test
// destructures a bare string.
vi.mock(import("node:child_process"), async () => {
  const { promisify } = await import("node:util");
  Object.defineProperty(execFileMock, promisify.custom, {
    value: (file: string, args: readonly string[], options: unknown) =>
      new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
        execFileMock(file, args, options, (err, stdout, stderr) => {
          if (err) {
            reject(err);
            return;
          }
          resolve({ stdout, stderr });
        });
      }),
  });
  return { execFile: execFileMock as unknown as typeof execFile };
});

const originalEnvToken = process.env.GOOGLE_ACCESS_TOKEN;

/** Absent (null) is distinct from empty: the module only reads a trimmed value. */
function setEnvToken(value: string | null) {
  if (value === null) {
    delete process.env.GOOGLE_ACCESS_TOKEN;
  } else {
    process.env.GOOGLE_ACCESS_TOKEN = value;
  }
}

function mintsToken(stdout: string) {
  execFileMock.mockImplementation((_file, _args, _options, callback) => {
    callback(null, stdout, "");
  });
}

function failsWith(code: string | number) {
  execFileMock.mockImplementation((_file, _args, _options, callback) => {
    const err: NodeJS.ErrnoException = new Error("gcloud refused");
    err.code = code as string;
    callback(err, "", "");
  });
}

beforeEach(() => {
  resetGoogleAuthState();
  execFileMock.mockReset();
  mintsToken("gcloud-token\n");
  setEnvToken(null);
});

afterEach(() => {
  setEnvToken(originalEnvToken ?? null);
  vi.useRealTimers();
  resetGoogleAuthState();
});

describe("pre-minted credential from the environment", () => {
  it("returns the trimmed GOOGLE_ACCESS_TOKEN without spawning gcloud", async () => {
    setEnvToken("  env-token\n");
    await expect(getGoogleAccessToken()).resolves.toBe("env-token");
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it("ignores an empty GOOGLE_ACCESS_TOKEN and asks gcloud instead", async () => {
    setEnvToken("   ");
    await expect(getGoogleAccessToken()).resolves.toBe("gcloud-token");
  });
});

describe("minting a credential with gcloud", () => {
  it("prints an access token with a bounded timeout", async () => {
    await expect(getGoogleAccessToken()).resolves.toBe("gcloud-token");
    expect(execFileMock).toHaveBeenCalledWith(
      "gcloud",
      ["auth", "print-access-token"],
      { timeout: 10_000 },
      expect.any(Function),
    );
  });

  it("treats empty output as no credential and retries on the next call", async () => {
    mintsToken(" \n");
    await expect(getGoogleAccessToken()).resolves.toBeNull();
    await expect(getGoogleAccessToken()).resolves.toBeNull();
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });

  it("collapses concurrent callers onto a single invocation", async () => {
    const pendingCallbacks: ExecCallback[] = [];
    execFileMock.mockImplementation((_file, _args, _options, callback) => {
      pendingCallbacks.push(callback);
    });

    const first = getGoogleAccessToken();
    const second = getGoogleAccessToken();
    expect(pendingCallbacks).toHaveLength(1);
    pendingCallbacks[0](null, "shared-token\n", "");

    await expect(first).resolves.toBe("shared-token");
    await expect(second).resolves.toBe("shared-token");
    expect(execFileMock).toHaveBeenCalledTimes(1);
  });

  it("reuses the minted token until its lifetime runs out", async () => {
    vi.useFakeTimers();
    await expect(getGoogleAccessToken()).resolves.toBe("gcloud-token");
    await expect(getGoogleAccessToken()).resolves.toBe("gcloud-token");
    expect(execFileMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(46 * 60 * 1000);
    mintsToken("rotated-token\n");
    await expect(getGoogleAccessToken()).resolves.toBe("rotated-token");
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });
});

describe("backing off from a gcloud that cannot help", () => {
  it("stops spawning gcloud entirely once it is not installed", async () => {
    failsWith("ENOENT");
    await expect(getGoogleAccessToken()).resolves.toBeNull();
    await expect(getGoogleAccessToken()).resolves.toBeNull();
    expect(execFileMock).toHaveBeenCalledTimes(1);
  });

  it("waits a minute before retrying after a non-ENOENT failure", async () => {
    vi.useFakeTimers();
    failsWith(1);
    await expect(getGoogleAccessToken()).resolves.toBeNull();
    await expect(getGoogleAccessToken()).resolves.toBeNull();
    expect(execFileMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60_001);
    mintsToken("late-token\n");
    await expect(getGoogleAccessToken()).resolves.toBe("late-token");
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });

  it("clears the backoff when a successful mint arrives", async () => {
    vi.useFakeTimers();
    failsWith(1);
    await expect(getGoogleAccessToken()).resolves.toBeNull();
    vi.advanceTimersByTime(60_001);
    mintsToken("recovered-token\n");
    await expect(getGoogleAccessToken()).resolves.toBe("recovered-token");

    invalidateGoogleAccessToken();
    mintsToken("another-token\n");
    await expect(getGoogleAccessToken()).resolves.toBe("another-token");
    expect(execFileMock).toHaveBeenCalledTimes(3);
  });
});

describe("invalidating a rejected credential", () => {
  it("re-mints with gcloud after a 401", async () => {
    await expect(getGoogleAccessToken()).resolves.toBe("gcloud-token");
    invalidateGoogleAccessToken();
    mintsToken("replacement-token\n");
    await expect(getGoogleAccessToken()).resolves.toBe("replacement-token");
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });

  it("falls through to gcloud once the environment token is rejected", async () => {
    setEnvToken("env-token");
    await expect(getGoogleAccessToken()).resolves.toBe("env-token");
    expect(execFileMock).not.toHaveBeenCalled();

    invalidateGoogleAccessToken();
    await expect(getGoogleAccessToken()).resolves.toBe("gcloud-token");
    expect(execFileMock).toHaveBeenCalledTimes(1);
  });

  it("lifts the failure backoff when there is nothing cached to drop", async () => {
    failsWith(1);
    await expect(getGoogleAccessToken()).resolves.toBeNull();
    expect(execFileMock).toHaveBeenCalledTimes(1);

    invalidateGoogleAccessToken();
    mintsToken("post-invalidate-token\n");
    await expect(getGoogleAccessToken()).resolves.toBe("post-invalidate-token");
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });
});
