import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { parseLockConflicts, removeProviders } from "./lock";

const readTestdata = (name: string): string =>
  fs.readFileSync(path.join(__dirname, "testdata", name), "utf8");

describe("parseLockConflicts", () => {
  it.each([
    [
      "Terraform, no color",
      "init-tf-nocolor.txt",
      ["registry.terraform.io/hashicorp/null"],
    ],
    [
      "Terraform, color, two providers",
      "init-tf-color-2.txt",
      [
        "registry.terraform.io/hashicorp/null",
        "registry.terraform.io/hashicorp/random",
      ],
    ],
    [
      "OpenTofu, no color",
      "init-tofu-nocolor.txt",
      ["registry.opentofu.org/hashicorp/null"],
    ],
    [
      "OpenTofu, color, two providers",
      "init-tofu-color-2.txt",
      [
        "registry.opentofu.org/hashicorp/null",
        "registry.opentofu.org/hashicorp/random",
      ],
    ],
    [
      "Terragrunt + Terraform, color",
      "init-tg-color.txt",
      ["registry.terraform.io/hashicorp/null"],
    ],
    [
      "Terragrunt + Terraform, color, terraform.source",
      "init-tg-src-color.txt",
      ["registry.terraform.io/hashicorp/null"],
    ],
    [
      "Terragrunt + Terraform, no color",
      "init-tg-tf-noclr.txt",
      ["registry.terraform.io/hashicorp/null"],
    ],
    [
      "Terragrunt + OpenTofu, color",
      "init-tg-tofu-color.txt",
      ["registry.opentofu.org/hashicorp/null"],
    ],
    ["Terragrunt JSON log format is not supported", "init-tg-tf-json.txt", []],
  ])("%s", (_, file, expected) => {
    expect(parseLockConflicts(readTestdata(file)).sort()).toEqual(
      [...expected].sort(),
    );
  });

  it("returns an empty array for other errors", () => {
    expect(
      parseLockConflicts(`Error: Failed to install provider

Error while installing hashicorp/null v3.2.3: the current package for
registry.terraform.io/hashicorp/null 3.2.3 doesn't match any of the checksums
previously recorded in the dependency lock file`),
    ).toEqual([]);
    expect(parseLockConflicts("")).toEqual([]);
  });
});

const lockContent = `# This file is maintained automatically by "terraform init".
# Manual edits may be lost in future updates.

provider "registry.terraform.io/hashicorp/null" {
  version     = "3.2.1"
  constraints = "3.2.1"
  hashes = [
    "h1:aaa=",
    "zh:bbb",
  ]
}

provider "registry.terraform.io/hashicorp/random" {
  version     = "3.5.0"
  constraints = "~> 3.5.0"
  hashes = [
    "h1:ccc=",
  ]
}

provider "registry.terraform.io/hashicorp/time" {
  version = "0.9.1"
  hashes = [
    "h1:ddd=",
  ]
}
`;

describe("removeProviders", () => {
  it("removes only the given provider", () => {
    const { content, removed } = removeProviders(lockContent, [
      "registry.terraform.io/hashicorp/random",
    ]);
    expect(removed).toEqual(["registry.terraform.io/hashicorp/random"]);
    expect(content)
      .toBe(`# This file is maintained automatically by "terraform init".
# Manual edits may be lost in future updates.

provider "registry.terraform.io/hashicorp/null" {
  version     = "3.2.1"
  constraints = "3.2.1"
  hashes = [
    "h1:aaa=",
    "zh:bbb",
  ]
}

provider "registry.terraform.io/hashicorp/time" {
  version = "0.9.1"
  hashes = [
    "h1:ddd=",
  ]
}
`);
  });

  it("removes the first and the last providers", () => {
    const { content, removed } = removeProviders(lockContent, [
      "registry.terraform.io/hashicorp/null",
      "registry.terraform.io/hashicorp/time",
    ]);
    expect(removed).toEqual([
      "registry.terraform.io/hashicorp/null",
      "registry.terraform.io/hashicorp/time",
    ]);
    expect(content)
      .toBe(`# This file is maintained automatically by "terraform init".
# Manual edits may be lost in future updates.

provider "registry.terraform.io/hashicorp/random" {
  version     = "3.5.0"
  constraints = "~> 3.5.0"
  hashes = [
    "h1:ccc=",
  ]
}

`);
  });

  it("removes the provider of Terraform's registry for a provider of OpenTofu's registry reported by OpenTofu", () => {
    const { content, removed } = removeProviders(lockContent, [
      "registry.opentofu.org/hashicorp/random",
    ]);
    expect(removed).toEqual(["registry.opentofu.org/hashicorp/random"]);
    expect(content).toBe(
      removeProviders(lockContent, ["registry.terraform.io/hashicorp/random"])
        .content,
    );
  });

  it("prefers the provider of OpenTofu's registry if the lock file has it", () => {
    const lock = `provider "registry.terraform.io/hashicorp/null" {
  version = "3.2.1"
}

provider "registry.opentofu.org/hashicorp/null" {
  version = "3.2.1"
}
`;
    const { content, removed } = removeProviders(lock, [
      "registry.opentofu.org/hashicorp/null",
    ]);
    expect(removed).toEqual(["registry.opentofu.org/hashicorp/null"]);
    expect(content).toBe(`provider "registry.terraform.io/hashicorp/null" {
  version = "3.2.1"
}

`);
  });

  it("doesn't map providers outside the hashicorp namespace", () => {
    const lock = `provider "registry.terraform.io/integrations/github" {
  version = "6.0.0"
}
`;
    const { content, removed } = removeProviders(lock, [
      "registry.opentofu.org/integrations/github",
    ]);
    expect(removed).toEqual([]);
    expect(content).toBe(lock);
  });

  it("doesn't treat an address as a prefix or a pattern", () => {
    const { content, removed } = removeProviders(lockContent, [
      "registry.terraform.io/hashicorp/nul",
      "registry.terraform.io/hashicorp/.*",
      "example.com/hashicorp/null",
    ]);
    expect(removed).toEqual([]);
    expect(content).toBe(lockContent);
  });
});
