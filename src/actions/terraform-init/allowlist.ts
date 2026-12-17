import * as core from "@actions/core";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import * as commit from "../../commit";
import * as git from "../../lib/git";
import * as tfpal from "../../lib/tfpal";
import type { RunInput } from "./run";

/** The failure of tfpal, passed to ProviderAllowlistInput.postFailureComment */
export type Failure = {
  /** The arguments of tfpal without the path to the lock YAML, e.g. "lock --check" */
  command: string;
  exitCode: number;
  /** The errors of tfpal. Empty if tfpal didn't output errors in JSON */
  errors: string[];
  /** The name of the central provider allowlist lock file */
  lockFileName: string;
  /** The error message of terraform-init */
  message: string;
};

export type ProviderAllowlistInput = {
  /** Gets the content of the central provider allowlist lock file */
  getLockFile: () => Promise<string>;
  /** The name of the central provider allowlist lock file, used in messages */
  lockFileName: string;
  /**
   * Posts a comment about the failure of tfpal to the pull request.
   * The failure of posting the comment is only logged, so that it doesn't hide the failure of tfpal.
   */
  postFailureComment?: (failure: Failure) => Promise<void>;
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

/** Disables the Provider Cache Server of Terragrunt. The old name is for Terragrunt older than v0.73.0 */
const disableProviderCache = {
  TG_PROVIDER_CACHE: "false",
  TERRAGRUNT_PROVIDER_CACHE: "false",
};

/** The lock file without providers */
export const headerOnlyLockFile = `# This file is maintained automatically by "terraform init".
# Manual edits may be lost in future updates.
`;

/**
 * Runs fn with a lock file without providers if the lock file doesn't exist.
 * Without it, Terragrunt uses .terraform.lock.hcl of the module given by terraform { source },
 * which tfpal doesn't check.
 * With it, init -lockfile=readonly fails if any provider is required.
 */
const withHeaderOnlyLockFile = async <T>(
  lockFile: string,
  fn: () => Promise<T>,
): Promise<T> => {
  // lstat so that a symbolic link, even a broken one, isn't replaced or written through.
  if (fs.lstatSync(lockFile, { throwIfNoEntry: false })) {
    return await fn();
  }
  fs.writeFileSync(lockFile, headerOnlyLockFile);
  try {
    return await fn();
  } finally {
    fs.rmSync(lockFile, { force: true });
  }
};

/**
 * terraform-init for a root module or a module where provider_allowlist is enabled.
 * tfpal generates .terraform.lock.hcl only from the central provider allowlist lock file in pull requests,
 * and checks the existing .terraform.lock.hcl outside pull requests.
 * For a module, .terraform.lock.hcl is committed only if it's tracked by git,
 * and an untracked one is generated outside pull requests too.
 * The generated lock file is left in the working directory, so that the following steps use it.
 * Then init runs with -lockfile=readonly.
 */
export const runWithAllowlist = async (
  input: RunInput,
  allowlist: ProviderAllowlistInput,
): Promise<void> => {
  if (
    input.tfCommand !== "terraform" &&
    input.tfCommand !== "tofu" &&
    input.tfCommand !== "terragrunt"
  ) {
    throw new Error(
      `provider_allowlist supports only terraform, tofu, and terragrunt, but terraform_command is ${input.tfCommand}`,
    );
  }
  // tfpal runs terraform or tofu through `terragrunt run`, which requires Terragrunt v0.73.0 or later.
  const terragrunt = input.tfCommand === "terragrunt";
  const content = await allowlist.getLockFile();

  // For a module, commit .terraform.lock.hcl only if it's tracked by git,
  // because whether to commit .terraform.lock.hcl of modules depends on users.
  // An untracked lock file, e.g. one created by a previous run in the same job, is treated as not existing.
  const lockTracked = input.isModule
    ? await git.isFileTracked(".terraform.lock.hcl", input.workingDir)
    : true;
  // Outside pull requests, check the existing lock file without changing it.
  // A module without a tracked lock file has no lock file to check, so create it without committing it.
  const check = !input.isPullRequest && lockTracked;
  const commitOnUpdate = input.isPullRequest && lockTracked;
  const args = check
    ? ["lock", "--check"]
    : ["lock", "--terraform-command", input.tfCommand];
  const result = await withLockFile(content, (file) =>
    tfpal.exec(input.executor, [...args, file], {
      cwd: input.workingDir,
      secretEnvs: input.secrets,
      group: `tfpal ${args.join(" ")}`,
    }),
  );

  const lockFile = path.join(input.workingDir, ".terraform.lock.hcl");
  const updated = result.exitCode === tfpal.exitCodeUpdated;
  if (updated && commitOnUpdate) {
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
  if (updated && !check) {
    core.info(
      ".terraform.lock.hcl of the module is updated from the provider allowlist lock file, but it isn't committed because it isn't tracked by git or the event isn't a pull request",
    );
  } else if (result.exitCode !== 0) {
    // Don't run init: .terraform.lock.hcl may contain versions or hashes which aren't allowed
    const message = `provider_allowlist (${allowlist.lockFileName}): ${tfpal.formatErrors(result)}`;
    if (allowlist.postFailureComment) {
      try {
        await allowlist.postFailureComment({
          command: args.join(" "),
          exitCode: result.exitCode,
          errors: tfpal.listErrors(result),
          lockFileName: allowlist.lockFileName,
          message,
        });
      } catch (error) {
        core.warning(
          `Failed to post a comment about the failure of tfpal: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    throw new Error(message);
  }
  core.info(
    `.terraform.lock.hcl satisfies provider_allowlist (${allowlist.lockFileName})`,
  );

  const initArgs = ["init", "-input=false", "-lockfile=readonly"];
  const init = () =>
    input.executor.exec(
      input.tfCommand,
      terragrunt ? ["run", "--", ...initArgs] : initArgs,
      {
        cwd: input.workingDir,
        secretEnvs: input.secrets,
        // Terragrunt older than v1.1.1 ignores -lockfile=readonly with the Provider Cache Server,
        // and adds the providers which aren't in .terraform.lock.hcl to it.
        env: terragrunt ? disableProviderCache : undefined,
        group: terragrunt
          ? `${input.tfCommand} run -- init -lockfile=readonly`
          : `${input.tfCommand} init -lockfile=readonly`,
        comment: {
          token: input.githubToken,
        },
      },
    );
  // tfpal lock creates the lock file for a module unless no provider is required,
  // so a lock file without providers isn't needed for modules.
  if (terragrunt && !input.isModule) {
    await withHeaderOnlyLockFile(lockFile, init);
  } else {
    await init();
  }
};
