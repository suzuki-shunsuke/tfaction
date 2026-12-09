import { describe, it, expect } from "vitest";
import { checkExistingLock, checkRequirements } from "./check";
import type { LockFile } from "./files";

const nullAddr = "registry.terraform.io/hashicorp/null";
const timeAddr = "registry.terraform.io/hashicorp/time";

const lock: LockFile = {
  platforms: ["linux_amd64"],
  providers: [
    {
      provider: nullAddr,
      versions: [{ version: "3.2.3", hashes: ["h1:a", "zh:b"] }],
    },
    {
      provider: timeAddr,
      versions: [{ version: "0.12.1", hashes: ["zh:only"] }],
    },
  ],
};

describe("checkRequirements", () => {
  it("returns the providers pinned in the root module", () => {
    expect(
      checkRequirements(
        [
          { provider: nullAddr, constraint: "3.2.3", source: "root" },
          { provider: nullAddr, constraint: ">= 3.0.0", source: "module.m" },
          {
            provider: "terraform.io/builtin/terraform",
            constraint: "",
            source: "root",
          },
        ],
        lock,
      ),
    ).toStrictEqual({
      providers: [
        {
          provider: nullAddr,
          version: "3.2.3",
          constraints: "3.2.3",
          hashes: ["h1:a", "zh:b"],
        },
      ],
      errors: [],
    });
  });

  it("rejects providers which aren't pinned in the root module", () => {
    const result = checkRequirements(
      [
        { provider: nullAddr, constraint: ">= 3.0.0", source: "root" },
        {
          provider: "registry.terraform.io/hashicorp/random",
          constraint: "",
          source: "module.m",
        },
        {
          provider: "registry.terraform.io/hashicorp/tls",
          constraint: "",
          source: "state",
        },
        {
          provider: "registry.terraform.io/hashicorp/local",
          constraint: "~> 2.0",
          source: "test.tests.a.run.setup",
        },
      ],
      lock,
    );
    expect(result.providers).toStrictEqual([]);
    expect(result.errors).toHaveLength(4);
    expect(result.errors.join("\n")).toContain("(required by module.m)");
    expect(result.errors.join("\n")).toContain("(required by the state)");
    expect(result.errors.join("\n")).toContain(
      "(required by the test test.tests.a.run.setup)",
    );
    expect(result.errors.join("\n")).toContain(
      `${nullAddr} isn't pinned to a single version`,
    );
  });

  it("rejects versions which aren't allowed", () => {
    const result = checkRequirements(
      [{ provider: nullAddr, constraint: "3.2.2", source: "root" }],
      lock,
    );
    expect(result.errors).toStrictEqual([
      `${nullAddr} 3.2.2 isn't allowed. Add the version to the provider versions file and merge it first`,
    ]);
  });

  it("rejects versions without h1: hashes", () => {
    const result = checkRequirements(
      [{ provider: timeAddr, constraint: "0.12.1", source: "root" }],
      lock,
    );
    expect(result.errors).toStrictEqual([
      `${timeAddr} 0.12.1 has no h1: hash in the provider lock file`,
    ]);
  });
});

describe("checkExistingLock", () => {
  it("accepts a lock file whose hashes are a subset of the allowed hashes", () => {
    expect(
      checkExistingLock(
        [{ provider: nullAddr, version: "3.2.3", hashes: ["h1:a"] }],
        lock,
      ),
    ).toStrictEqual([]);
  });

  it("rejects versions which aren't allowed", () => {
    expect(
      checkExistingLock(
        [{ provider: nullAddr, version: "3.2.2", hashes: ["h1:a"] }],
        lock,
      ),
    ).toStrictEqual([
      `.terraform.lock.hcl contains ${nullAddr} 3.2.2, which isn't allowed`,
    ]);
  });

  it("rejects unknown hashes and missing h1: hashes", () => {
    expect(
      checkExistingLock(
        [{ provider: nullAddr, version: "3.2.3", hashes: ["zh:b", "zh:x"] }],
        lock,
      ),
    ).toStrictEqual([
      `.terraform.lock.hcl contains hashes of ${nullAddr} 3.2.3 which aren't in the provider lock file: zh:x`,
      `.terraform.lock.hcl has no h1: hash of ${nullAddr} 3.2.3`,
    ]);
  });
});
