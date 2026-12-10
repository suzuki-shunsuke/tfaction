import * as core from "@actions/core";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import * as commit from "../../commit";
import {
  checkExistingLock,
  checkRequirements,
} from "../../lib/provider-allowlist/check";
import {
  parseLockFile,
  type LockFile,
} from "../../lib/provider-allowlist/files";
import {
  parseLockHcl,
  renderLockHcl,
} from "../../lib/provider-allowlist/lock-hcl";
import {
  normalizeForOpenTofu,
  parseInitJson,
  parseProviders,
  type ProviderRequirement,
} from "../../lib/provider-allowlist/providers";
import type { RunInput } from "./run";

export type ProviderAllowlistInput = {
  /** Gets the content of the central provider allowlist lock file */
  getLockFile: () => Promise<string>;
  /** The name of the central provider allowlist lock file, used in messages */
  lockFileName: string;
};

const formatErrors = (title: string, errors: string[]): string =>
  `${title}:\n${errors.map((e) => `- ${e}`).join("\n")}`;

type ListInput = {
  input: RunInput;
  /** absolute path to .terraform.lock.hcl */
  lockFile: string;
  /** The content of the existing .terraform.lock.hcl */
  original: string | undefined;
  lock: LockFile;
  lockFileName: string;
  pluginDir: string;
};

/** Removes plugin_path so that the following init doesn't use the empty plugin directory. */
const removePluginPath = (workingDir: string): void => {
  fs.rmSync(path.join(workingDir, ".terraform", "plugin_path"), {
    force: true,
  });
};

/**
 * Initializes the backend for `terraform providers` with some versions of Terraform.
 * Some versions of Terraform, such as v1.15.6, install the providers required by the configuration before initializing the backend,
 * so init with the empty plugin directory doesn't initialize the backend.
 * This gets the providers required by the configuration from the output of `init -json`,
 * generates .terraform.lock.hcl from the provider allowlist lock file,
 * and runs `init -lockfile=readonly` to install them and initialize the backend.
 * Providers only in the state are downloaded by this init because they aren't in the lock file,
 * but they aren't run. The init fails then, which is expected.
 * @returns the output of the init commands
 */
const initBackendWithAllowedProviders = async (
  li: ListInput,
): Promise<string> => {
  const { input, lockFile } = li;
  const jsonResult = await input.executor.getExecOutput(
    input.tfCommand,
    ["init", "-input=false", "-json", `-plugin-dir=${li.pluginDir}`],
    {
      cwd: input.workingDir,
      ignoreReturnCode: true,
      silent: true,
      secretEnvs: input.secrets,
      group: `${input.tfCommand} init -json (list providers required by the configuration)`,
    },
  );
  removePluginPath(input.workingDir);
  const { providers, errors } = checkRequirements(
    parseInitJson(jsonResult.stdout),
    li.lock,
    li.original === undefined ? [] : parseLockHcl(li.original),
  );
  if (errors.length > 0) {
    throw new Error(
      formatErrors(
        `The providers don't satisfy provider_allowlist (${li.lockFileName})`,
        errors,
      ),
    );
  }
  fs.writeFileSync(lockFile, renderLockHcl(input.tfCommand, providers));
  try {
    const result = await input.executor.getExecOutput(
      input.tfCommand,
      ["init", "-input=false", "-lockfile=readonly"],
      {
        cwd: input.workingDir,
        ignoreReturnCode: true,
        secretEnvs: input.secrets,
        group: `${input.tfCommand} init -lockfile=readonly (install the allowed providers and initialize the backend)`,
      },
    );
    return `${jsonResult.stdout}${jsonResult.stderr}${result.stdout}${result.stderr}`;
  } finally {
    // `providers` fails if the locked providers aren't installed.
    fs.unlinkSync(lockFile);
  }
};

/**
 * Lists the providers required by the configuration (including child modules and test files)
 * and the state without installing any provider.
 * It initializes modules and the backend with an empty plugin directory,
 * so init fails to install providers, which is expected.
 * The lock file is moved aside during this because `providers` fails if the locked providers aren't installed.
 * If `providers` fails with Terraform, which happens with some versions of Terraform such as v1.15.6,
 * it initializes the backend with the allowed providers and runs `providers` again.
 */
