import * as github from "@actions/github";
import * as path from "path";

import { getTargetConfig } from "../get-target-config";
import * as lib from "../../lib";
import type * as types from "../../lib/types";
import * as env from "../../lib/env";
import * as input from "../../lib/input";
import * as aqua from "../../aqua";
import { isPullRequestEvent, run } from "./run";
import { mergeSecrets } from "../../lib/secret";
import { fetchLockFile } from "../../lib/provider-allowlist/fetch";
import type { ProviderAllowlistInput } from "./allowlist";

export const main = async () => {
  const githubToken = input.getRequiredGitHubToken();
  const config = await lib.getConfig();

  const targetConfig = await getTargetConfig(
    {
      target: env.all.TFACTION_TARGET,
      workingDir: env.all.TFACTION_WORKING_DIR,
      isApply: env.isApply,
      jobType: lib.getJobType(),
    },
    config,
  );

  const workingDir = path.join(
    config.git_root_dir,
    targetConfig.working_directory,
  );
  const tfCommand = targetConfig.terraform_command;

  const executor = await aqua.NewExecutor({
    githubToken,
    cwd: workingDir,
  });

  const terragruntRunAvailable =
    tfCommand === "terragrunt" &&
    (await aqua.checkTerrgruntRun(executor, workingDir));

  const providerAllowlist = targetConfig.provider_allowlist_enabled
    ? newProviderAllowlistInput(
        config.provider_allowlist?.lock_file,
        input.githubTokenForProviderAllowlist || githubToken,
      )
    : undefined;

  await run({
    isPullRequest: isPullRequestEvent(github.context.eventName),
    isModule: targetConfig.type === "module",
    workingDir,
    tfCommand,
    providersLockOpts: targetConfig.providers_lock_opts,
    githubToken,
    workspace: config.workspace,
    gitRootDir: config.git_root_dir,
    terragruntRunAvailable,
    executor,
    serverRepository: config.csm_actions?.server_repository ?? "",
    newAppOctokit: input.newAppOctokit,
    secrets: mergeSecrets(input.secrets, input.awsSecrets),
    providerAllowlist,
  });
};

const newProviderAllowlistInput = (
  lockFile: types.ProviderAllowlist["lock_file"],
  token: string,
): ProviderAllowlistInput => {
  const repoOwner = lockFile?.repo_owner ?? "";
  const repoName = lockFile?.repo_name ?? "";
  if ((repoOwner === "") !== (repoName === "")) {
    throw new Error(
      "provider_allowlist.lock_file.repo_owner and repo_name must be set together",
    );
  }
  const location = {
    repoOwner: repoOwner || github.context.repo.owner,
    repoName: repoName || github.context.repo.repo,
    ref: lockFile?.ref ?? "",
    path: lockFile?.path || "tf-provider-allowlist-lock.yaml",
  };
  return {
    lockFileName: `${location.repoOwner}/${location.repoName}/${location.path}${location.ref ? `@${location.ref}` : ""}`,
    getLockFile: () => fetchLockFile(github.getOctokit(token), location),
  };
};
