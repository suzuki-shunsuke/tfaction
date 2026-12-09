import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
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
const timeAddr = "registry.terraform.io/hashicorp/time";

let gitRootDir: string;
let locked: { provider: string; version: string; platforms: string[] }[];

/**
 * A mock of `terraform -chdir=<dir> providers lock -platform=...`.
 * It writes a lock file whose hashes are made from the provider, version, and platforms.
 */
const createExecutor = (failOn?: string) => ({
  exec: vi.fn(),
  getExecOutput: vi.fn(
    (_cmd: string, args: string[], options: { cwd: string }) => {
      expect(options.cwd).toBe(gitRootDir);
      const dir = args[0].replace(/^-chdir=/, "");
      const main = fs.readFileSync(path.join(dir, "main.tf"), "utf8");
      const provider = /source\s+= "([^"]+)"/.exec(main)?.[1] ?? "";
      const version = /version = "([^"]+)"/.exec(main)?.[1] ?? "";
      const platforms = args
        .filter((a) => a.startsWith("-platform="))
        .map((a) => a.replace("-platform=", ""));
      locked.push({ provider, version, platforms });
      if (failOn === `${provider} ${version}`) {
        return Promise.resolve({
          exitCode: 1,
          stdout: "",
          stderr: `provider ${provider} ${version} is not available for darwin_arm64`,
        });
      }
      const hashes = [
        ...platforms.map((p) => `h1:${version}-${p}`),
        `zh:${version}`,
      ];
      fs.writeFileSync(
        path.join(dir, ".terraform.lock.hcl"),
        `provider "${provider}" {
  version     = "${version}"
  constraints = "${version}"
  hashes = [
${hashes.map((h) => `    "${h}",`).join("\n")}
  ]
}
`,
      );
      return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
    },
  ),
});

const createInput = (
  executor: ReturnType<typeof createExecutor>,
  isPullRequest = true,
): RunInput => ({
  isPullRequest,
  gitRootDir,
  versionsFile: "tf-provider-allowlist.yaml",
  lockFile: "tf-provider-allowlist-lock.yaml",
  tfCommand: "terraform",
  executor: executor as unknown as aqua.Executor,
  githubToken: "token",
  serverRepository: "server",
  newAppOctokit: () => ({}) as never,
});

const writeVersions = (content: string) =>
  fs.writeFileSync(
    path.join(gitRootDir, "tf-provider-allowlist.yaml"),
    content,
  );
const lockPath = () => path.join(gitRootDir, "tf-provider-allowlist-lock.yaml");

const versions = `platforms:
  - linux_amd64
  - darwin_arm64
providers:
  - provider: ${nullAddr}
    versions:
      - "3.2.3"
  - provider: ${timeAddr}
    versions:
      - "0.12.1"
`;

const expectedLock = `# This file is generated. Don't edit it.
platforms:
  - "darwin_arm64"
  - "linux_amd64"
providers:
  - provider: "${nullAddr}"
    versions:
      - version: "3.2.3"
        hashes:
          - "h1:3.2.3-darwin_arm64"
          - "h1:3.2.3-linux_amd64"
          - "zh:3.2.3"
  - provider: "${timeAddr}"
    versions:
      - version: "0.12.1"
        hashes:
          - "h1:0.12.1-darwin_arm64"
          - "h1:0.12.1-linux_amd64"
          - "zh:0.12.1"
`;

beforeEach(() => {
  vi.clearAllMocks();
  gitRootDir = fs.mkdtempSync(path.join(os.tmpdir(), "tfaction-test-"));
  locked = [];
});

afterEach(() => {
  fs.rmSync(gitRootDir, { recursive: true, force: true });
});

describe("run", () => {
  it("creates the lock file and commits it", async () => {
    writeVersions(versions);
    await expect(run(createInput(createExecutor()))).rejects.toThrow(
      "tf-provider-allowlist-lock.yaml is updated",
    );
    expect(fs.readFileSync(lockPath(), "utf8")).toBe(expectedLock);
    expect(locked).toStrictEqual([
      {
        provider: nullAddr,
        version: "3.2.3",
        platforms: ["linux_amd64", "darwin_arm64"],
      },
      {
        provider: timeAddr,
        version: "0.12.1",
        platforms: ["linux_amd64", "darwin_arm64"],
      },
    ]);
    expect(commit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        commitMessage: "chore: update tf-provider-allowlist-lock.yaml",
        files: new Set(["tf-provider-allowlist-lock.yaml"]),
        serverRepository: "server",
      }),
    );
  });

  it("does nothing if the lock file is up to date", async () => {
    writeVersions(versions);
    fs.writeFileSync(lockPath(), expectedLock);
    await run(createInput(createExecutor()));
    expect(locked).toStrictEqual([]);
    expect(commit.create).not.toHaveBeenCalled();
  });

  it("gets only the hashes of new versions and removes versions which aren't allowed anymore", async () => {
    // existing hashes are kept as they are, even if they differ from the registry
    fs.writeFileSync(
      lockPath(),
      expectedLock.replace('"zh:3.2.3"', '"zh:kept"'),
    );
    writeVersions(
      versions
        .replace('"3.2.3"', '"3.2.3"\n      - "3.2.4"')
        .replace(
          `  - provider: ${timeAddr}\n    versions:\n      - "0.12.1"\n`,
          "",
        ),
    );
    await expect(run(createInput(createExecutor()))).rejects.toThrow(
      "is updated",
    );
    expect(locked.map((l) => l.version)).toStrictEqual(["3.2.4"]);
    const content = fs.readFileSync(lockPath(), "utf8");
    expect(content).toContain('"zh:kept"');
    expect(content).toContain('version: "3.2.4"');
    expect(content).not.toContain(timeAddr);
  });

  it("gets the hashes of all versions again if the platforms are changed", async () => {
    fs.writeFileSync(lockPath(), expectedLock);
    writeVersions(versions.replace("  - darwin_arm64\n", ""));
    await expect(run(createInput(createExecutor()))).rejects.toThrow(
      "is updated",
    );
    expect(locked.map((l) => l.version)).toStrictEqual(["3.2.3", "0.12.1"]);
    expect(fs.readFileSync(lockPath(), "utf8")).not.toContain("darwin_arm64");
  });

  it("fails without committing if a version isn't available for a platform", async () => {
    writeVersions(versions);
    const error = await run(
      createInput(createExecutor(`${timeAddr} 0.12.1`)),
    ).catch((e: Error) => e);
    expect((error as Error).message).toContain(
      `failed to get the hashes of ${timeAddr} 0.12.1 for the platforms linux_amd64, darwin_arm64`,
    );
    expect((error as Error).message).toContain(
      "is not available for darwin_arm64",
    );
    expect(fs.existsSync(lockPath())).toBe(false);
    expect(commit.create).not.toHaveBeenCalled();
  });

  it("fails if the versions file is invalid", async () => {
    writeVersions(versions.replace("registry.terraform.io/", ""));
    await expect(run(createInput(createExecutor()))).rejects.toThrow(
      "tf-provider-allowlist.yaml is invalid",
    );
  });

  it("supports only pull requests", async () => {
    writeVersions(versions);
    await expect(run(createInput(createExecutor(), false))).rejects.toThrow(
      "supports only pull_request events",
    );
  });

  it("rejects terragrunt", async () => {
    writeVersions(versions);
    await expect(
      run({ ...createInput(createExecutor()), tfCommand: "terragrunt" }),
    ).rejects.toThrow("must be terraform or tofu");
  });
});
