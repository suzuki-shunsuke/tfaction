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
      versions: [
        { version: "3.2.3", zh: ["zh:b"], h1: { linux_amd64: "h1:a" } },
      ],
    },
    {
      provider: timeAddr,
      versions: [{ version: "0.12.1", zh: ["zh:only"], h1: {} }],
    },
  ],
};

const multiLock: LockFile = {
  platforms: ["linux_amd64"],
  providers: [
    {
      provider: nullAddr,
      versions: [
        { version: "3.2.2", zh: [], h1: { linux_amd64: "h1:322" } },
        { version: "3.2.3", zh: [], h1: { linux_amd64: "h1:323" } },
        { version: "3.3.0", zh: [], h1: { linux_amd64: "h1:330" } },
        { version: "4.0.0", zh: [], h1: { linux_amd64: "h1:400" } },
      ],
    },
  ],
};

describe("checkRequirements", () => {
  it("selects the version pinned in the root module", () => {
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
          constraints: ">= 3.0.0, 3.2.3",
          hashes: ["h1:a", "zh:b"],
        },
      ],
      errors: [],
    });
  });

  it("selects the latest allowed version satisfying all constraints", () => {
    expect(
      checkRequirements(
        [
          { provider: nullAddr, constraint: "~> 3.2", source: "root" },
          { provider: nullAddr, constraint: "!= 3.3.0", source: "module.m" },
        ],
        multiLock,
      ).providers,
    ).toStrictEqual([
      {
        provider: nullAddr,
        version: "3.2.3",
        constraints: "~> 3.2, != 3.3.0",
        hashes: ["h1:323"],
      },
    ]);
  });

  it("keeps the version in the existing lock file if it is a candidate", () => {
    expect(
      checkRequirements(
        [{ provider: nullAddr, constraint: "~> 3.2", source: "root" }],
        multiLock,
        [{ provider: nullAddr, version: "3.2.2", hashes: [] }],
      ).providers.map((p) => p.version),
    ).toStrictEqual(["3.2.2"]);
    // 4.0.0 doesn't satisfy the constraint, so the latest candidate is selected
    expect(
      checkRequirements(
        [{ provider: nullAddr, constraint: "~> 3.2", source: "root" }],
        multiLock,
        [{ provider: nullAddr, version: "4.0.0", hashes: [] }],
      ).providers.map((p) => p.version),
    ).toStrictEqual(["3.3.0"]);
  });

  it("selects an allowed version for providers without constraints", () => {
    expect(
      checkRequirements(
        [
          { provider: nullAddr, constraint: "", source: "module.m" },
          { provider: nullAddr, constraint: "", source: "state" },
        ],
        multiLock,
      ).providers,
    ).toStrictEqual([
      { provider: nullAddr, version: "4.0.0", hashes: ["h1:400"] },
    ]);
  });

  it("fails if no allowed version satisfies the constraints", () => {
    const result = checkRequirements(
      [
        { provider: nullAddr, constraint: ">= 3.2.0", source: "root" },
        {
          provider: nullAddr,
          constraint: "< 3.2.0",
          source: "test.tests.a.run.setup",
        },
        {
          provider: "registry.terraform.io/hashicorp/random",
          constraint: "",
          source: "state",
        },
      ],
      lock,
    );
    expect(result.providers).toStrictEqual([]);
    expect(result.errors).toStrictEqual([
      `no allowed version of ${nullAddr} satisfies the version constraints: >= 3.2.0 (the root module), < 3.2.0 (the test test.tests.a.run.setup); allowed versions: 3.2.3. Add a version to the provider allowlist file and merge it first, or change the version constraints`,
      "no allowed version of registry.terraform.io/hashicorp/random satisfies the version constraints: any version (the state); no version is allowed. Add a version to the provider allowlist file and merge it first, or change the version constraints",
    ]);
  });

  it("fails if a version constraint is invalid", () => {
    expect(
      checkRequirements(
        [{ provider: nullAddr, constraint: "3.2.3+abc", source: "module.m" }],
        lock,
      ).errors,
    ).toStrictEqual([
      `${nullAddr} (module.m): invalid version constraint: 3.2.3+abc (build metadata isn't supported)`,
    ]);
  });

  it("fails if the selected version has no h1: hash", () => {
    const result = checkRequirements(
      [{ provider: timeAddr, constraint: "0.12.1", source: "root" }],
      lock,
    );
    expect(result.errors).toStrictEqual([
      `${timeAddr} 0.12.1 has no h1: hash in the provider allowlist lock file`,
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
      `.terraform.lock.hcl contains hashes of ${nullAddr} 3.2.3 which aren't in the provider allowlist lock file: zh:x`,
      `.terraform.lock.hcl has no h1: hash of ${nullAddr} 3.2.3`,
    ]);
  });
});
