import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { runWithAllowlist } from "./allowlist";
import { run, type RunInput } from "./run";
import * as commit from "../../commit";
import type * as aqua from "../../aqua";

vi.mock("@actions/core", () => ({
  startGroup: vi.fn(),
  endGroup: vi.fn(),
  info: vi.fn(),
}));

vi.mock("../../commit", () => ({
  create: vi.fn(),
}));

const nullAddr = "registry.terraform.io/hashicorp/null";

const lockFileContent = `platforms:
  - "linux_amd64"
providers:
  - provider: "${nullAddr}"
    versions:
      - version: "3.2.3"
        zh:
          - "zh:b"
        h1:
          linux_amd64: "h1:a"
`;

const providersOutput = `
Providers required by configuration:
.
├── provider[${nullAddr}] 3.2.3
├── provider[terraform.io/builtin/terraform]
└── module.m
    └── provider[${nullAddr}] >= 3.0.0
`;

const expectedLock = `# This file is maintained automatically by "terraform init".
# Manual edits may be lost in future updates.

provider "${nullAddr}" {
  version     = "3.2.3"
  constraints = ">= 3.0.0, 3.2.3"
  hashes = [
    "h1:a",
    "zh:b",
  ]
}
`;

type Call = { cmd: string; args: string[] };

let gitRootDir: string;
let workingDir: string;
let lockFile: string;
let calls: Call[];
/** The content of .terraform.lock.hcl while `providers` runs */
let lockDuringProviders: string | undefined;

const createExecutor = (output: string, providersExitCode = 0) => ({
  exec: vi.fn((cmd: string, args: string[]) => {
    calls.push({ cmd, args });
    return Promise.resolve(0);
  }),
  getExecOutput: vi.fn((cmd: string, args: string[]) => {
    calls.push({ cmd, args });
    if (args[0] === "init") {
      // init with the empty plugin directory creates plugin_path
      fs.mkdirSync(path.join(workingDir, ".terraform"), { recursive: true });
      fs.writeFileSync(
        path.join(workingDir, ".terraform", "plugin_path"),
        "[]",
      );
      return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
    }
    lockDuringProviders = fs.existsSync(lockFile)
      ? fs.readFileSync(lockFile, "utf8")
      : undefined;
    return Promise.resolve({
      exitCode: providersExitCode,
      stdout: output,
      stderr: "",
    });
  }),
});

const createInput = (
  executor: ReturnType<typeof createExecutor>,
  isPullRequest: boolean,
): RunInput => ({
  isPullRequest,
  workingDir,
  tfCommand: "terraform",
  providersLockOpts: "",
  githubToken: "token",
  workspace: gitRootDir,
  gitRootDir,
  terragruntRunAvailable: false,
  executor: executor as unknown as aqua.Executor,
  serverRepository: "",
  newAppOctokit: () => ({}) as never,
});

const allowlist = {
  getLockFile: () => Promise.resolve(lockFileContent),
  lockFileName: "owner/repo/tf-provider-allowlist-lock.yaml",
};

beforeEach(() => {
  vi.clearAllMocks();
  gitRootDir = fs.mkdtempSync(path.join(os.tmpdir(), "tfaction-test-"));
  workingDir = path.join(gitRootDir, "foo");
  fs.mkdirSync(workingDir);
  lockFile = path.join(workingDir, ".terraform.lock.hcl");
  calls = [];
  lockDuringProviders = undefined;
});

afterEach(() => {
  fs.rmSync(gitRootDir, { recursive: true, force: true });
});

