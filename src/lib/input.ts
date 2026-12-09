// input.ts responsibility: Read GitHub Actions inputs
// - Centralizes input retrieval side effects
// - Prevents typos in input names by avoiding direct core.getInput calls elsewhere
// - input.ts MUST NOT depend on other internal modules

import * as core from "@actions/core";
import { DEFAULT_CONDITION } from "./comment";

// Common inputs used across multiple actions
export const githubToken = core.getInput("github_token");
export const githubTokenForGitHubProvider = core.getInput(
  "github_token_for_github_provider",
);

// Helper functions to get inputs with required option
export const getRequiredGitHubToken = (): string => {
  return core.getInput("github_token", { required: true });
};

export { newAppOctokit } from "./app_octokit";
export type { NewAppOctokit } from "./app_octokit";

// all actions
export const action = core.getInput("action");

// setup, terraform-init, plan, apply
export const secrets = core.getInput("secrets");

// terraform-init, plan, apply
export const awsSecrets = core.getInput("aws_secrets");

// terraform-init
export const githubTokenForProviderAllowlist = core.getInput(
  "github_token_for_provider_allowlist",
);

// generate-provider-lock
export const providerAllowlistFile =
  core.getInput("provider_allowlist_file") || "tf-provider-allowlist.yaml";
export const providerAllowlistLockFile =
  core.getInput("provider_allowlist_lock_file") ||
  "tf-provider-allowlist-lock.yaml";
export const providerAllowlistTerraformCommand =
  core.getInput("provider_allowlist_terraform_command") || "terraform";
export const csmActionsServerRepository = core.getInput(
  "csm_actions_server_repository",
);

// generate-config-out
export const branch = core.getInput("branch");
export const file = core.getInput("file");

// release-module
export const getRequiredModulePath = (): string => {
  return core.getInput("module_path", { required: true });
};

export const getRequiredVersion = (): string => {
  return core.getInput("version", { required: true });
};

// scaffold-tfmigrate
export const migrationName = core.getInput("migration_name") || "main";
export const prNumber = core.getInput("pr_number");

// output-github-secrets
export const githubSecrets = core.getInput("github_secrets");

// hide-comment / delete-comment
export const getIf = (): string => core.getInput("if") || DEFAULT_CONDITION;

// update-drift-issue
// apply-label
export const result = core.getInput("result");

export const getRequiredIssue = (): string => {
  return core.getInput("issue", { required: true });
};

export const getRequiredStatus = (): string => {
  return core.getInput("status", { required: true });
};
