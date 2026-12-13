import * as exec from "@actions/exec";
import * as github from "@actions/github";

import * as aqua from "../../aqua";
import * as input from "../../lib/input";
import { isPullRequestEvent } from "../terraform-init/run";
import { run } from "./run";

export const main = async () => {
  const githubToken = input.getRequiredGitHubToken();
  // This action doesn't read tfaction-root.yaml,
  // so that it can run in a repository which doesn't use tfaction.
  const gitRootDir = (
    await exec.getExecOutput("git", ["rev-parse", "--show-toplevel"], {
      silent: true,
    })
  ).stdout.trim();
  const executor = await aqua.NewExecutor({
    githubToken,
    cwd: gitRootDir,
  });
  await run({
    isPullRequest: isPullRequestEvent(github.context.eventName),
    gitRootDir,
    versionsFile: input.providerAllowlistFile,
    lockFile: input.providerAllowlistLockFile,
    tfCommand: input.providerAllowlistTerraformCommand,
    executor,
    githubToken,
    serverRepository: input.csmActionsServerRepository,
    newAppOctokit: input.newAppOctokit,
  });
};