describe("runWithAllowlist", () => {
  it("lists providers without installing them and without the lock file", async () => {
    fs.writeFileSync(lockFile, expectedLock);
    const executor = createExecutor(providersOutput);
    await runWithAllowlist(createInput(executor, true), allowlist);
    expect(calls[0].args[0]).toBe("init");
    expect(calls[0].args[2]).toMatch(/^-plugin-dir=/);
    expect(calls[1].args).toStrictEqual(["providers"]);
    expect(lockDuringProviders).toBeUndefined();
    // the lock file is restored and plugin_path is removed
    expect(fs.readFileSync(lockFile, "utf8")).toBe(expectedLock);
    expect(
      fs.existsSync(path.join(workingDir, ".terraform", "plugin_path")),
    ).toBe(false);
    expect(calls[2].args).toStrictEqual([
      "init",
      "-input=false",
      "-lockfile=readonly",
    ]);
    expect(commit.create).not.toHaveBeenCalled();
  });

  it("generates and commits the lock file in a pull request", async () => {
    const executor = createExecutor(providersOutput);
    await expect(
      runWithAllowlist(createInput(executor, true), allowlist),
    ).rejects.toThrow(".terraform.lock.hcl is updated");
    expect(fs.readFileSync(lockFile, "utf8")).toBe(expectedLock);
    expect(commit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        files: new Set(["foo/.terraform.lock.hcl"]),
      }),
    );
    expect(calls.map((c) => c.args[0])).toStrictEqual(["init", "providers"]);
  });

  it("replaces hashes which aren't in the provider allowlist lock file in a pull request", async () => {
    fs.writeFileSync(lockFile, expectedLock.replace('"zh:b"', '"zh:x"'));
    const executor = createExecutor(providersOutput);
    await expect(
      runWithAllowlist(createInput(executor, true), allowlist),
    ).rejects.toThrow(".terraform.lock.hcl is updated");
    expect(fs.readFileSync(lockFile, "utf8")).toBe(expectedLock);
  });

  it("fails if no allowed version satisfies the constraints", async () => {
    const executor = createExecutor(`
Providers required by configuration:
.
├── provider[${nullAddr}] 3.2.2
└── module.m
    └── provider[registry.terraform.io/hashicorp/random]
`);
    const error = await runWithAllowlist(
      createInput(executor, true),
      allowlist,
    ).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(
      `no allowed version of ${nullAddr} satisfies the version constraints: 3.2.2 (the root module)`,
    );
    expect((error as Error).message).toContain(
      "no allowed version of registry.terraform.io/hashicorp/random satisfies the version constraints: any version (module.m); no version is allowed",
    );
    expect(fs.existsSync(lockFile)).toBe(false);
    expect(executor.exec).not.toHaveBeenCalled();
  });

  it("fails if providers can't be listed", async () => {
    const executor = createExecutor("", 1);
    await expect(
      runWithAllowlist(createInput(executor, true), allowlist),
    ).rejects.toThrow("failed to list required providers");
  });

  it("accepts a lock file with a subset of the allowed hashes outside pull requests", async () => {
    const subset = expectedLock.replace('    "zh:b",\n', "");
    fs.writeFileSync(lockFile, subset);
    const executor = createExecutor(providersOutput);
    await runWithAllowlist(createInput(executor, false), allowlist);
    expect(fs.readFileSync(lockFile, "utf8")).toBe(subset);
    expect(calls[2].args).toStrictEqual([
      "init",
      "-input=false",
      "-lockfile=readonly",
    ]);
    expect(commit.create).not.toHaveBeenCalled();
  });

  it("fails if the lock file has unknown hashes outside pull requests", async () => {
    fs.writeFileSync(lockFile, expectedLock.replace('"zh:b"', '"zh:x"'));
    const executor = createExecutor(providersOutput);
    await expect(
      runWithAllowlist(createInput(executor, false), allowlist),
    ).rejects.toThrow("which aren't in the provider allowlist lock file: zh:x");
    expect(executor.exec).not.toHaveBeenCalled();
    expect(commit.create).not.toHaveBeenCalled();
  });

  it("fails if the lock file doesn't exist outside pull requests", async () => {
    const executor = createExecutor(providersOutput);
    await expect(
      runWithAllowlist(createInput(executor, false), allowlist),
    ).rejects.toThrow(".terraform.lock.hcl doesn't exist");
  });

  it("reads registry.terraform.io addresses in the state as registry.opentofu.org with tofu", async () => {
    const tofuAddr = "registry.opentofu.org/hashicorp/null";
    const executor = createExecutor(`
Providers required by configuration:
.
└── provider[${tofuAddr}] 3.2.3

Providers required by state:

    provider[${nullAddr}]
`);
    await expect(
      runWithAllowlist(
        { ...createInput(executor, true), tfCommand: "tofu" },
        {
          ...allowlist,
          getLockFile: () =>
            Promise.resolve(lockFileContent.replace(nullAddr, tofuAddr)),
        },
      ),
    ).rejects.toThrow(".terraform.lock.hcl is updated");
    expect(fs.readFileSync(lockFile, "utf8")).toContain(
      `provider "${tofuAddr}"`,
    );
    expect(fs.readFileSync(lockFile, "utf8")).not.toContain(nullAddr);
  });

  describe("with Terraform which installs providers before initializing the backend (e.g. v1.15.6)", () => {
    const initJsonOutput = [
      JSON.stringify({
        "@message":
          "Initializing provider plugins found in the configuration...",
      }),
      JSON.stringify({
        "@message":
          'Finding matching versions for provider: hashicorp/null, version_constraint: ">= 3.0.0, 3.2.3"',
      }),
    ].join("\n");

    /** The content of .terraform.lock.hcl and plugin_path while each command runs */
    let states: { args: string[]; lock?: string; pluginPath: boolean }[];

    // `providers` fails until init succeeds without the empty plugin directory
    const createV115Executor = (
      providersOutputs: { exitCode: number; stdout: string }[],
      initJson = initJsonOutput,
    ) => ({
      exec: vi.fn((cmd: string, args: string[]) => {
        calls.push({ cmd, args });
        return Promise.resolve(0);
      }),
      getExecOutput: vi.fn((cmd: string, args: string[]) => {
        calls.push({ cmd, args });
        const pluginPath = path.join(workingDir, ".terraform", "plugin_path");
        states.push({
          args,
          lock: fs.existsSync(lockFile)
            ? fs.readFileSync(lockFile, "utf8")
            : undefined,
          pluginPath: fs.existsSync(pluginPath),
        });
        if (args[0] === "init") {
          if (args.some((a) => a.startsWith("-plugin-dir="))) {
            fs.mkdirSync(path.join(workingDir, ".terraform"), {
              recursive: true,
            });
            fs.writeFileSync(pluginPath, "[]");
          }
          return Promise.resolve({
            exitCode: 1,
            stdout: args.includes("-json") ? initJson : "",
            stderr: "",
          });
        }
        const out = providersOutputs.shift() ?? { exitCode: 1, stdout: "" };
        return Promise.resolve({ ...out, stderr: "" });
      }),
    });

    beforeEach(() => {
      states = [];
    });

    it("initializes the backend with the allowed providers and lists providers again", async () => {
      fs.writeFileSync(lockFile, expectedLock);
      const executor = createV115Executor([
        { exitCode: 1, stdout: "" },
        { exitCode: 0, stdout: providersOutput },
      ]);
      await runWithAllowlist(createInput(executor, false), allowlist);
      expect(states.map((s) => s.args)).toStrictEqual([
        ["init", "-input=false", expect.stringMatching(/^-plugin-dir=/)],
        ["providers"],
        [
          "init",
          "-input=false",
          "-json",
          expect.stringMatching(/^-plugin-dir=/),
        ],
        ["init", "-input=false", "-lockfile=readonly"],
        ["providers"],
      ]);
      // init installs only the allowed providers without the empty plugin directory
      expect(states[3]).toStrictEqual({
        args: ["init", "-input=false", "-lockfile=readonly"],
        lock: expectedLock,
        pluginPath: false,
      });
      // providers runs without the lock file
      expect(states[4].lock).toBeUndefined();
      // the original lock file is restored
      expect(fs.readFileSync(lockFile, "utf8")).toBe(expectedLock);
      expect(
        fs.existsSync(path.join(workingDir, ".terraform", "plugin_path")),
      ).toBe(false);
      expect(calls.at(-1)?.args).toStrictEqual([
        "init",
        "-input=false",
        "-lockfile=readonly",
      ]);
    });

    it("removes the temporary lock file if the lock file didn't exist", async () => {
      const executor = createV115Executor([
        { exitCode: 1, stdout: "" },
        { exitCode: 0, stdout: providersOutput },
      ]);
      await expect(
        runWithAllowlist(createInput(executor, true), allowlist),
      ).rejects.toThrow(".terraform.lock.hcl is updated");
      expect(states[3].lock).toBe(expectedLock);
      expect(states[4].lock).toBeUndefined();
      // the lock file is generated and committed by the pull request flow
      expect(fs.readFileSync(lockFile, "utf8")).toBe(expectedLock);
      expect(commit.create).toHaveBeenCalled();
    });

    it("fails before installing providers if the configuration requires a version which isn't allowed", async () => {
      const executor = createV115Executor(
        [{ exitCode: 1, stdout: "" }],
        JSON.stringify({
          "@message":
            'Finding matching versions for provider: hashicorp/null, version_constraint: "3.2.2"',
        }),
      );
      await expect(
        runWithAllowlist(createInput(executor, true), allowlist),
      ).rejects.toThrow(
        `no allowed version of ${nullAddr} satisfies the version constraints: 3.2.2 (the configuration)`,
      );
      expect(states.map((s) => s.args[2])).not.toContain("-lockfile=readonly");
      expect(fs.existsSync(lockFile)).toBe(false);
    });

    it("fails if providers can't be listed after initializing the backend", async () => {
      const executor = createV115Executor([
        { exitCode: 1, stdout: "" },
        { exitCode: 1, stdout: "" },
      ]);
      await expect(
        runWithAllowlist(createInput(executor, true), allowlist),
      ).rejects.toThrow("failed to list required providers");
      expect(fs.existsSync(lockFile)).toBe(false);
    });

    it("restores the existing lock file if it fails after the fallback", async () => {
      const existing = expectedLock.replace('"zh:b"', '"zh:x"');
      fs.writeFileSync(lockFile, existing);
      const executor = createV115Executor([
        { exitCode: 1, stdout: "" },
        { exitCode: 1, stdout: "" },
      ]);
      await expect(
        runWithAllowlist(createInput(executor, true), allowlist),
      ).rejects.toThrow("failed to list required providers");
      // the temporary lock file generated from the allowlist is used only by init
      expect(states[3].lock).toBe(expectedLock);
      expect(fs.readFileSync(lockFile, "utf8")).toBe(existing);
    });

    it("restores the existing lock file if the configuration requires a version which isn't allowed", async () => {
      fs.writeFileSync(lockFile, expectedLock);
      const executor = createV115Executor(
        [{ exitCode: 1, stdout: "" }],
        JSON.stringify({
          "@message":
            'Finding matching versions for provider: hashicorp/null, version_constraint: "3.2.2"',
        }),
      );
      await expect(
        runWithAllowlist(createInput(executor, true), allowlist),
      ).rejects.toThrow(`no allowed version of ${nullAddr}`);
      expect(fs.readFileSync(lockFile, "utf8")).toBe(expectedLock);
    });

    it("doesn't retry with tofu", async () => {
      const executor = createV115Executor([{ exitCode: 1, stdout: "" }]);
      await expect(
        runWithAllowlist(
          { ...createInput(executor, true), tfCommand: "tofu" },
          allowlist,
        ),
      ).rejects.toThrow("failed to list required providers");
      expect(states.map((s) => s.args[0])).toStrictEqual(["init", "providers"]);
    });
  });

  it("rejects terragrunt", async () => {
    const executor = createExecutor(providersOutput);
    await expect(
      runWithAllowlist(
        { ...createInput(executor, true), tfCommand: "terragrunt" },
        allowlist,
      ),
    ).rejects.toThrow("supports only terraform and tofu");
  });
});

describe("run with providerAllowlist", () => {
  it("doesn't run providers lock", async () => {
    fs.writeFileSync(lockFile, expectedLock);
    const executor = createExecutor(providersOutput);
    await run({
      ...createInput(executor, true),
      providerAllowlist: allowlist,
    });
    expect(calls.some((c) => c.args.includes("lock"))).toBe(false);
    expect(calls.at(-1)?.args).toStrictEqual(["providers"]);
  });

  it("is ignored for modules", async () => {
    const executor = createExecutor(providersOutput);
    await run({
      ...createInput(executor, false),
      isModule: true,
      providerAllowlist: allowlist,
    });
    expect(calls.map((c) => c.args)).toStrictEqual([
      ["init", "-input=false"],
      ["providers"],
    ]);
  });
});
