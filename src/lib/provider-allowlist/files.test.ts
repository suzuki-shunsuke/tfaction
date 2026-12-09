import { describe, it, expect } from "vitest";
import {
  compareVersions,
  findHashes,
  parseLockFile,
  parseVersionsFile,
  renderLockFile,
} from "./files";

const validVersions = `platforms:
  - linux_amd64
providers:
  - provider: registry.terraform.io/integrations/github
    versions:
      - "6.12.0"
      - "6.13.0"
`;

describe("parseVersionsFile", () => {
  it("parses a valid file", () => {
    expect(parseVersionsFile(validVersions, "v.yaml")).toStrictEqual({
      platforms: ["linux_amd64"],
      providers: [
        {
          provider: "registry.terraform.io/integrations/github",
          versions: ["6.12.0", "6.13.0"],
        },
      ],
    });
  });

  it.each([
    [
      "an address without the hostname",
      validVersions.replace("registry.terraform.io/", ""),
    ],
    [
      "an address with upper case letters",
      validVersions.replace("integrations", "Integrations"),
    ],
    ["a version range", validVersions.replace('"6.12.0"', '">= 6.12.0"')],
    ["a prerelease version", validVersions.replace("6.12.0", "6.12.0-beta1")],
    ["empty platforms", validVersions.replace("  - linux_amd64\n", "")],
    ["a duplicate version", validVersions.replace('"6.13.0"', '"6.12.0"')],
  ])("rejects %s", (_name, content) => {
    expect(() => parseVersionsFile(content, "v.yaml")).toThrow(/v\.yaml/);
  });

  it("rejects duplicate providers", () => {
    const content = `platforms: [linux_amd64]
providers:
  - provider: registry.terraform.io/hashicorp/null
    versions: ["3.2.3"]
  - provider: registry.terraform.io/hashicorp/null
    versions: ["3.2.2"]
`;
    expect(() => parseVersionsFile(content, "v.yaml")).toThrow(
      /duplicate providers/,
    );
  });

  it("doesn't read versions as numbers", () => {
    const content = `platforms: [linux_amd64]
providers:
  - provider: registry.terraform.io/hashicorp/null
    versions: [3.2]
`;
    expect(() => parseVersionsFile(content, "v.yaml")).toThrow(/v\.yaml/);
  });
});

describe("renderLockFile", () => {
  it("sorts platforms, providers, versions, zh: hashes, and the platforms of h1: hashes", () => {
    const content = renderLockFile({
      platforms: ["linux_amd64", "darwin_arm64"],
      providers: [
        {
          provider: "registry.terraform.io/integrations/github",
          versions: [
            {
              version: "6.13.0",
              zh: ["zh:b", "zh:a"],
              h1: { linux_amd64: "h1:l", darwin_arm64: "h1:d" },
            },
            { version: "6.9.0", zh: ["zh:c"], h1: { linux_amd64: "h1:c" } },
          ],
        },
        {
          provider: "registry.terraform.io/hashicorp/null",
          versions: [
            { version: "3.2.3", zh: ["zh:e"], h1: { linux_amd64: "h1:e" } },
          ],
        },
      ],
    });
    expect(content).toBe(`# This file is generated. Don't edit it.
platforms:
  - "darwin_arm64"
  - "linux_amd64"
providers:
  - provider: "registry.terraform.io/hashicorp/null"
    versions:
      - version: "3.2.3"
        zh:
          - "zh:e"
        h1:
          linux_amd64: "h1:e"
  - provider: "registry.terraform.io/integrations/github"
    versions:
      - version: "6.9.0"
        zh:
          - "zh:c"
        h1:
          linux_amd64: "h1:c"
      - version: "6.13.0"
        zh:
          - "zh:a"
          - "zh:b"
        h1:
          darwin_arm64: "h1:d"
          linux_amd64: "h1:l"
`);
  });

  it("renders content which can be parsed again", () => {
    const lock = {
      platforms: ["linux_amd64"],
      providers: [
        {
          provider: "registry.terraform.io/hashicorp/null",
          versions: [
            { version: "3.2.3", zh: ["zh:e"], h1: { linux_amd64: "h1:d" } },
          ],
        },
      ],
    };
    expect(parseLockFile(renderLockFile(lock), "l.yaml")).toStrictEqual(lock);
  });
});

describe("parseLockFile", () => {
  it.each([
    [
      "an h1: hash in zh",
      `platforms: [linux_amd64]
providers:
  - provider: registry.terraform.io/hashicorp/null
    versions:
      - version: "3.2.3"
        zh: ["h1:x"]
        h1: {}
`,
    ],
    [
      "an invalid platform",
      `platforms: [linux_amd64]
providers:
  - provider: registry.terraform.io/hashicorp/null
    versions:
      - version: "3.2.3"
        zh: []
        h1: {linux: "h1:x"}
`,
    ],
    [
      "the old format",
      `platforms: [linux_amd64]
providers:
  - provider: registry.terraform.io/hashicorp/null
    versions:
      - version: "3.2.3"
        hashes: ["h1:x"]
`,
    ],
  ])("rejects %s", (_, content) => {
    expect(() => parseLockFile(content, "l.yaml")).toThrow("l.yaml is invalid");
  });
});

describe("findHashes", () => {
  const lock = {
    platforms: ["linux_amd64", "darwin_arm64"],
    providers: [
      {
        provider: "registry.terraform.io/hashicorp/null",
        versions: [
          {
            version: "3.2.3",
            zh: ["zh:a", "zh:b"],
            h1: { linux_amd64: "h1:l", darwin_arm64: "h1:d" },
          },
        ],
      },
    ],
  };
  it("returns the h1: and zh: hashes of an allowed version", () => {
    expect(
      findHashes(lock, "registry.terraform.io/hashicorp/null", "3.2.3")?.sort(),
    ).toStrictEqual(["h1:d", "h1:l", "zh:a", "zh:b"]);
  });
  it("returns undefined for a version which isn't allowed", () => {
    expect(
      findHashes(lock, "registry.terraform.io/hashicorp/null", "3.2.2"),
    ).toBeUndefined();
    expect(
      findHashes(lock, "registry.opentofu.org/hashicorp/null", "3.2.3"),
    ).toBeUndefined();
  });
});

describe("compareVersions", () => {
  it("compares versions numerically", () => {
    expect(compareVersions("6.9.0", "6.13.0")).toBeLessThan(0);
    expect(compareVersions("6.13.0", "6.13.0")).toBe(0);
    expect(compareVersions("7.0.0", "6.13.0")).toBeGreaterThan(0);
  });
});
