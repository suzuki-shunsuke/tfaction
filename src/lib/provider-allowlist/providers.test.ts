import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";
import {
  isBuiltin,
  normalizeForOpenTofu,
  parseInitJson,
  parseProviders,
} from "./providers";

// Output of `terraform providers` and `tofu providers` (Terraform v1.17.3, OpenTofu v1.13.11)
const readTestdata = (name: string) =>
  fs.readFileSync(path.join(__dirname, "testdata", name), "utf8");

describe("parseProviders", () => {
  it("parses child modules, test files, and implicit providers (Terraform)", () => {
    expect(parseProviders(readTestdata("providers-tf.txt"))).toStrictEqual([
      {
        provider: "registry.terraform.io/hashicorp/null",
        constraint: "3.2.3",
        source: "root",
      },
      {
        provider: "registry.terraform.io/hashicorp/random",
        constraint: "",
        source: "root",
      },
      {
        provider: "registry.terraform.io/hashicorp/time",
        constraint: "~> 0.12",
        source: "test.tests.a.run.setup",
      },
      {
        provider: "registry.terraform.io/hashicorp/null",
        constraint: ">= 3.0.0",
        source: "test.tests.a.run.setup",
      },
      {
        provider: "registry.terraform.io/hashicorp/null",
        constraint: ">= 3.0.0",
        source: "module.m",
      },
      {
        provider: "registry.terraform.io/hashicorp/time",
        constraint: "~> 0.12",
        source: "module.m",
      },
    ]);
  });

  it("parses the output of OpenTofu", () => {
    const requirements = parseProviders(readTestdata("providers-tofu.txt"));
    expect(requirements).toContainEqual({
      provider: "registry.opentofu.org/hashicorp/null",
      constraint: "3.2.3",
      source: "root",
    });
    expect(requirements).toContainEqual({
      provider: "registry.opentofu.org/hashicorp/time",
      constraint: "~> 0.12",
      source: "test.tests.a.run.setup",
    });
    expect(requirements).toHaveLength(6);
  });

  it.each([
    ["Terraform", "providers-state-tf.txt", "registry.terraform.io"],
    ["OpenTofu", "providers-state-tofu.txt", "registry.opentofu.org"],
  ])(
    "parses the state section and builtin providers (%s)",
    (_name, file, host) => {
      expect(parseProviders(readTestdata(file))).toStrictEqual([
        {
          provider: `${host}/hashicorp/null`,
          constraint: "3.2.3",
          source: "root",
        },
        {
          provider: "terraform.io/builtin/terraform",
          constraint: "",
          source: "root",
        },
        {
          provider: `${host}/hashicorp/random`,
          constraint: "",
          source: "state",
        },
      ]);
    },
  );

  it("ignores ANSI escape sequences", () => {
    expect(
      parseProviders(
        "\u001b[1mProviders required by configuration:\u001b[0m\n.\n└── provider[registry.terraform.io/hashicorp/null] 3.2.3\n",
      ),
    ).toStrictEqual([
      {
        provider: "registry.terraform.io/hashicorp/null",
        constraint: "3.2.3",
        source: "root",
      },
    ]);
  });
});

describe("isBuiltin", () => {
  it("detects builtin providers", () => {
    expect(isBuiltin("terraform.io/builtin/terraform")).toBe(true);
    expect(isBuiltin("registry.terraform.io/hashicorp/null")).toBe(false);
  });
});

describe("normalizeForOpenTofu", () => {
  it("converts registry.terraform.io addresses in the state", () => {
    expect(
      normalizeForOpenTofu([
        {
          provider: "registry.opentofu.org/hashicorp/null",
          constraint: "3.2.3",
          source: "root",
        },
        {
          provider: "registry.terraform.io/integrations/github",
          constraint: "",
          source: "state",
        },
        {
          provider: "registry.terraform.io/hashicorp/null",
          constraint: "3.2.3",
          source: "root",
        },
        {
          provider: "example.com/foo/bar",
          constraint: "",
          source: "state",
        },
      ]),
    ).toStrictEqual([
      {
        provider: "registry.opentofu.org/hashicorp/null",
        constraint: "3.2.3",
        source: "root",
      },
      {
        provider: "registry.opentofu.org/integrations/github",
        constraint: "",
        source: "state",
      },
      {
        provider: "registry.terraform.io/hashicorp/null",
        constraint: "3.2.3",
        source: "root",
      },
      {
        provider: "example.com/foo/bar",
        constraint: "",
        source: "state",
      },
    ]);
  });
});

describe("normalizeForOpenTofu (references)", () => {
  const requirements = [
    {
      provider: "registry.terraform.io/hashicorp/null",
      constraint: "3.2.3",
      source: "root",
    },
    {
      provider: "registry.terraform.io/hashicorp/null",
      constraint: "",
      source: "state",
    },
  ];
  it("keeps state addresses referenced by the configuration", () => {
    expect(normalizeForOpenTofu(requirements)).toStrictEqual(requirements);
  });
  it("keeps all addresses if the translation is disabled", () => {
    const stateOnly = [requirements[1]];
    expect(normalizeForOpenTofu(stateOnly, true)).toStrictEqual(stateOnly);
  });
});

describe("parseInitJson", () => {
  it("parses the providers required by the configuration (Terraform v1.15.6)", () => {
    expect(parseInitJson(readTestdata("init-json-tf115.txt"))).toStrictEqual([
      {
        provider: "registry.terraform.io/hashicorp/time",
        constraint: "",
        source: "configuration",
      },
      {
        provider: "registry.terraform.io/hashicorp/google",
        constraint: "~> 7.0",
        source: "configuration",
      },
      {
        provider: "registry.terraform.io/hashicorp/random",
        constraint: "",
        source: "configuration",
      },
      {
        provider: "registry.terraform.io/hashicorp/null",
        constraint: ">= 3.1.0, ~> 3.2",
        source: "configuration",
      },
    ]);
  });

  it("keeps the hostname of providers in other registries and ignores other lines", () => {
    expect(
      parseInitJson(
        [
          "not json",
          "{invalid",
          JSON.stringify({ "@message": 1 }),
          JSON.stringify({
            "@message":
              'Finding matching versions for provider: example.com/foo/bar, version_constraint: "1.0.0"',
          }),
          JSON.stringify({
            "@message": "example.com/foo/baz: Finding latest version...",
          }),
        ].join("\n"),
      ),
    ).toStrictEqual([
      {
        provider: "example.com/foo/bar",
        constraint: "1.0.0",
        source: "configuration",
      },
      {
        provider: "example.com/foo/baz",
        constraint: "",
        source: "configuration",
      },
    ]);
  });
});
