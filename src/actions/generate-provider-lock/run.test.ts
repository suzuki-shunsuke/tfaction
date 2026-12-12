import { describe, it, expect, vi, beforeEach } from "vitest";
import { run, type RunInput } from "./run";
import * as commit from "../../commit";
import * as tfpal from "../../lib/tfpal";
import type * as aqua from "../../aqua";

vi.mock("@actions/core", () => ({
  startGroup: vi.fn(),
  endGroup: vi.fn(),
  info: vi.fn(),
}));

vi.mock("../../commit", () => ({
  create: vi.fn(),
}));

const createExecutor = (exitCode: number, stdout: string) => ({
  getExecOutput: vi.fn(() => Promise.resolve({ exitCode, stdout, stderr: "" })),
});

const createInput = (
  executor: ReturnType<typeof createExecutor>,
  isPullRequest = true,
): RunInput => ({
  isPullRequest,
  gitRootDir: "/repo",
  versionsFile: "providers/tf-provider-allowlist.yaml",
  lockFile: "providers/tf-provider-allowlist-lock.yaml",
  tfCommand: "tofu",
  executor: executor as unknown as aqua.Executor,
  githubToken: "token",
  serverRepository: "",
  newAppOctokit: () => ({}) as never,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("run", () => {
  it("runs tfpal generate in the git root directory", async () => {
    const executor = createExecutor(0, `{"updated":false,"errors":[]}`);
    await run(createInput(executor));
    expect(executor.getExecOutput).toHaveBeenCalledWith(
      "aqua",
      tfpal.buildArgs([
        "generate",
        "--allowlist-file",
        "providers/tf-provider-allowlist.yaml",
        "--lock-file",
        "providers/tf-provider-allowlist-lock.yaml",
        "--terraform-command",
        "tofu",
      ]),
      expect.objectContaining({ cwd: "/repo", ignoreReturnCode: true }),
    );
    expect(commit.create).not.toHaveBeenCalled();
  });

  it("commits the lock YAML and fails if it is updated", async () => {
    const executor = createExecutor(3, `{"updated":true,"errors":[]}`);
    await expect(run(createInput(executor))).rejects.toThrow(
      "providers/tf-provider-allowlist-lock.yaml is updated",
    );
    expect(commit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        commitMessage: "chore: update tf-provider-allowlist-lock.yaml",
        rootDir: "/repo",
        files: new Set(["providers/tf-provider-allowlist-lock.yaml"]),
      }),
    );
  });

  it("fails with the errors of tfpal without commit", async () => {
    const executor = createExecutor(1, `{"updated":false,"errors":["bad"]}`);
    await expect(run(createInput(executor))).rejects.toThrow(
      "failed to generate providers/tf-provider-allowlist-lock.yaml. tfpal failed with exit code 1:\n- bad",
    );
    expect(commit.create).not.toHaveBeenCalled();
  });

  it("fails without commit if tfpal outputs no JSON", async () => {
    const executor = createExecutor(1, "");
    await expect(run(createInput(executor))).rejects.toThrow(
      "without the JSON output",
    );
    expect(commit.create).not.toHaveBeenCalled();
  });

  it("fails outside pull requests without running tfpal", async () => {
    const executor = createExecutor(0, "");
    await expect(run(createInput(executor, false))).rejects.toThrow(
      "generate-provider-lock supports only pull_request events",
    );
    expect(executor.getExecOutput).not.toHaveBeenCalled();
  });
});
