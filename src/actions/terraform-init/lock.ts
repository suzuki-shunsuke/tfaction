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
 * Removes the blocks of the given providers from the content of a dependency lock file.
 * Terraform and OpenTofu generate the lock file, so a block starts with
 * `provider "<address>" {` and ends with `}` at column 0.
 * `removed` is the list of providers whose blocks were removed.
 */
export const removeProviders = (
  lockContent: string,
  providers: string[],
): { content: string; removed: string[] } => {
  let content = lockContent;
  const removed: string[] = [];
  for (const provider of providers) {
    const block = new RegExp(
      `^provider "${escapeRegExp(provider)}" \\{\\r?\\n[\\s\\S]*?^\\}[ \\t]*(?:\\r?\\n(?:[ \\t]*\\r?\\n)?|$)`,
      "m",
    );
    const next = content.replace(block, "");
    if (next !== content) {
      removed.push(provider);
      content = next;
    }
  }
  return { content, removed };
};
