import * as core from "@actions/core";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import * as commit from "../../commit";
import * as tfpal from "../../lib/tfpal";
import type { RunInput } from "./run";

export type ProviderAllowlistInput = {
  /** Gets the content of the central provider allowlist lock file */
  getLockFile: () => Promise<string>;
  /** The name of the central provider allowlist lock file, used in messages */
  lockFileName: string;
};

/** Writes the central provider allowlist lock file to a temporary directory and calls fn with its path */
const withLockFile = async <T>(
  content: string,
  fn: (file: string) => Promise<T>,
): Promise<T> => {
  const dir = fs.mkdtempSync(
    path.join(process.env.RUNNER_TEMP || os.tmpdir(), "tfaction-tfpal-"),
  );
  try {
    const file = path.join(dir, "tf-provider-allowlist-lock.yaml");
    fs.writeFileSync(file, content);
    return await fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

/**
 * terraform-init for a root module where provider_allowlist is enabled.
 * tfpal generates .terraform.lock.hcl only from the central provider allowlist lock file in pull requests,
 * and checks the existing .terraform.lock.hcl outside pull requests.
 * Then init runs with -lockfile=readonly.
 */
export const runWithAllowlist = async (
  input: RunInput,
  allowlist: ProviderAllowlistInput,
): Promise<void> => {
  if (input.tfCommand !== "terraform" && input.tfCommand !== "tofu") {
    throw new Error(
      `provider_allowlist supports only terraform and tofu, but terraform_command is ${input.tfCommand}`,
    );
  }
  const content = await allowlist.getLockFile();

  const args = input.isPullRequest
    ? ["lock", "--terraform-command", input.tfCommand]
    : ["lock", "--check"];
  const result = await withLockFile(content, (file) =>
    tfpal.exec(input.executor, [...args, file], {
      cwd: input.workingDir,
      secretEnvs: input.secrets,
      group: `tfpal ${args.join(" ")}`,
    }),
  );

  if (result.exitCode === tfpal.exitCodeUpdated && input.isPullRequest) {
    const lockFile = path.join(input.workingDir, ".terraform.lock.hcl");
    await commit.create({
      commitMessage: "chore: update .terraform.lock.hcl",
      githubToken: input.githubToken,
      rootDir: input.gitRootDir,
      files: new Set([path.relative(input.gitRootDir, lockFile)]),
      serverRepository: input.serverRepository,
      newAppOctokit: input.newAppOctokit,
    });
    throw new Error(
      ".terraform.lock.hcl is updated from the provider allowlist lock file",
    );
  }
  if (result.exitCode !== 0) {
    // Don't run init: .terraform.lock.hcl may contain versions or hashes which aren't allowed
    throw new Error(
      `provider_allowlist (${allowlist.lockFileName}): ${tfpal.formatErrors(result)}`,
    );
  }
  core.info(
    `.terraform.lock.hcl satisfies provider_allowlist (${allowlist.lockFileName})`,
  );

  await input.executor.exec(
    input.tfCommand,
    ["init", "-input=false", "-lockfile=readonly"],
    {
      cwd: input.workingDir,
      secretEnvs: input.secrets,
      group: `${input.tfCommand} init -lockfile=readonly`,
      comment: {
        token: input.githubToken,
      },
    },
  );
};
