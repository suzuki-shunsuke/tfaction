import type { NewAppOctokit } from "../../lib/app_octokit";
import * as core from "@actions/core";
import * as fs from "fs";
import * as path from "path";

import * as aqua from "../../aqua";
import * as git from "../../lib/git";
import * as commit from "../../commit";
import { parseLockConflicts, removeProviders } from "./lock";
import { runWithAllowlist, type ProviderAllowlistInput } from "./allowlist";

// Check if this is a pull request event
export const isPullRequestEvent = (eventName: string): boolean => {
  return eventName === "pull_request" || eventName.startsWith("pull_request_");
};

/**
 * Removes the providers whose locked versions don't satisfy the version constraints
 * from the lock file, based on the output of a failed init.
 * It changes the lock file only if all of those providers are found in it.
 * Returns the removed providers.
 */
const removeConflictingProviders = (
  lockFile: string,
  initOutput: string,
): string[] => {
  const providers = parseLockConflicts(initOutput);
  if (providers.length === 0 || !fs.existsSync(lockFile)) {
    return [];
  }
  const { content, removed } = removeProviders(
    fs.readFileSync(lockFile, "utf8"),
    providers,
  );
  if (removed.length !== providers.length) {
    return [];
  }
  fs.writeFileSync(lockFile, content);
  return removed;
};

export type RunInput = {
  isPullRequest: boolean;
  isModule?: boolean;
  /** absolute path to the working directory */
  workingDir: string;
  tfCommand: string;
  providersLockOpts: string;
  githubToken: string;
  workspace: string;
  gitRootDir: string;
  terragruntRunAvailable: boolean;
  executor: aqua.Executor;
  serverRepository: string;
  newAppOctokit: NewAppOctokit;
  secrets?: Record<string, string>;
  /** Set if provider_allowlist is enabled. Ignored for modules */
  providerAllowlist?: ProviderAllowlistInput;
};

export const run = async (input: RunInput): Promise<void> => {
  if (input.providerAllowlist && !input.isModule) {
    await runWithAllowlist(input, input.providerAllowlist);
  } else if (!input.isPullRequest) {
    // Non-PR: just run init with comment posting on failure
    await input.executor.exec(input.tfCommand, ["init", "-input=false"], {
      cwd: input.workingDir,
      secretEnvs: input.secrets,
      comment: {
        token: input.githubToken,
      },
    });
  } else {
    // PR: init with lock file handling
    /** absolute path to the lock file */
    const lockFile = path.join(input.workingDir, ".terraform.lock.hcl");
    const existedBefore = fs.existsSync(lockFile);
    // For modules, save the original content to restore later
    const contentBefore =
      input.isModule && existedBefore
        ? fs.readFileSync(lockFile, "utf8")
        : undefined;

    // terraform init.
    // If it fails, retry it once without -upgrade.
    // If the failure is because the locked versions of some providers don't satisfy
    // the version constraints (e.g. Renovate updated the constraints),
    // remove only those providers from the lock file before retrying,
    // so that only they are updated and the other providers keep their locked versions and hashes.
    // We don't use -upgrade because it updates all providers and
    // hides a checksum mismatch, which may be a sign of a tampered provider package.
    // Keep the chunks as Buffers and decode them at once,
    // so that a multibyte character split across chunks isn't broken.
    const initOutputChunks: Buffer[] = [];
    const appendOutput = (data: Buffer) => {
      initOutputChunks.push(data);
    };
    const initResult = await input.executor.exec(
      input.tfCommand,
      ["init", "-input=false"],
      {
        cwd: input.workingDir,
        ignoreReturnCode: true,
        secretEnvs: input.secrets,
        group: `${input.tfCommand} init`,
        listeners: {
          stdout: appendOutput,
          stderr: appendOutput,
        },
      },
    );
    if (initResult !== 0) {
      const removed = removeConflictingProviders(
        lockFile,
        Buffer.concat(initOutputChunks).toString(),
      );
      if (removed.length > 0) {
        core.info(
          `Removed providers from .terraform.lock.hcl because their locked versions don't satisfy the version constraints: ${removed.join(", ")}`,
        );
      }
      await input.executor.exec(input.tfCommand, ["init", "-input=false"], {
        cwd: input.workingDir,
        secretEnvs: input.secrets,
        // Terragrunt doesn't copy the lock file into its cache directory when
        // only the lock file has changed, so the stale lock file in the cache would be used.
        // Make Terragrunt clear the cache directory and copy the files again.
        env:
          removed.length > 0 && input.tfCommand === "terragrunt"
            ? input.terragruntRunAvailable
              ? { TG_SOURCE_UPDATE: "true" }
              : { TERRAGRUNT_SOURCE_UPDATE: "true" }
            : undefined,
        group:
          removed.length > 0
            ? `${input.tfCommand} init (after removing locked providers that conflict with constraints)`
            : `${input.tfCommand} init (retry)`,
        comment: {
          token: input.githubToken,
        },
      });
    }

    if (input.isModule) {
      // Module: restore/delete lock file, skip providers lock
      if (!existedBefore) {
        // Lock file didn't exist before init - delete if created
        if (fs.existsSync(lockFile)) {
          fs.unlinkSync(lockFile);
        }
      } else if (contentBefore !== undefined) {
        // Lock file existed before - revert if modified
        const currentContent = fs.readFileSync(lockFile, "utf8");
        if (currentContent !== contentBefore) {
          fs.writeFileSync(lockFile, contentBefore);
        }
      }
    } else {
      // Non-module: providers lock + commit if changed
      const lockArgs = input.providersLockOpts
        .split(/\s+/)
        .filter((s) => s.length > 0);
      await input.executor.exec(
        input.tfCommand,
        (input.terragruntRunAvailable ? ["run", "--"] : []).concat(
          ["providers", "lock"],
          lockArgs,
        ),
        {
          cwd: input.workingDir,
          group: input.terragruntRunAvailable
            ? `${input.tfCommand} run -- providers lock`
            : `${input.tfCommand} providers lock`,
          comment: {
            token: input.githubToken,
          },
        },
      );

      // Check if lock file changed
      if (
        !existedBefore ||
        (await git.hasFileChanged(".terraform.lock.hcl", input.workingDir))
      ) {
        // Commit the change
        const lockFileFromGitRootDir = path.relative(
          input.gitRootDir,
          lockFile,
        );
        await commit.create({
          commitMessage: "chore: update .terraform.lock.hcl",
          githubToken: input.githubToken,
          rootDir: input.gitRootDir,
          files: new Set([lockFileFromGitRootDir]),
          serverRepository: input.serverRepository,
          newAppOctokit: input.newAppOctokit,
        });
        throw new Error(".terraform.lock.hcl is updated");
      }
    }
  }

  if (
    input.providerAllowlist &&
    !input.isModule &&
    input.tfCommand === "terragrunt"
  ) {
    // Don't let Terragrunt run init without -lockfile=readonly.
    await input.executor.exec(
      input.tfCommand,
      ["run", "--no-auto-init", "--", "providers"],
      {
        cwd: input.workingDir,
        group: `${input.tfCommand} run --no-auto-init -- providers`,
      },
    );
    return;
  }
  await input.executor.exec(
    input.tfCommand,
    input.terragruntRunAvailable ? ["run", "--", "providers"] : ["providers"],
    {
      cwd: input.workingDir,
      group: input.terragruntRunAvailable
        ? `${input.tfCommand} run -- providers`
        : `${input.tfCommand} providers`,
    },
  );
};
