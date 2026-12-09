import * as semver from "semver";

/**
 * Terraform's version constraints (Ruby-style), e.g. ">= 3.0.0, ~> 3.2, != 3.2.2".
 * https://developer.hashicorp.com/terraform/language/expressions/version-constraints
 */

type Operator = "=" | "!=" | ">" | ">=" | "<" | "<=" | "~>patch" | "~>minor";

type Term = {
  operator: Operator;
  major: number;
  /** undefined if omitted, e.g. "= 3" */
  minor?: number;
  patch?: number;
  prerelease: string;
};

const termPattern =
  /^(>=|<=|!=|~>|>|<|=)?\s*v?([0-9]+)(?:\.([0-9]+))?(?:\.([0-9]+))?(?:-([0-9A-Za-z.-]+))?$/;

const parseTerm = (raw: string): Term => {
  const m = termPattern.exec(raw.trim());
  if (!m) {
    throw new Error(
      `invalid version constraint: ${raw}${raw.includes("+") ? " (build metadata isn't supported)" : ""}`,
    );
  }
  const op = m[1] ?? "=";
  const minor = m[3] === undefined ? undefined : Number(m[3]);
  const patch = m[4] === undefined ? undefined : Number(m[4]);
  return {
    operator:
      op === "~>"
        ? patch === undefined
          ? "~>minor"
          : "~>patch"
        : (op as Operator),
    major: Number(m[2]),
    minor,
    patch,
    prerelease: m[5] ?? "",
  };
};

/** Parses a constraint string. An empty string means no constraint. */
export const parseConstraints = (constraint: string): Term[] =>
  constraint
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map(parseTerm);

const boundary = (t: Term): string =>
  `${t.major}.${t.minor ?? 0}.${t.patch ?? 0}${t.prerelease ? `-${t.prerelease}` : ""}`;

const matchesTerm = (version: string, t: Term): boolean => {
  const b = boundary(t);
  switch (t.operator) {
    case "=":
    case "!=": {
      const v = semver.parse(version);
      const equal =
        v !== null &&
        v.major === t.major &&
        // omitted parts are zero, as Terraform does
        v.minor === (t.minor ?? 0) &&
        v.patch === (t.patch ?? 0) &&
        v.prerelease.join(".") === t.prerelease;
      return t.operator === "=" ? equal : !equal;
    }
    case ">":
      return semver.gt(version, b);
    case ">=":
      return semver.gte(version, b);
    case "<":
      return semver.lt(version, b);
    case "<=":
      return semver.lte(version, b);
    case "~>patch":
      return (
        semver.gte(version, b) &&
        semver.lt(version, `${t.major}.${(t.minor ?? 0) + 1}.0`)
      );
    case "~>minor":
      return semver.gte(version, b) && semver.lt(version, `${t.major + 1}.0.0`);
  }
};

/** Returns true if the version satisfies all terms. */
export const satisfies = (version: string, terms: Term[]): boolean =>
  terms.every((t) => matchesTerm(version, t));

const operatorPriority: Record<Operator, number> = {
  ">": 1,
  ">=": 2,
  "=": 3,
  "~>patch": 4,
  "~>minor": 5,
  "<=": 6,
  "<": 7,
  "!=": 8,
};

const operatorPrefix: Record<Operator, string> = {
  ">": "> ",
  ">=": ">= ",
  "=": "",
  "~>patch": "~> ",
  "~>minor": "~> ",
  "<=": "<= ",
  "<": "< ",
  "!=": "!= ",
};

const formatTerm = (t: Term): string => {
  const version =
    t.operator === "~>minor"
      ? `${t.major}.${t.minor ?? 0}${t.prerelease ? `-${t.prerelease}` : ""}`
      : boundary(t);
  return operatorPrefix[t.operator] + version;
};

/**
 * Returns the canonical string of the terms in the same way as Terraform writes
 * `constraints` in .terraform.lock.hcl: omitted version parts are filled with zero,
 * duplicates are removed, and the terms are sorted by the boundary and the operator.
 * https://github.com/hashicorp/terraform/blob/v1.14.0/internal/getproviders/providerreqs/version.go
 */
export const constraintsString = (terms: Term[]): string => {
  const unique = new Map<string, Term>();
  for (const t of terms) {
    const normalized: Term = {
      operator: t.operator,
      major: t.major,
      minor: t.minor ?? 0,
      patch: t.patch ?? 0,
      prerelease: t.prerelease,
    };
    unique.set(`${normalized.operator} ${boundary(normalized)}`, normalized);
  }
  return [...unique.values()]
    .sort((a, b) => {
      const c = semver.compare(boundary(a), boundary(b));
      return c !== 0
        ? c
        : operatorPriority[a.operator] - operatorPriority[b.operator];
    })
    .map(formatTerm)
    .join(", ");
};
