import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { parseLockHcl, renderLockHcl } from "./lock-hcl";

// Written by `terraform providers lock -platform=linux_amd64` (Terraform v1.17.3)
const terraformLock = fs.readFileSync(
  path.join(__dirname, "testdata", "terraform.lock.hcl"),
  "utf8",
);

describe("parseLockHcl", () => {
  it("parses a lock file written by Terraform", () => {
    const providers = parseLockHcl(terraformLock);
    expect(
      providers.map((p) => [p.provider, p.version, p.constraints]),
    ).toStrictEqual([
      ["registry.terraform.io/hashicorp/null", "3.2.3", "3.2.3"],
      ["registry.terraform.io/hashicorp/random", "3.6.0", "3.6.0"],
    ]);
    expect(providers[0].hashes).toHaveLength(13);
    expect(providers[0].hashes[0]).toBe(
      "h1:+AnORRgFbRO6qqcfaQyeX80W0eX3VmjadjnUFUJTiXo=",
    );
  });

  it("parses a provider block without constraints", () => {
    expect(
      parseLockHcl(`provider "registry.terraform.io/hashicorp/null" {
  version = "3.2.3"
  hashes = [
    "h1:a=",
  ]
}
`),
    ).toStrictEqual([
      {
        provider: "registry.terraform.io/hashicorp/null",
        version: "3.2.3",
        hashes: ["h1:a="],
      },
    ]);
  });

  it("returns an empty array for an empty lock file", () => {
    expect(parseLockHcl("")).toStrictEqual([]);
  });
});

describe("renderLockHcl", () => {
  it("renders the same content as Terraform writes", () => {
    expect(renderLockHcl("terraform", parseLockHcl(terraformLock))).toBe(
      terraformLock,
    );
  });

  it("sorts providers and hashes, and uses the command in the header", () => {
    const content = renderLockHcl("tofu", [
      {
        provider: "registry.opentofu.org/hashicorp/random",
        version: "3.6.0",
        constraints: "3.6.0",
        hashes: ["zh:b", "h1:a"],
      },
      {
        provider: "registry.opentofu.org/hashicorp/null",
        version: "3.2.3",
        constraints: "3.2.3",
        hashes: ["h1:c"],
      },
    ]);
    expect(content)
      .toBe(`# This file is maintained automatically by "tofu init".
# Manual edits may be lost in future updates.

provider "registry.opentofu.org/hashicorp/null" {
  version     = "3.2.3"
  constraints = "3.2.3"
  hashes = [
    "h1:c",
  ]
}

provider "registry.opentofu.org/hashicorp/random" {
  version     = "3.6.0"
  constraints = "3.6.0"
  hashes = [
    "h1:a",
    "zh:b",
  ]
}
`);
  });
});
