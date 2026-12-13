import * as core from "@actions/core";
import * as path from "path";

import type * as aqua from "../../aqua";
import type { NewAppOctokit } from "../../lib/app_octokit";
import * as commit from "../../commit";
import * as tfpal from "../../lib/tfpal";

export type RunInput = {
  isPullRequest: boolean;
  /** absolute path to the git root directory */
  gitRootDir: string;
  /** relative path from the git root directory */
  versionsFile: string;
  /** relative path from the git root directory */
  lockFile: string;
  tfCommand: string;
  executor: aqua.Executor;
  githubToken: string;
  serverRepository: string;
  newAppOctokit: NewAppOctokit;
};

/**
 * Generates the central provider allowlist lock file by `tfpal generate`,
 * and commits it if it is updated.
 * tfpal runs in the git root directory so that the version of terraform or tofu
 * is resolved there (e.g. by aqua).
 */
export const run = async (input: RunInput): Promise<void> => {
  if (!input.isPullRequest) {
    throw new Error("generate-provider-lock supports only pull_request events");
  }
  const args = [
    "generate",
    "--allowlist-file",
    input.versionsFile,
    "--lock-file",
    input.lockFile,
    "--terraform-command",
    input.tfCommand,
  ];
  const result = await tfpal.exec(input.executor, args, {
    cwd: input.gitRootDir,
    group: `tfpal ${args.join(" ")}`,
  });
  if (result.exitCode === 0) {
    core.info(`${input.lockFile} is up to date`);
    return;
  }
  if (result.exitCode !== tfpal.exitCodeUpdated) {
    throw new Error(
      `failed to generate ${input.lockFile}. ${tfpal.formatErrors(result)}`,
    );
  }
  await commit.create({
    commitMessage: `chore: update ${path.basename(input.lockFile)}`,
    githubToken: input.githubToken,
    rootDir: input.gitRootDir,
    files: new Set([path.normalize(input.lockFile)]),
    serverRepository: input.serverRepository,
    newAppOctokit: input.newAppOctokit,
  });
  throw new Error(`${input.lockFile} is updated`);
};
