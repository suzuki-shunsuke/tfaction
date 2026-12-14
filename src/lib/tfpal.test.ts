import { describe, it, expect, vi } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "node:url";
import * as tfpal from "./tfpal";
import { aquaConfig } from "./index";
import { loadYaml } from "./yaml";
import type * as aqua from "../aqua";

describe("buildArgs", () => {
  it("runs tfpal by aqua with the bundled configuration and JSON output", () => {
    expect(
      tfpal.buildArgs(["lock", "--check", "/tmp/lock.yaml"]),
    ).toStrictEqual([
      "-c",
      aquaConfig,
      "exec",
      "--",
      "tfpal",
      "lock",
      "--check",
      "/tmp/lock.yaml",
      "--output",
      "json",
    ]);
  });
});

describe("bundled aqua configuration", () => {
  // aqua falls back to the other configuration files and PATH if the bundled configuration doesn't have tfpal,
  // which would let a pull request choose the version of tfpal.
  it("has tfpal", () => {
    const dir = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "install",
      "aqua",
    );
    const files = [
      path.join(dir, "aqua.yaml"),
      ...fs
        .readdirSync(path.join(dir, "imports"))
        .map((f) => path.join(dir, "imports", f)),
    ];
    const names = files.flatMap((f) => {
      const cfg = loadYaml(fs.readFileSync(f, "utf8")) as {
        packages?: { name?: string }[];
      } | null;
      return (cfg?.packages ?? []).map((p) => p.name ?? "");
    });
    expect(names.some((n) => n.startsWith("suzuki-shunsuke/tfpal@"))).toBe(
      true,
    );
  });
});

describe("parseResult", () => {
  it("parses the JSON output and allows unknown fields", () => {
    expect(
      tfpal.parseResult(
        JSON.stringify({
          errors: [],
          directories: [{ dir: "foo", updated: true, errors: [], new: 1 }],
          new: "x",
        }),
      ),
    ).toStrictEqual({
      errors: [],
      directories: [{ dir: "foo", updated: true, errors: [] }],
    });
  });
  it("returns undefined for no JSON", () => {
    expect(tfpal.parseResult("")).toBeUndefined();
    expect(tfpal.parseResult("panic: foo")).toBeUndefined();
    expect(tfpal.parseResult(`{"errors": "x"}`)).toBeUndefined();
  });
});

describe("listErrors", () => {
  it("lists the top level errors and the errors of directories", () => {
    expect(
      tfpal.listErrors({
        exitCode: 1,
        result: {
          errors: ["a"],
          directories: [
            { dir: "foo", errors: ["b"] },
            { dir: ".", errors: ["c"] },
            { dir: "bar" },
          ],
        },
      }),
    ).toStrictEqual(["a", "foo: b", "c"]);
  });
  it("returns an empty array without JSON", () => {
    expect(tfpal.listErrors({ exitCode: 2, result: undefined })).toStrictEqual(
      [],
    );
  });
});

describe("formatErrors", () => {
  it("lists the top level errors and the errors of directories", () => {
    expect(
      tfpal.formatErrors({
        exitCode: 1,
        result: {
          errors: ["a"],
          directories: [
            { dir: "foo", errors: ["b"] },
            { dir: "bar", errors: [] },
          ],
        },
      }),
    ).toBe("tfpal failed with exit code 1:\n- a\n- foo: b");
  });
  it("doesn't prefix the errors of the current directory", () => {
    expect(
      tfpal.formatErrors({
        exitCode: 1,
        result: { errors: [], directories: [{ dir: ".", errors: ["b"] }] },
      }),
    ).toBe("tfpal failed with exit code 1:\n- b");
  });
  it("tells to see the log without JSON", () => {
    expect(tfpal.formatErrors({ exitCode: 2, result: undefined })).toBe(
      "tfpal failed with exit code 2 without the JSON output. See the log of tfpal",
    );
  });
  it("tells to see the log without errors", () => {
    expect(tfpal.formatErrors({ exitCode: 1, result: { errors: [] } })).toBe(
      "tfpal failed with exit code 1. See the log of tfpal",
    );
  });
});

describe("exec", () => {
  it("runs aqua without failing on a non-zero exit code", async () => {
    const getExecOutput = vi.fn(() =>
      Promise.resolve({ exitCode: 3, stdout: `{"errors":[]}`, stderr: "" }),
    );
    const executor = { getExecOutput } as unknown as aqua.Executor;
    const r = await tfpal.exec(executor, ["lock", "x"], {
      cwd: "/work",
      secretEnvs: { S: "s" },
      group: "g",
    });
    expect(r).toStrictEqual({ exitCode: 3, result: { errors: [] } });
    expect(getExecOutput).toHaveBeenCalledWith(
      "aqua",
      tfpal.buildArgs(["lock", "x"]),
      {
        cwd: "/work",
        ignoreReturnCode: true,
        secretEnvs: { S: "s" },
        group: "g",
      },
    );
  });
});
