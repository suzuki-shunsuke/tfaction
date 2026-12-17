import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { headerOnlyLockFile, runWithAllowlist } from "./allowlist";
import type { RunInput } from "./run";
import * as core from "@actions/core";
import * as commit from "../../commit";
import * as git from "../../lib/git";
import * as tfpal from "../../lib/tfpal";
import type * as aqua from "../../aqua";

vi.mock("@actions/core", () => ({
  startGroup: vi.fn(),
  endGroup: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("../../commit", () => ({
  create: vi.fn(),
}));

vi.mock("../../lib/git", () => ({
  isFileTracked: vi.fn(),
}));

const lockFileContent = "platforms: []\nproviders: []\n";

type Call = {
  cmd: string;
  args: string[];
  options: unknown;
  /** The content of .terraform.lock.hcl in the working directory when the command was run */
  lock?: string;
};

let gitRootDir: string;
let workingDir: string;
let calls: Call[];
/** The content of the lock YAML passed to tfpal */
let passedLockFile: string | undefined;
/** The path of the lock YAML passed to tfpal */
let passedLockPath: string | undefined;

const readLockFile = (): string | undefined => {
  const p = path.join(workingDir, ".terraform.lock.hcl");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : undefined;
};

const createExecutor = (
  exitCode: number,
  stdout: string,
  initError?: Error,
) => ({
  exec: vi.fn((cmd: string, args: string[], options: unknown) => {
    calls.push({ cmd, args, options, lock: readLockFile() });
    return initError ? Promise.reject(initError) : Promise.resolve(0);
  }),
  getExecOutput: vi.fn((cmd: string, args: string[], options: unknown) => {
    calls.push({ cmd, args, options });
    // tfpal args: ... <lock YAML> --output json
    passedLockPath = args[args.length - 3];
    passedLockFile = fs.readFileSync(passedLockPath, "utf8");
    return Promise.resolve({ exitCode, stdout, stderr: "" });
  }),
});

const createInput = (
  executor: ReturnType<typeof createExecutor>,
  isPullRequest: boolean,
  tfCommand = "terraform",
  isModule = false,
): RunInput => ({
  isPullRequest,
  isModule,
  workingDir,
  tfCommand,
  providersLockOpts: "",
  githubToken: "token",
  workspace: gitRootDir,
  gitRootDir,
  terragruntRunAvailable: false,
  executor: executor as unknown as aqua.Executor,
  serverRepository: "",
  newAppOctokit: () => ({}) as never,
  secrets: { SECRET: "s" },
});

const allowlist = {
  getLockFile: () => Promise.resolve(lockFileContent),
  lockFileName: "owner/repo/tf-provider-allowlist-lock.yaml",
};

const ok = JSON.stringify({
  errors: [],
  directories: [{ dir: ".", updated: false, errors: [] }],
});
const updated = JSON.stringify({
  errors: [],
  directories: [{ dir: ".", updated: true, errors: [] }],
});
const failed = JSON.stringify({
  errors: [],
  directories: [{ dir: ".", updated: false, errors: ["not allowed"] }],
});

beforeEach(() => {
  vi.clearAllMocks();
  gitRootDir = fs.mkdtempSync(path.join(os.tmpdir(), "tfaction-test-"));
  workingDir = path.join(gitRootDir, "foo");
  fs.mkdirSync(workingDir);
  calls = [];
  passedLockFile = undefined;
  passedLockPath = undefined;
});

afterEach(() => {
  fs.rmSync(gitRootDir, { recursive: true, force: true });
});

describe("runWithAllowlist", () => {
  it("runs tfpal lock and init -lockfile=readonly in pull requests", async () => {
    const executor = createExecutor(0, ok);
    await runWithAllowlist(createInput(executor, true, "tofu"), allowlist);
    expect(calls).toHaveLength(2);
    expect(calls[0].cmd).toBe("aqua");
    expect(calls[0].args).toStrictEqual(
      tfpal.buildArgs(["lock", "--terraform-command", "tofu", passedLockPath!]),
    );
    expect(calls[0].options).toMatchObject({
      cwd: workingDir,
      ignoreReturnCode: true,
      secretEnvs: { SECRET: "s" },
    });
    expect(passedLockFile).toBe(lockFileContent);
    // the temporary lock YAML is removed
    expect(fs.existsSync(passedLockPath!)).toBe(false);
    expect(calls[1].cmd).toBe("tofu");
    expect(calls[1].args).toStrictEqual([
      "init",
      "-input=false",
      "-lockfile=readonly",
    ]);
    expect(calls[1].options).toMatchObject({
      cwd: workingDir,
      secretEnvs: { SECRET: "s" },
      comment: { token: "token" },
    });
    expect(commit.create).not.toHaveBeenCalled();
  });

  it("runs tfpal lock --check outside pull requests", async () => {
    const executor = createExecutor(0, ok);
    await runWithAllowlist(createInput(executor, false), allowlist);
    expect(calls[0].args).toStrictEqual(
      tfpal.buildArgs(["lock", "--check", passedLockPath!]),
    );
    expect(calls[1].args).toStrictEqual([
      "init",
      "-input=false",
      "-lockfile=readonly",
    ]);
  });

  it("commits .terraform.lock.hcl and fails if tfpal updates it in pull requests", async () => {
    const executor = createExecutor(3, updated);
    await expect(
      runWithAllowlist(createInput(executor, true), allowlist),
    ).rejects.toThrow(
      ".terraform.lock.hcl is updated from the provider allowlist lock file",
    );
    expect(commit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        commitMessage: "chore: update .terraform.lock.hcl",
        files: new Set([path.join("foo", ".terraform.lock.hcl")]),
      }),
    );
    // init isn't run
    expect(calls).toHaveLength(1);
  });

  it("fails without commit and init if tfpal exits with 3 outside pull requests", async () => {
    const executor = createExecutor(3, updated);
    await expect(
      runWithAllowlist(createInput(executor, false), allowlist),
    ).rejects.toThrow("tfpal failed with exit code 3");
    expect(commit.create).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });

  it.each([true, false])(
    "fails with the errors of tfpal without init (pull request: %s)",
    async (isPullRequest) => {
      const executor = createExecutor(1, failed);
      await expect(
        runWithAllowlist(createInput(executor, isPullRequest), allowlist),
      ).rejects.toThrow(
        "provider_allowlist (owner/repo/tf-provider-allowlist-lock.yaml): tfpal failed with exit code 1:\n- not allowed",
      );
      expect(commit.create).not.toHaveBeenCalled();
      expect(calls).toHaveLength(1);
    },
  );

  it.each([true, false])(
    "posts a comment about the errors of tfpal (pull request: %s)",
    async (isPullRequest) => {
      const executor = createExecutor(1, failed);
      const postFailureComment = vi.fn(() => Promise.resolve());
      await expect(
        runWithAllowlist(createInput(executor, isPullRequest), {
          ...allowlist,
          postFailureComment,
        }),
      ).rejects.toThrow("tfpal failed with exit code 1:\n- not allowed");
      expect(postFailureComment).toHaveBeenCalledWith({
        command: isPullRequest
          ? "lock --terraform-command terraform"
          : "lock --check",
        exitCode: 1,
        errors: ["not allowed"],
        lockFileName: "owner/repo/tf-provider-allowlist-lock.yaml",
        message:
          "provider_allowlist (owner/repo/tf-provider-allowlist-lock.yaml): tfpal failed with exit code 1:\n- not allowed",
      });
      expect(calls).toHaveLength(1);
    },
  );

  it("posts a comment without errors if tfpal outputs no JSON", async () => {
    const executor = createExecutor(1, "");
    const postFailureComment = vi.fn(() => Promise.resolve());
    await expect(
      runWithAllowlist(createInput(executor, true), {
        ...allowlist,
        postFailureComment,
      }),
    ).rejects.toThrow("without the JSON output");
    expect(postFailureComment).toHaveBeenCalledWith(
      expect.objectContaining({ exitCode: 1, errors: [] }),
    );
  });

  it("fails with the errors of tfpal even if posting the comment fails", async () => {
    const executor = createExecutor(1, failed);
    const postFailureComment = vi.fn(() =>
      Promise.reject(new Error("forbidden")),
    );
    await expect(
      runWithAllowlist(createInput(executor, true), {
        ...allowlist,
        postFailureComment,
      }),
    ).rejects.toThrow("tfpal failed with exit code 1:\n- not allowed");
    expect(core.warning).toHaveBeenCalledWith(
      "Failed to post a comment about the failure of tfpal: forbidden",
    );
    expect(calls).toHaveLength(1);
  });

  it("doesn't post a comment if tfpal updates .terraform.lock.hcl in pull requests", async () => {
    const executor = createExecutor(3, updated);
    const postFailureComment = vi.fn(() => Promise.resolve());
    await expect(
      runWithAllowlist(createInput(executor, true), {
        ...allowlist,
        postFailureComment,
      }),
    ).rejects.toThrow(
      ".terraform.lock.hcl is updated from the provider allowlist lock file",
    );
    expect(postFailureComment).not.toHaveBeenCalled();
  });

  it("doesn't post a comment if tfpal succeeds", async () => {
    const executor = createExecutor(0, ok);
    const postFailureComment = vi.fn(() => Promise.resolve());
    await runWithAllowlist(createInput(executor, true), {
      ...allowlist,
      postFailureComment,
    });
    expect(postFailureComment).not.toHaveBeenCalled();
  });

  it("fails without init if tfpal outputs no JSON", async () => {
    const executor = createExecutor(1, "");
    await expect(
      runWithAllowlist(createInput(executor, true), allowlist),
    ).rejects.toThrow("without the JSON output");
    expect(calls).toHaveLength(1);
  });

  it("fails with an unsupported command without running anything", async () => {
    const executor = createExecutor(0, ok);
    await expect(
      runWithAllowlist(createInput(executor, true, "terraform-ls"), allowlist),
    ).rejects.toThrow(
      "provider_allowlist supports only terraform, tofu, and terragrunt, but terraform_command is terraform-ls",
    );
    expect(calls).toHaveLength(0);
  });

  it.each([true, false])(
    "runs tfpal and the readonly init through terragrunt run (pull request: %s)",
    async (isPullRequest) => {
      const lock = 'provider "registry.terraform.io/hashicorp/null" {}\n';
      fs.writeFileSync(path.join(workingDir, ".terraform.lock.hcl"), lock);
      const executor = createExecutor(0, ok);
      await runWithAllowlist(
        createInput(executor, isPullRequest, "terragrunt"),
        allowlist,
      );
      expect(calls).toHaveLength(2);
      expect(calls[0].args).toStrictEqual(
        tfpal.buildArgs(
          isPullRequest
            ? ["lock", "--terraform-command", "terragrunt", passedLockPath!]
            : ["lock", "--check", passedLockPath!],
        ),
      );
      expect(calls[1].cmd).toBe("terragrunt");
      expect(calls[1].args).toStrictEqual([
        "run",
        "--",
        "init",
        "-input=false",
        "-lockfile=readonly",
      ]);
      expect(calls[1].options).toMatchObject({
        cwd: workingDir,
        secretEnvs: { SECRET: "s" },
        // the Provider Cache Server ignores -lockfile=readonly before Terragrunt v1.1.1
        env: { TG_PROVIDER_CACHE: "false", TERRAGRUNT_PROVIDER_CACHE: "false" },
        group: "terragrunt run -- init -lockfile=readonly",
        comment: { token: "token" },
      });
      // the existing lock file is used as is
      expect(calls[1].lock).toBe(lock);
      expect(readLockFile()).toBe(lock);
    },
  );

  it.each([undefined, new Error("init failed")])(
    "runs the readonly init through terragrunt with the lock file without providers if the lock file doesn't exist (error: %s)",
    async (initError) => {
      const executor = createExecutor(0, ok, initError);
      const p = runWithAllowlist(
        createInput(executor, true, "terragrunt"),
        allowlist,
      );
      if (initError) {
        await expect(p).rejects.toThrow("init failed");
      } else {
        await p;
      }
      expect(calls[1].lock).toBe(headerOnlyLockFile);
      // the lock file without providers is removed
      expect(readLockFile()).toBeUndefined();
    },
  );

  it("doesn't put the lock file without providers with terraform", async () => {
    const executor = createExecutor(0, ok);
    await runWithAllowlist(createInput(executor, true), allowlist);
    expect(calls[1].lock).toBeUndefined();
  });

  it("fails if the lock YAML can't be got", async () => {
    const executor = createExecutor(0, ok);
    await expect(
      runWithAllowlist(createInput(executor, true), {
        ...allowlist,
        getLockFile: () => Promise.reject(new Error("not found")),
      }),
    ).rejects.toThrow("not found");
    expect(calls).toHaveLength(0);
  });
  describe("module", () => {
    it.each([true, false])(
      "doesn't check if the lock file is tracked for a root module (pull request: %s)",
      async (isPullRequest) => {
        const executor = createExecutor(0, ok);
        await runWithAllowlist(createInput(executor, isPullRequest), allowlist);
        expect(git.isFileTracked).not.toHaveBeenCalled();
      },
    );

    it("commits a new untracked lock file of a root module in pull requests", async () => {
      const executor = createExecutor(3, updated);
      await expect(
        runWithAllowlist(createInput(executor, true), allowlist),
      ).rejects.toThrow(
        ".terraform.lock.hcl is updated from the provider allowlist lock file",
      );
      expect(commit.create).toHaveBeenCalledOnce();
    });

    it("commits the tracked lock file and fails if tfpal updates it in pull requests", async () => {
      vi.mocked(git.isFileTracked).mockResolvedValue(true);
      const executor = createExecutor(3, updated);
      await expect(
        runWithAllowlist(
          createInput(executor, true, "terraform", true),
          allowlist,
        ),
      ).rejects.toThrow(
        ".terraform.lock.hcl is updated from the provider allowlist lock file",
      );
      expect(git.isFileTracked).toHaveBeenCalledWith(
        ".terraform.lock.hcl",
        workingDir,
      );
      expect(calls[0].args).toStrictEqual(
        tfpal.buildArgs([
          "lock",
          "--terraform-command",
          "terraform",
          passedLockPath!,
        ]),
      );
      expect(commit.create).toHaveBeenCalledWith(
        expect.objectContaining({
          commitMessage: "chore: update .terraform.lock.hcl",
          files: new Set([path.join("foo", ".terraform.lock.hcl")]),
        }),
      );
      // init isn't run
      expect(calls).toHaveLength(1);
    });

    it.each([true, false])(
      "doesn't commit the untracked lock file and runs the readonly init (pull request: %s)",
      async (isPullRequest) => {
        vi.mocked(git.isFileTracked).mockResolvedValue(false);
        const executor = createExecutor(3, updated);
        await runWithAllowlist(
          createInput(executor, isPullRequest, "terraform", true),
          allowlist,
        );
        // the lock file is generated even outside pull requests
        expect(calls[0].args).toStrictEqual(
          tfpal.buildArgs([
            "lock",
            "--terraform-command",
            "terraform",
            passedLockPath!,
          ]),
        );
        expect(commit.create).not.toHaveBeenCalled();
        expect(calls).toHaveLength(2);
        expect(calls[1].args).toStrictEqual([
          "init",
          "-input=false",
          "-lockfile=readonly",
        ]);
      },
    );

    it("runs tfpal lock --check for the tracked lock file outside pull requests", async () => {
      vi.mocked(git.isFileTracked).mockResolvedValue(true);
      const executor = createExecutor(0, ok);
      await runWithAllowlist(
        createInput(executor, false, "terraform", true),
        allowlist,
      );
      expect(calls[0].args).toStrictEqual(
        tfpal.buildArgs(["lock", "--check", passedLockPath!]),
      );
      expect(calls).toHaveLength(2);
    });

    it("passes --terraform-command terragrunt for the untracked lock file outside pull requests", async () => {
      vi.mocked(git.isFileTracked).mockResolvedValue(false);
      const executor = createExecutor(0, ok);
      await runWithAllowlist(
        createInput(executor, false, "terragrunt", true),
        allowlist,
      );
      expect(calls[0].args).toStrictEqual(
        tfpal.buildArgs([
          "lock",
          "--terraform-command",
          "terragrunt",
          passedLockPath!,
        ]),
      );
      expect(calls[1].cmd).toBe("terragrunt");
      expect(calls[1].args).toStrictEqual([
        "run",
        "--",
        "init",
        "-input=false",
        "-lockfile=readonly",
      ]);
    });

    it("doesn't put the lock file without providers with terragrunt", async () => {
      vi.mocked(git.isFileTracked).mockResolvedValue(false);
      const executor = createExecutor(0, ok);
      await runWithAllowlist(
        createInput(executor, true, "terragrunt", true),
        allowlist,
      );
      expect(calls[1].lock).toBeUndefined();
    });

    it("leaves the lock file generated by tfpal", async () => {
      vi.mocked(git.isFileTracked).mockResolvedValue(false);
      const lock = 'provider "registry.terraform.io/hashicorp/null" {}\n';
      fs.writeFileSync(path.join(workingDir, ".terraform.lock.hcl"), lock);
      const executor = createExecutor(3, updated);
      await runWithAllowlist(
        createInput(executor, true, "terraform", true),
        allowlist,
      );
      expect(readLockFile()).toBe(lock);
    });

    it.each([true, false])(
      "fails with the errors of tfpal without init (tracked: %s)",
      async (tracked) => {
        vi.mocked(git.isFileTracked).mockResolvedValue(tracked);
        const executor = createExecutor(1, failed);
        await expect(
          runWithAllowlist(
            createInput(executor, true, "terraform", true),
            allowlist,
          ),
        ).rejects.toThrow("tfpal failed with exit code 1");
        expect(commit.create).not.toHaveBeenCalled();
        expect(calls).toHaveLength(1);
      },
    );
  });
});
