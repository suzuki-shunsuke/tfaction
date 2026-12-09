import stripAnsi from "strip-ansi";

/**
 * The log prefix Terragrunt adds to each line of Terraform's output by default.
 * e.g. "11:16:12.204 STDERR terraform: "
 */
const terragruntPrefix =
  /^\s*\d{2}:\d{2}:\d{2}\.\d{3}\s+(?:STDOUT|STDERR)\s+\S+:\s?/;

/**
 * The error Terraform (since v0.14) and OpenTofu return when a provider's
 * version in the lock file doesn't satisfy the configured version constraints.
 * e.g. "locked provider registry.terraform.io/hashicorp/null 3.2.1 does not match configured version constraint 3.2.2; must use terraform init -upgrade to allow selection of new versions"
 */
const lockConflict =
  /locked provider (\S+) (\S+) does not match configured version constraint/g;

/**
 * Normalizes the output of `init` so that an error message spans one line.
 * It removes ANSI escape sequences, Terragrunt's log prefixes, and the box
 * drawing gutter of Terraform's diagnostics, and joins wrapped lines.
 */
const normalizeOutput = (output: string): string =>
  stripAnsi(output)
    .split(/\r?\n/)
    .map((line) => {
      let l = line.replace(terragruntPrefix, "");
      const i = l.lastIndexOf("│");
      if (i >= 0) {
        l = l.slice(i + 1);
      }
      return l.trim();
    })
    .join(" ")
    .replace(/\s+/g, " ");

/**
 * Returns the addresses of providers whose locked version doesn't satisfy the
 * version constraints, reported in the output of `init`.
 * Returns an empty array if the output doesn't report such providers or
 * can't be parsed (e.g. Terragrunt's JSON log format).
 */
export const parseLockConflicts = (output: string): string[] => {
  const providers = new Set<string>();
  for (const m of normalizeOutput(output).matchAll(lockConflict)) {
    providers.add(m[1]);
  }
  return [...providers];
};

const escapeRegExp = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Returns the addresses of the lock file entries that may correspond to a provider reported by `init`.
 * When the lock file has an entry for `registry.terraform.io/hashicorp/<type>` but not for
 * `registry.opentofu.org/hashicorp/<type>`, OpenTofu synthesizes the latter from the former
 * and reports conflicts with the synthesized address, so the former is also a candidate.
 * Both have to be removed: if only the latter is removed, OpenTofu synthesizes it again from the former.
 */
const lockAddressCandidates = (provider: string): string[] => {
  const m = /^registry\.opentofu\.org\/hashicorp\/([^/]+)$/.exec(provider);
  return m ? [provider, `registry.terraform.io/hashicorp/${m[1]}`] : [provider];
};

/**
 * Removes the blocks of the given providers from the content of a dependency lock file.
 * Terraform and OpenTofu generate the lock file, so a block starts with
 * `provider "<address>" {` and ends with `}` at column 0.
 * For a provider of OpenTofu's registry in the `hashicorp` namespace,
 * the block of the same provider in Terraform's registry is removed too
 * (see lockAddressCandidates).
 * `removed` is the list of the given providers whose blocks were removed.
 */
export const removeProviders = (
  lockContent: string,
  providers: string[],
): { content: string; removed: string[] } => {
  let content = lockContent;
  const removed: string[] = [];
  for (const provider of providers) {
    for (const address of lockAddressCandidates(provider)) {
      const block = new RegExp(
        `^provider "${escapeRegExp(address)}" \\{\\r?\\n[\\s\\S]*?^\\}[ \\t]*(?:\\r?\\n(?:[ \\t]*\\r?\\n)?|$)`,
        "m",
      );
      const next = content.replace(block, "");
      if (next !== content) {
        if (!removed.includes(provider)) {
          removed.push(provider);
        }
        content = next;
      }
    }
  }
  return { content, removed };
};
