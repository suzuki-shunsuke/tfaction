import { findHashes, type LockFile } from "./files";
import type { LockedProvider } from "./lock-hcl";
import { exactVersion, isBuiltin, type ProviderRequirement } from "./providers";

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
    default:
      return source.startsWith("test.") ? `the test ${source}` : source;
  }
};

/**
 * Checks that every required provider is pinned to a single version in the root module
 * and that the version is allowed by the central lock file.
 * Builtin providers such as terraform.io/builtin/terraform are ignored.
 */
export const checkRequirements = (
  requirements: ProviderRequirement[],
  lock: LockFile,
): CheckResult => {
  const errors: string[] = [];
  /** provider address -> pinned version in the root module */
  const pinned = new Map<string, string>();
  /** provider address -> the sources requiring it */
  const sources = new Map<string, string[]>();
  for (const r of requirements) {
    if (isBuiltin(r.provider)) {
      continue;
    }
    const list = sources.get(r.provider) ?? [];
    const desc = describeSource(r.source);
    if (!list.includes(desc)) {
      list.push(desc);
    }
    sources.set(r.provider, list);
    if (r.source === "root") {
      const version = exactVersion(r.constraint);
      if (version !== undefined) {
        pinned.set(r.provider, version);
      }
    }
  }

  const providers: LockedProvider[] = [];
  for (const [provider, list] of [...sources].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  )) {
    const version = pinned.get(provider);
    if (version === undefined) {
      errors.push(
        `${provider} isn't pinned to a single version in required_providers of the root module (required by ${list.join(", ")}). Pin it like version = "1.2.3" in required_providers of the root module`,
      );
      continue;
    }
    const hashes = findHashes(lock, provider, version);
    if (hashes === undefined) {
      errors.push(
        `${provider} ${version} isn't allowed. Add the version to the provider versions file and merge it first`,
      );
      continue;
    }
    if (!hashes.some((h) => h.startsWith("h1:"))) {
      errors.push(
        `${provider} ${version} has no h1: hash in the provider lock file`,
      );
      continue;
    }
    providers.push({ provider, version, constraints: version, hashes });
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
        `.terraform.lock.hcl contains hashes of ${l.provider} ${l.version} which aren't in the provider lock file: ${unknown.join(", ")}`,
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
