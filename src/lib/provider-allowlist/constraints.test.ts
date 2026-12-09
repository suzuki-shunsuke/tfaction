import { describe, it, expect } from "vitest";
import { constraintsString, parseConstraints, satisfies } from "./constraints";

describe("satisfies", () => {
  it.each([
    ["3.2.3", "", true],
    ["3.2.3", "3.2.3", true],
    ["3.2.3", "= 3.2.3", true],
    ["3.2.3", "=3.2.3", true],
    ["3.2.4", "3.2.3", false],
    ["3.2.3", "!= 3.2.3", false],
    ["3.2.4", "!= 3.2.3", true],
    ["3.2.3", ">= 3.0", true],
    ["2.9.9", ">= 3.0", false],
    ["3.0.0", "> 3.0.0", false],
    ["3.0.1", "> 3.0.0", true],
    ["3.9.9", "< 4", true],
    ["4.0.0", "< 4", false],
    ["4.0.0", "<= 4.0.0", true],
    // ~> with two parts allows the minor version to increase
    ["3.2.0", "~> 3.2", true],
    ["3.9.0", "~> 3.2", true],
    ["4.0.0", "~> 3.2", false],
    ["3.1.9", "~> 3.2", false],
    // ~> with three parts allows only the patch version to increase
    ["3.2.9", "~> 3.2.1", true],
    ["3.3.0", "~> 3.2.1", false],
    ["3.2.0", "~> 3.2.1", false],
    // ~> with one part is the same as ~> X.0
    ["3.9.0", "~> 3", true],
    ["4.0.0", "~> 3", false],
    // omitted parts of = and != are zero, as Terraform does
    ["3.0.0", "= 3", true],
    ["3.5.1", "= 3", false],
    ["3.2.5", "!= 3.2", true],
    ["3.2.0", "!= 3.2", false],
    ["3.3.2", ">= 3.0.0, ~> 3.2, != 3.2.2", true],
    ["3.2.2", ">= 3.0.0, ~> 3.2, != 3.2.2", false],
    // a release doesn't equal a prerelease
    ["1.0.0", "1.0.0-beta1", false],
    ["1.0.0", "> 1.0.0-beta1", true],
  ])("%s satisfies %s: %s", (version, constraint, expected) => {
    expect(satisfies(version, parseConstraints(constraint))).toBe(expected);
  });

  it("rejects an invalid constraint", () => {
    expect(() => parseConstraints(">= foo")).toThrow(
      "invalid version constraint",
    );
    expect(() => parseConstraints("3.6.0+abc")).toThrow(
      "build metadata isn't supported",
    );
  });
});

describe("constraintsString", () => {
  it.each([
    // the same as Terraform v1.17.3 and OpenTofu v1.13.11 write in .terraform.lock.hcl
    [["~> 3.2, != 3.2.2", ">= 3.0.0"], ">= 3.0.0, ~> 3.2, != 3.2.2"],
    [["= 3.2.3"], "3.2.3"],
    [["3.2.3", "3.2.3"], "3.2.3"],
    [[">= 3.0", ">= 3.0.0"], ">= 3.0.0"],
    [["~> 3"], "~> 3.0"],
    [["~> 3.2.0"], "~> 3.2.0"],
    [["< 4.0.0", "> 3.0.0", "3.5.0"], "> 3.0.0, 3.5.0, < 4.0.0"],
    [
      [">= 3.2.0", "~> 3.2.0", "~> 3.2", "<= 3.2.0", "3.2.0"],
      ">= 3.2.0, 3.2.0, ~> 3.2.0, ~> 3.2, <= 3.2.0",
    ],
    [[""], ""],
  ])("%j -> %s", (constraints, expected) => {
    expect(
      constraintsString(constraints.flatMap((c) => parseConstraints(c))),
    ).toBe(expected);
  });
});
