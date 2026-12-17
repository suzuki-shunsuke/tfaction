import { describe, it, expect, vi, beforeEach } from "vitest";
import * as fs from "fs";
import { isPullRequestEvent, run, type RunInput } from "./run";
import type * as aqua from "../../aqua";

const newAppOctokit = () => ({ request: () => Promise.resolve({ data: {} }) });

vi.mock("@actions/core", () => ({
  startGroup: vi.fn(),
  endGroup: vi.fn(),
  info: vi.fn(),
}));

vi.mock("fs", async () => {
  const actual = await vi.importActual<typeof fs>("fs");
  return {
    ...actual,
    existsSync: vi.fn(),
    readFileSync: vi.fn(),
    writeFileSync: vi.fn(),
    unlinkSync: vi.fn(),
  };
});

vi.mock("../../lib/git", () => ({
  hasFileChanged: vi.fn(),
}));

vi.mock("../../commit", () => ({
  create: vi.fn(),
}));

vi.mock("./allowlist", () => ({
  runWithAllowlist: vi.fn(),
}));

const createMockExecutor = () => ({
  exec: vi.fn().mockResolvedValue(0),
  getExecOutput: vi.fn().mockResolvedValue({
    exitCode: 0,
    stdout: "",
    stderr: "",
  }),
  installDir: "/mock/install",
  githubToken: "mock-token",
  env: vi.fn(),
  buildArgs: vi.fn(),
});

type MockExecutor = ReturnType<typeof createMockExecutor>;

type ExecOptions = {
  listeners?: { stdout?: (data: Buffer) => void };
};

/** Makes the mock exec fail once, writing the output to the given listeners. */
const failOnceWithOutput = (executor: MockExecutor, output: string) => {
  executor.exec.mockImplementationOnce(
    (_cmd: string, _args: string[], options?: ExecOptions) => {
      options?.listeners?.stdout?.(Buffer.from(output));
      return Promise.resolve(1);
    },
  );
};

const lockFilePath = "/test/working/dir/.terraform.lock.hcl";

const lockContent = `provider "registry.terraform.io/hashicorp/null" {
  version = "3.2.1"
  hashes = [
    "h1:aaa=",
  ]
}

provider "registry.terraform.io/hashicorp/random" {
  version = "3.5.0"
  hashes = [
    "h1:bbb=",
  ]
}
`;

const lockContentWithoutNull = `provider "registry.terraform.io/hashicorp/random" {
  version = "3.5.0"
  hashes = [
    "h1:bbb=",
  ]
}
`;

const lockConflictOutput = `Error: Failed to query available provider packages

Could not retrieve the list of available versions for provider
hashicorp/null: locked provider registry.terraform.io/hashicorp/null 3.2.1
does not match configured version constraint 3.2.2; must use terraform init
-upgrade to allow selection of new versions
`;

const checksumMismatchOutput = `Error: Failed to install provider

Error while installing hashicorp/null v3.2.1: the current package for
registry.terraform.io/hashicorp/null 3.2.1 doesn't match any of the checksums
previously recorded in the dependency lock file
`;

const createBaseInput = (executor: MockExecutor): RunInput => ({
  isPullRequest: false,
  workingDir: "/test/working/dir",
  tfCommand: "terraform",
  providersLockOpts:
    "-platform=windows_amd64 -platform=linux_amd64 -platform=darwin_amd64",
  githubToken: "test-token",
  workspace: "/github/workspace",
  gitRootDir: "/github/workspace",
  terragruntRunAvailable: false,
  executor: executor as unknown as aqua.Executor,
  serverRepository: "",
  newAppOctokit,
});

describe("isPullRequestEvent", () => {
  it("returns true for pull_request", () => {
    expect(isPullRequestEvent("pull_request")).toBe(true);
  });

  it("returns true for pull_request_target", () => {
    expect(isPullRequestEvent("pull_request_target")).toBe(true);
  });

  it("returns false for push", () => {
    expect(isPullRequestEvent("push")).toBe(false);
  });

  it("returns false for schedule", () => {
    expect(isPullRequestEvent("schedule")).toBe(false);
  });
});

