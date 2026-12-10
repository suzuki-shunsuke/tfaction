import stripAnsi from "strip-ansi";

/** A provider requirement reported by `terraform providers`. */
export type ProviderRequirement = {
  provider: string;
  /** The version constraint. Empty if there is none. */
  constraint: string;
  /**
   * Where the requirement comes from.
   * - "root": the root module itself (required_providers or an implicit provider)
   * - "state": the state
   * - "configuration": the configuration (the constraints merged across the root module and child modules)
   * - otherwise the path of the node, e.g. "module.foo", "module.foo.module.bar", "test.tests.a.run.setup"
   */
  source: string;
};

const providerPattern = /^provider\[([^\]]+)\](?:\s+(.*))?$/;
const branchPattern = /[├└]── /;

/**
 * Parses the output of `terraform providers` and `tofu providers`.
 * It returns the requirements from the configuration, including child modules and test files,
 * and from the state.
 */
export const parseProviders = (output: string): ProviderRequirement[] => {
  const requirements: ProviderRequirement[] = [];
  let section: "" | "configuration" | "state" = "";
  /** The names of the nodes from the root to the current depth */
  const stack: string[] = [];
  for (const rawLine of stripAnsi(output).split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, "");
    if (line.startsWith("Providers required by configuration:")) {
      section = "configuration";
      continue;
    }
    if (line.startsWith("Providers required by state:")) {
      section = "state";
      continue;
    }
    if (section === "state") {
      const m = providerPattern.exec(line.trim());
      if (m) {
        requirements.push({ provider: m[1], constraint: "", source: "state" });
      }
      continue;
    }
    if (section !== "configuration") {
      continue;
    }
    const branch = branchPattern.exec(line);
    if (!branch) {
      continue;
    }
    // Each level of the tree is indented by 4 characters.
    const depth = Math.floor(branch.index / 4);
    const name = line.slice(branch.index + branch[0].length).trim();
    stack.length = depth;
    const m = providerPattern.exec(name);
    if (m) {
      requirements.push({
        provider: m[1],
        constraint: (m[2] ?? "").trim(),
        source: depth === 0 ? "root" : stack.join("."),
      });
      continue;
    }
    stack.push(name);
  }
  return requirements;
};

const builtinPrefix = "terraform.io/builtin/";

export const isBuiltin = (provider: string): boolean =>
  provider.startsWith(builtinPrefix);

const terraformRegistryPrefix = "registry.terraform.io/";
const opentofuRegistryPrefix = "registry.opentofu.org/";

/**
 * `tofu providers` shows the provider addresses in the state as they are written.
 * A state written by Terraform has registry.terraform.io addresses,
 * but `tofu init` reads them as registry.opentofu.org addresses
 * unless the configuration references the registry.terraform.io address.
 * This converts the requirements from the state in the same way.
 * OpenTofu doesn't convert them if OPENTOFU_STATEFILE_PROVIDER_ADDRESS_TRANSLATION is "0".
 * https://github.com/opentofu/opentofu/blob/v1.13.11/internal/tofumigrate/tofumigrate.go
 */
export const normalizeForOpenTofu = (
  requirements: ProviderRequirement[],
  translationDisabled = false,
): ProviderRequirement[] => {
  if (translationDisabled) {
    return requirements;
  }
  const referenced = new Set(
    requirements.filter((r) => r.source !== "state").map((r) => r.provider),
  );
  return requirements.map((r) =>
    r.source === "state" &&
    r.provider.startsWith(terraformRegistryPrefix) &&
    !referenced.has(r.provider)
      ? {
          ...r,
          provider:
            opentofuRegistryPrefix +
            r.provider.slice(terraformRegistryPrefix.length),
        }
      : r,
  );
};

const findingVersionsPattern =
  /^Finding matching versions for provider: (\S+), version_constraint: "(.*)"$/;
const findingLatestPattern = /^(\S+): Finding latest version\.\.\.$/;

/**
 * Converts a provider address shown by Terraform to the full address.
 * Terraform omits the hostname of the default registry.
 */
const fullAddress = (address: string): string =>
  address.split("/").length === 2 ? terraformRegistryPrefix + address : address;

/**
 * Parses the output of `terraform init -json` and returns the providers required by the configuration.
 * Some versions of Terraform, such as v1.15.6, install the providers required by the configuration before initializing the backend,
 * and log each of them and the version constraints merged across the root module and child modules.
 * The output doesn't include providers only in the state,
 * and may miss providers only in provider blocks of test files.
 * `terraform providers` lists them after the backend is initialized.
 */
export const parseInitJson = (output: string): ProviderRequirement[] => {
  const requirements: ProviderRequirement[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith("{")) {
      continue;
    }
    let message: unknown;
    try {
      message = (JSON.parse(line) as { "@message"?: unknown })["@message"];
    } catch {
      continue;
    }
    if (typeof message !== "string") {
      continue;
    }
    const versions = findingVersionsPattern.exec(message);
    if (versions) {
      requirements.push({
        provider: fullAddress(versions[1]),
        constraint: versions[2],
        source: "configuration",
      });
      continue;
    }
    const latest = findingLatestPattern.exec(message);
    if (latest) {
      requirements.push({
        provider: fullAddress(latest[1]),
        constraint: "",
        source: "configuration",
      });
    }
  }
  return requirements;
};
