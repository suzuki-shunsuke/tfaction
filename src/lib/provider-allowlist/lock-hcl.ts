/** A provider block of a dependency lock file (.terraform.lock.hcl). */
export type LockedProvider = {
  provider: string;
  version: string;
  constraints?: string;
  hashes: string[];
};

const blockPattern =
  /^provider\s+"([^"]+)"\s*\{\r?\n([\s\S]*?)^\}[ \t]*(?:\r?\n|$)/gm;
const versionPattern = /^\s*version\s*=\s*"([^"]*)"/m;
const constraintsPattern = /^\s*constraints\s*=\s*"([^"]*)"/m;
const hashesPattern = /^\s*hashes\s*=\s*\[([\s\S]*?)\]/m;
const hashPattern = /"([^"]+)"/g;

/**
 * Parses a dependency lock file written by Terraform or OpenTofu.
 * It supports only the format that they write.
 */
export const parseLockHcl = (content: string): LockedProvider[] => {
  const providers: LockedProvider[] = [];
  for (const m of content.matchAll(blockPattern)) {
    const body = m[2];
    const version = versionPattern.exec(body)?.[1];
    if (version === undefined) {
      throw new Error(
        `the provider block of ${m[1]} in the lock file has no version`,
      );
    }
    const constraints = constraintsPattern.exec(body)?.[1];
    const hashesBody = hashesPattern.exec(body)?.[1] ?? "";
    providers.push({
      provider: m[1],
      version,
      ...(constraints !== undefined ? { constraints } : {}),
      hashes: [...hashesBody.matchAll(hashPattern)].map((h) => h[1]),
    });
  }
  return providers;
};

const compareStrings = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/**
 * Renders a dependency lock file in the same format as Terraform and OpenTofu write.
 * @param tfCommand terraform or tofu, used in the header comment
 */
export const renderLockHcl = (
  tfCommand: string,
  providers: LockedProvider[],
): string => {
  const blocks = [...providers]
    .sort((a, b) => compareStrings(a.provider, b.provider))
    .map((p) => {
      const lines = [`provider "${p.provider}" {`];
      if (p.constraints !== undefined) {
        lines.push(`  version     = "${p.version}"`);
        lines.push(`  constraints = "${p.constraints}"`);
      } else {
        lines.push(`  version = "${p.version}"`);
      }
      lines.push("  hashes = [");
      for (const h of [...p.hashes].sort(compareStrings)) {
        lines.push(`    "${h}",`);
      }
      lines.push("  ]");
      lines.push("}");
      return lines.join("\n") + "\n";
    });
  return (
    `# This file is maintained automatically by "${tfCommand} init".\n` +
    "# Manual edits may be lost in future updates.\n" +
    blocks.map((b) => "\n" + b).join("")
  );
};