const listRequirements = async (
  input: RunInput,
  lockFile: string,
  lock: LockFile,
  lockFileName: string,
): Promise<ProviderRequirement[]> => {
  const original = fs.existsSync(lockFile)
    ? fs.readFileSync(lockFile, "utf8")
    : undefined;
  const pluginDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "tfaction-empty-plugin-dir-"),
  );
  try {
    if (original !== undefined) {
      fs.unlinkSync(lockFile);
    }
    const initResult = await input.executor.getExecOutput(
      input.tfCommand,
      ["init", "-input=false", `-plugin-dir=${pluginDir}`],
      {
        cwd: input.workingDir,
        ignoreReturnCode: true,
        secretEnvs: input.secrets,
        group: `${input.tfCommand} init (initialize modules and the backend without installing providers)`,
      },
    );
    const listProviders = () =>
      input.executor.getExecOutput(input.tfCommand, ["providers"], {
        cwd: input.workingDir,
        ignoreReturnCode: true,
        secretEnvs: input.secrets,
        group: `${input.tfCommand} providers (list required providers)`,
      });
    let result = await listProviders();
    let initOutput = `${initResult.stdout}${initResult.stderr}`;
    if (result.exitCode !== 0 && input.tfCommand === "terraform") {
      removePluginPath(input.workingDir);
      initOutput += await initBackendWithAllowedProviders({
        input,
        lockFile,
        original,
        lock,
        lockFileName,
        pluginDir,
      });
      result = await listProviders();
    }
    if (result.exitCode !== 0) {
      throw new Error(
        `failed to list required providers.\n${input.tfCommand} init output:\n${initOutput}\n${input.tfCommand} providers output:\n${result.stdout}${result.stderr}`,
      );
    }
    const requirements = parseProviders(result.stdout);
    return input.tfCommand === "tofu"
      ? normalizeForOpenTofu(
          requirements,
          process.env.OPENTOFU_STATEFILE_PROVIDER_ADDRESS_TRANSLATION === "0",
        )
      : requirements;
  } finally {
    // Otherwise the following init would also use the empty plugin directory.
    removePluginPath(input.workingDir);
    if (original !== undefined) {
      fs.writeFileSync(lockFile, original);
    } else if (fs.existsSync(lockFile)) {
      fs.unlinkSync(lockFile);
    }
    fs.rmSync(pluginDir, { recursive: true, force: true });
  }
};

/**
 * terraform-init for a root module where provider_allowlist is enabled.
 * .terraform.lock.hcl is generated only from the central provider allowlist lock file,
 * and init runs with -lockfile=readonly.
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
  const lock = parseLockFile(
    await allowlist.getLockFile(),
    allowlist.lockFileName,
  );

  /** absolute path to the lock file */
  const lockFile = path.join(input.workingDir, ".terraform.lock.hcl");
  const current = fs.existsSync(lockFile)
    ? fs.readFileSync(lockFile, "utf8")
    : undefined;
  const requirements = await listRequirements(
    input,
    lockFile,
    lock,
    allowlist.lockFileName,
  );
  const { providers, errors } = checkRequirements(
    requirements,
    lock,
    current === undefined ? [] : parseLockHcl(current),
  );
  if (errors.length > 0) {
    throw new Error(
      formatErrors(
        `The providers don't satisfy provider_allowlist (${allowlist.lockFileName})`,
        errors,
      ),
    );
  }

  if (input.isPullRequest) {
    const content = renderLockHcl(input.tfCommand, providers);
    if (current !== content) {
      fs.writeFileSync(lockFile, content);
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
  } else {
    if (current === undefined) {
      throw new Error(
        ".terraform.lock.hcl doesn't exist. Create it by a pull request",
      );
    }
    const lockErrors = checkExistingLock(parseLockHcl(current), lock);
    if (lockErrors.length > 0) {
      throw new Error(
        formatErrors(
          `.terraform.lock.hcl doesn't satisfy provider_allowlist (${allowlist.lockFileName}). Update it by a pull request`,
          lockErrors,
        ),
      );
    }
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