describe("run", () => {
  let mockExecutor: MockExecutor;

  beforeEach(() => {
    vi.clearAllMocks();
    mockExecutor = createMockExecutor();
  });

  it("non-PR: calls init with comment and providers", async () => {
    const input = createBaseInput(mockExecutor);

    await run(input);

    expect(mockExecutor.exec).toHaveBeenCalledTimes(2);
    // init with comment
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      1,
      "terraform",
      ["init", "-input=false"],
      expect.objectContaining({
        cwd: "/test/working/dir",
        comment: { token: "test-token" },
      }),
    );
    // providers
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      2,
      "terraform",
      ["providers"],
      expect.objectContaining({
        cwd: "/test/working/dir",
        group: "terraform providers",
      }),
    );
  });

  it("PR, init succeeds, lock not changed: init + providers lock + providers, no commit", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const gitMod = await import("../../lib/git");
    vi.mocked(gitMod.hasFileChanged).mockResolvedValue(false);
    const commitMod = await import("../../commit");

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
    };

    await run(input);

    // init + providers lock + providers = 3 exec calls
    expect(mockExecutor.exec).toHaveBeenCalledTimes(3);
    // init (no comment, ignoreReturnCode)
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      1,
      "terraform",
      ["init", "-input=false"],
      expect.objectContaining({ ignoreReturnCode: true }),
    );
    // providers lock
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      2,
      "terraform",
      expect.arrayContaining(["providers", "lock"]),
      expect.objectContaining({
        comment: { token: "test-token" },
      }),
    );
    // providers
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      3,
      "terraform",
      ["providers"],
      expect.any(Object),
    );
    expect(commitMod.create).not.toHaveBeenCalled();
  });

  it("PR, init fails because of lock conflicts: removes the conflicting providers from the lock file and retries init without -upgrade", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(lockContent);
    const gitMod = await import("../../lib/git");
    vi.mocked(gitMod.hasFileChanged).mockResolvedValue(false);
    failOnceWithOutput(mockExecutor, lockConflictOutput);

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
    };

    await run(input);

    expect(fs.writeFileSync).toHaveBeenCalledWith(
      lockFilePath,
      lockContentWithoutNull,
    );
    // init + init + providers lock + providers = 4 exec calls
    expect(mockExecutor.exec).toHaveBeenCalledTimes(4);
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      2,
      "terraform",
      ["init", "-input=false"],
      expect.objectContaining({
        comment: { token: "test-token" },
        group:
          "terraform init (after removing locked providers that conflict with constraints)",
      }),
    );
    for (const call of mockExecutor.exec.mock.calls) {
      expect(call[1]).not.toContain("-upgrade");
    }
  });

  it("PR, init fails for another reason: retries init once without changing the lock file", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(lockContent);
    const gitMod = await import("../../lib/git");
    vi.mocked(gitMod.hasFileChanged).mockResolvedValue(false);
    failOnceWithOutput(mockExecutor, checksumMismatchOutput);

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
    };

    await run(input);

    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(mockExecutor.exec).toHaveBeenCalledTimes(4);
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      2,
      "terraform",
      ["init", "-input=false"],
      expect.objectContaining({
        comment: { token: "test-token" },
        group: "terraform init (retry)",
      }),
    );
  });

  it("PR, init fails for another reason and the retry fails: throws without providers lock", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(lockContent);
    const commitMod = await import("../../commit");
    failOnceWithOutput(mockExecutor, checksumMismatchOutput);
    mockExecutor.exec.mockRejectedValueOnce(
      new Error("Command failed with exit code 1"),
    );

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
    };

    await expect(run(input)).rejects.toThrow("Command failed");
    expect(mockExecutor.exec).toHaveBeenCalledTimes(2);
    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(commitMod.create).not.toHaveBeenCalled();
  });

  it("PR, init fails because of lock conflicts and the retry fails: throws without committing", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(lockContent);
    const commitMod = await import("../../commit");
    failOnceWithOutput(mockExecutor, lockConflictOutput);
    mockExecutor.exec.mockRejectedValueOnce(
      new Error("Command failed with exit code 1"),
    );

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
    };

    await expect(run(input)).rejects.toThrow("Command failed");
    expect(mockExecutor.exec).toHaveBeenCalledTimes(2);
    expect(commitMod.create).not.toHaveBeenCalled();
  });

  it.each([
    [true, { TG_SOURCE_UPDATE: "true" }],
    [false, { TERRAGRUNT_SOURCE_UPDATE: "true" }],
  ])(
    "PR, terragrunt (run available: %s), init fails because of lock conflicts: makes Terragrunt refresh its cache",
    async (terragruntRunAvailable, env) => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readFileSync).mockReturnValue(lockContent);
      const gitMod = await import("../../lib/git");
      vi.mocked(gitMod.hasFileChanged).mockResolvedValue(false);
      failOnceWithOutput(mockExecutor, lockConflictOutput);

      const input = {
        ...createBaseInput(mockExecutor),
        isPullRequest: true,
        tfCommand: "terragrunt",
        terragruntRunAvailable,
      };

      await run(input);

      expect(mockExecutor.exec).toHaveBeenNthCalledWith(
        2,
        "terragrunt",
        ["init", "-input=false"],
        expect.objectContaining({ env }),
      );
    },
  );

  it("PR, terragrunt, init fails for another reason: doesn't make Terragrunt refresh its cache", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(lockContent);
    const gitMod = await import("../../lib/git");
    vi.mocked(gitMod.hasFileChanged).mockResolvedValue(false);
    failOnceWithOutput(mockExecutor, checksumMismatchOutput);

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
      tfCommand: "terragrunt",
      terragruntRunAvailable: true,
    };

    await run(input);

    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      2,
      "terragrunt",
      ["init", "-input=false"],
      expect.objectContaining({ env: undefined }),
    );
  });

  it("PR, OpenTofu reports a conflict of a provider locked in Terraform's registry: removes it", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(lockContent);
    const gitMod = await import("../../lib/git");
    vi.mocked(gitMod.hasFileChanged).mockResolvedValue(false);
    failOnceWithOutput(
      mockExecutor,
      `Error: Failed to resolve provider packages

Could not resolve provider hashicorp/null: locked provider
registry.opentofu.org/hashicorp/null 3.2.1 does not match configured version
constraint 3.2.2; must use tofu init -upgrade to allow selection of new
versions
`,
    );

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
      tfCommand: "tofu",
    };

    await run(input);

    expect(fs.writeFileSync).toHaveBeenCalledWith(
      lockFilePath,
      lockContentWithoutNull,
    );
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      2,
      "tofu",
      ["init", "-input=false"],
      expect.objectContaining({
        group:
          "tofu init (after removing locked providers that conflict with constraints)",
      }),
    );
  });

  it("PR, a conflicting provider isn't in the lock file: retries init without changing the lock file", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(lockContentWithoutNull);
    const gitMod = await import("../../lib/git");
    vi.mocked(gitMod.hasFileChanged).mockResolvedValue(false);
    failOnceWithOutput(mockExecutor, lockConflictOutput);

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
    };

    await run(input);

    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      2,
      "terraform",
      ["init", "-input=false"],
      expect.objectContaining({ group: "terraform init (retry)" }),
    );
  });

  it("PR, lock file changed: calls commit.create and throws", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const gitMod = await import("../../lib/git");
    vi.mocked(gitMod.hasFileChanged).mockResolvedValue(true);
    const commitMod = await import("../../commit");

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
    };

    await expect(run(input)).rejects.toThrow(".terraform.lock.hcl is updated");

    expect(commitMod.create).toHaveBeenCalledWith(
      expect.objectContaining({
        commitMessage: "chore: update .terraform.lock.hcl",
        githubToken: "test-token",
      }),
    );
  });

  it("PR, lock file new (did not exist before): calls commit.create without hasFileChanged and throws", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    const gitMod = await import("../../lib/git");
    const commitMod = await import("../../commit");

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
    };

    await expect(run(input)).rejects.toThrow(".terraform.lock.hcl is updated");

    expect(gitMod.hasFileChanged).not.toHaveBeenCalled();
    expect(commitMod.create).toHaveBeenCalledWith(
      expect.objectContaining({
        commitMessage: "chore: update .terraform.lock.hcl",
      }),
    );
  });

  it("PR, lock file not changed: does not call commit.create", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const gitMod = await import("../../lib/git");
    vi.mocked(gitMod.hasFileChanged).mockResolvedValue(false);
    const commitMod = await import("../../commit");

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
    };

    await run(input);

    expect(commitMod.create).not.toHaveBeenCalled();
  });

  it("terragrunt run available: uses run -- prefix on providers lock and providers", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const gitMod = await import("../../lib/git");
    vi.mocked(gitMod.hasFileChanged).mockResolvedValue(false);

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
      tfCommand: "terragrunt",
      terragruntRunAvailable: true,
    };

    await run(input);

    // providers lock with run -- prefix
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      2,
      "terragrunt",
      expect.arrayContaining(["run", "--", "providers", "lock"]),
      expect.objectContaining({
        group: "terragrunt run -- providers lock",
      }),
    );
    // providers with run -- prefix
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      3,
      "terragrunt",
      ["run", "--", "providers"],
      expect.objectContaining({
        group: "terragrunt run -- providers",
      }),
    );
  });

  it.each([true, false])(
    "provider_allowlist with terragrunt (run available: %s): runs providers with --no-auto-init",
    async (terragruntRunAvailable) => {
      const allowlistMod = await import("./allowlist");
      const input = {
        ...createBaseInput(mockExecutor),
        isPullRequest: true,
        tfCommand: "terragrunt",
        terragruntRunAvailable,
        providerAllowlist: {
          getLockFile: () => Promise.resolve(""),
          lockFileName: "lock.yaml",
        },
      };

      await run(input);

      expect(allowlistMod.runWithAllowlist).toHaveBeenCalledWith(
        input,
        input.providerAllowlist,
      );
      expect(mockExecutor.exec).toHaveBeenCalledTimes(1);
      expect(mockExecutor.exec).toHaveBeenCalledWith(
        "terragrunt",
        ["run", "--no-auto-init", "--", "providers"],
        expect.objectContaining({
          group: "terragrunt run --no-auto-init -- providers",
        }),
      );
    },
  );

  it("provider_allowlist with terraform: runs providers", async () => {
    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
      providerAllowlist: {
        getLockFile: () => Promise.resolve(""),
        lockFileName: "lock.yaml",
      },
    };

    await run(input);

    expect(mockExecutor.exec).toHaveBeenCalledTimes(1);
    expect(mockExecutor.exec).toHaveBeenCalledWith(
      "terraform",
      ["providers"],
      expect.objectContaining({ group: "terraform providers" }),
    );
  });

  it("terragrunt run not available: no run -- prefix", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const gitMod = await import("../../lib/git");
    vi.mocked(gitMod.hasFileChanged).mockResolvedValue(false);

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
      tfCommand: "terragrunt",
      terragruntRunAvailable: false,
    };

    await run(input);

    // providers lock without run -- prefix
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      2,
      "terragrunt",
      expect.arrayContaining(["providers", "lock"]),
      expect.objectContaining({
        group: "terragrunt providers lock",
      }),
    );
    // Ensure "run" is not in the args
    const lockCallArgs = mockExecutor.exec.mock.calls[1][1] as string[];
    expect(lockCallArgs).not.toContain("run");

    // providers without run -- prefix
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      3,
      "terragrunt",
      ["providers"],
      expect.objectContaining({
        group: "terragrunt providers",
      }),
    );
  });

  it("splits providersLockOpts by whitespace correctly", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const gitMod = await import("../../lib/git");
    vi.mocked(gitMod.hasFileChanged).mockResolvedValue(false);

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
      providersLockOpts: "-platform=linux_amd64  -platform=darwin_arm64",
    };

    await run(input);

    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      2,
      "terraform",
      ["providers", "lock", "-platform=linux_amd64", "-platform=darwin_arm64"],
      expect.any(Object),
    );
  });

  it("empty providersLockOpts: produces providers lock with no extra args", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const gitMod = await import("../../lib/git");
    vi.mocked(gitMod.hasFileChanged).mockResolvedValue(false);

    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: true,
      providersLockOpts: "",
    };

    await run(input);

    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      2,
      "terraform",
      ["providers", "lock"],
      expect.any(Object),
    );
  });

  it("non-PR + terragrunt: no run -- for init, uses run -- for providers", async () => {
    const input = {
      ...createBaseInput(mockExecutor),
      isPullRequest: false,
      tfCommand: "terragrunt",
      terragruntRunAvailable: true,
    };

    await run(input);

    expect(mockExecutor.exec).toHaveBeenCalledTimes(2);
    // init (no run -- prefix)
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      1,
      "terragrunt",
      ["init", "-input=false"],
      expect.any(Object),
    );
    // providers with run -- prefix
    expect(mockExecutor.exec).toHaveBeenNthCalledWith(
      2,
      "terragrunt",
      ["run", "--", "providers"],
      expect.objectContaining({
        group: "terragrunt run -- providers",
      }),
    );
  });

  it.each([
    ["terraform", false, ["providers"]],
    ["terragrunt", true, ["run", "--no-auto-init", "--", "providers"]],
  ])(
    "provider_allowlist with a module (%s): runs runWithAllowlist and providers without restoring the lock file",
    async (tfCommand, terragruntRunAvailable, providersArgs) => {
      const allowlistMod = await import("./allowlist");
      const commitMod = await import("../../commit");
      const input = {
        ...createBaseInput(mockExecutor),
        isPullRequest: true,
        isModule: true,
        tfCommand,
        terragruntRunAvailable,
        providerAllowlist: {
          getLockFile: () => Promise.resolve(""),
          lockFileName: "lock.yaml",
        },
      };

      await run(input);

      expect(allowlistMod.runWithAllowlist).toHaveBeenCalledWith(
        input,
        input.providerAllowlist,
      );
      // only providers is run: no init without -lockfile=readonly
      expect(mockExecutor.exec).toHaveBeenCalledTimes(1);
      expect(mockExecutor.exec).toHaveBeenCalledWith(
        tfCommand,
        providersArgs,
        expect.any(Object),
      );
      expect(commitMod.create).not.toHaveBeenCalled();
      expect(fs.unlinkSync).not.toHaveBeenCalled();
      expect(fs.writeFileSync).not.toHaveBeenCalled();
    },
  );

  describe("isModule", () => {
    it("PR + module: skips providers lock, runs init + providers", async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false);
      const commitMod = await import("../../commit");

      const input = {
        ...createBaseInput(mockExecutor),
        isPullRequest: true,
        isModule: true,
      };

      await run(input);

      // init + providers = 2 exec calls (no providers lock)
      expect(mockExecutor.exec).toHaveBeenCalledTimes(2);
      expect(mockExecutor.exec).toHaveBeenNthCalledWith(
        1,
        "terraform",
        ["init", "-input=false"],
        expect.objectContaining({ ignoreReturnCode: true }),
      );
      expect(mockExecutor.exec).toHaveBeenNthCalledWith(
        2,
        "terraform",
        ["providers"],
        expect.any(Object),
      );
      expect(commitMod.create).not.toHaveBeenCalled();
    });

    it("PR + module: deletes lock file created by init", async () => {
      // Before init: doesn't exist. After init: exists.
      vi.mocked(fs.existsSync).mockImplementation((p) => {
        if (p === "/test/working/dir/.terraform.lock.hcl") {
          const calls = vi
            .mocked(fs.existsSync)
            .mock.calls.filter((c) => c[0] === p);
          // First call (before init): false, second call (after init): true
          return calls.length > 1;
        }
        return false;
      });

      const input = {
        ...createBaseInput(mockExecutor),
        isPullRequest: true,
        isModule: true,
      };

      await run(input);

      expect(fs.unlinkSync).toHaveBeenCalledWith(
        "/test/working/dir/.terraform.lock.hcl",
      );
    });

    it("PR + module: reverts lock file modified by init", async () => {
      const originalContent = "original lock content";
      const modifiedContent = "modified lock content";

      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readFileSync).mockImplementation(() => {
        return vi.mocked(fs.readFileSync).mock.calls.length <= 1
          ? originalContent
          : modifiedContent;
      });

      const input = {
        ...createBaseInput(mockExecutor),
        isPullRequest: true,
        isModule: true,
      };

      await run(input);

      expect(fs.writeFileSync).toHaveBeenCalledWith(
        "/test/working/dir/.terraform.lock.hcl",
        originalContent,
      );
    });

    it("PR + module: does nothing when lock file is unchanged", async () => {
      const content = "unchanged lock content";

      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readFileSync).mockReturnValue(content);

      const input = {
        ...createBaseInput(mockExecutor),
        isPullRequest: true,
        isModule: true,
      };

      await run(input);

      expect(fs.writeFileSync).not.toHaveBeenCalled();
      expect(fs.unlinkSync).not.toHaveBeenCalled();
    });

    it("PR + module: does not commit or throw", async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readFileSync).mockReturnValue("content");
      const commitMod = await import("../../commit");

      const input = {
        ...createBaseInput(mockExecutor),
        isPullRequest: true,
        isModule: true,
      };

      await expect(run(input)).resolves.toBeUndefined();
      expect(commitMod.create).not.toHaveBeenCalled();
    });

    it("PR + module, init fails because of lock conflicts: retries init and restores the lock file", async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readFileSync).mockImplementation(() => {
        // Before init and when removing providers: the original content.
        // After the retry: init wrote the updated lock file.
        return vi.mocked(fs.readFileSync).mock.calls.length <= 2
          ? lockContent
          : "updated lock content";
      });
      failOnceWithOutput(mockExecutor, lockConflictOutput);

      const input = {
        ...createBaseInput(mockExecutor),
        isPullRequest: true,
        isModule: true,
      };

      await run(input);

      // init + init + providers = 3 exec calls
      expect(mockExecutor.exec).toHaveBeenCalledTimes(3);
      expect(mockExecutor.exec).toHaveBeenNthCalledWith(
        2,
        "terraform",
        ["init", "-input=false"],
        expect.objectContaining({
          comment: { token: "test-token" },
        }),
      );
      expect(fs.writeFileSync).toHaveBeenNthCalledWith(
        1,
        lockFilePath,
        lockContentWithoutNull,
      );
      expect(fs.writeFileSync).toHaveBeenLastCalledWith(
        lockFilePath,
        lockContent,
      );
    });
  });
});
