import {
  compareVersions,
  findHashes,
  versionHashes,
  type LockFile,
} from "./files";
import type { LockedProvider } from "./lock-hcl";
import { constraintsString, parseConstraints, satisfies } from "./constraints";
import { isBuiltin, type ProviderRequirement } from "./providers";

export type CheckResult = {
  /** The providers to write to .terraform.lock.hcl. Set only if errors is empty. */
  providers: LockedProvider[];
  errors: string[];
};

const describeSource = (source: string): string => {
  switch (source) {
    case "root":
      return "the root module";
    case "state":
      return "the state";
    case "configuration":
      return "the configuration";
    default:
      return source.startsWith("test.") ? `the test ${source}` : source;
  }
};

/**
 * Selects a version of each required provider from the versions allowed by the central lock file.
 * The version must satisfy all version constraints in the configuration
 * (the root module, child modules, and test files).
 * If the version in the existing .terraform.lock.hcl is a candidate, it is selected.
 * Otherwise the latest candidate is selected.
 * Builtin providers such as terraform.io/builtin/terraform are ignored.
 * @param existing the providers in the existing .terraform.lock.hcl
 */
export const checkRequirements = (
  requirements: ProviderRequirement[],
  lock: LockFile,
  existing: LockedProvider[] = [],
): CheckResult => {
  const errors: string[] = [];
  /** provider address -> the requirements */
  const byProvider = new Map<string, ProviderRequirement[]>();
  for (const r of requirements) {
    if (isBuiltin(r.provider)) {
      continue;
    }
    byProvider.set(r.provider, [...(byProvider.get(r.provider) ?? []), r]);
  }

  const providers: LockedProvider[] = [];
  for (const [provider, reqs] of [...byProvider].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  )) {
    const terms: ReturnType<typeof parseConstraints> = [];
    let invalid = false;
    for (const r of reqs) {
      try {
        terms.push(...parseConstraints(r.constraint));
      } catch (error) {
        invalid = true;
        errors.push(
          `${provider} (${describeSource(r.source)}): ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (invalid) {
      continue;
    }
    const allowed =
      lock.providers.find((p) => p.provider === provider)?.versions ?? [];
    const candidates = allowed.filter((v) => satisfies(v.version, terms));
    if (candidates.length === 0) {
      const required = reqs
        .map(
          (r) =>
            `${r.constraint === "" ? "any version" : r.constraint} (${describeSource(r.source)})`,
        )
        .join(", ");
      const allowedVersions =
        allowed.length === 0
          ? "no version is allowed"
          : `allowed versions: ${allowed.map((v) => v.version).join(", ")}`;
      errors.push(
        `no allowed version of ${provider} satisfies the version constraints: ${required}; ${allowedVersions}. Add a version to the provider allowlist file and merge it first, or change the version constraints`,
      );
      continue;
    }
    const lockedVersion = existing.find(
      (e) => e.provider === provider,
    )?.version;
    const selected =
      candidates.find((v) => v.version === lockedVersion) ??
      [...candidates].sort((a, b) => compareVersions(b.version, a.version))[0];
    if (Object.keys(selected.h1).length === 0) {
      errors.push(
        `${provider} ${selected.version} has no h1: hash in the provider allowlist lock file`,
      );
      continue;
    }
    const constraints = constraintsString(terms);
    providers.push({
      provider,
      version: selected.version,
      ...(constraints !== "" ? { constraints } : {}),
      hashes: versionHashes(selected),
    });
  }
  return { providers: errors.length > 0 ? [] : providers, errors };
};

/**
 * Checks an existing .terraform.lock.hcl outside pull requests.
 * Each provider version must be allowed, each hash must be included in the allowed hashes,
 * and each provider must have at least one h1: hash.
 */
export const checkExistingLock = (
  locked: LockedProvider[],
  lock: LockFile,
): string[] => {
  const errors: string[] = [];
  for (const l of locked) {
    if (isBuiltin(l.provider)) {
      continue;
    }
    const allowed = findHashes(lock, l.provider, l.version);
    if (allowed === undefined) {
      errors.push(
        `.terraform.lock.hcl contains ${l.provider} ${l.version}, which isn't allowed`,
      );
      continue;
    }
    const allowedSet = new Set(allowed);
    const unknown = l.hashes.filter((h) => !allowedSet.has(h));
    if (unknown.length > 0) {
      errors.push(
        `.terraform.lock.hcl contains hashes of ${l.provider} ${l.version} which aren't in the provider allowlist lock file: ${unknown.join(", ")}`,
      );
    }
    if (!l.hashes.some((h) => h.startsWith("h1:"))) {
      errors.push(
        `.terraform.lock.hcl has no h1: hash of ${l.provider} ${l.version}`,
      );
    }
  }
  return errors;
};
