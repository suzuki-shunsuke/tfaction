import { z } from "zod";
import type * as aqua from "../aqua";
import { aquaConfig } from "./index";

/**
 * The JSON output of tfpal (`--output json`).
 * Unknown fields are allowed because tfpal may add fields in a compatible change.
 */
const Result = z.object({
  errors: z.string().array().optional(),
  directories: z
    .object({
      dir: z.string().optional(),
      lock_file: z.string().optional(),
      updated: z.boolean().optional(),
      errors: z.string().array().optional(),
    })
    .array()
    .optional(),
  lock_file: z.string().optional(),
  updated: z.boolean().optional(),
});
export type Result = z.infer<typeof Result>;

/** tfpal exits with this code if it created or updated files without other errors */
export const exitCodeUpdated = 3;

export type ExecResult = {
  exitCode: number;
  /** undefined if tfpal didn't output JSON or it couldn't be parsed */
  result: Result | undefined;
};

export const parseResult = (stdout: string): Result | undefined => {
  try {
    const parsed = Result.safeParse(JSON.parse(stdout));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Builds the arguments to run tfpal by aqua with the configuration bundled with tfaction.
 * `-c` takes precedence over the environment variable AQUA_CONFIG and isn't passed to child processes,
 * so tfpal is the version pinned by tfaction, while terraform run by tfpal is resolved as usual.
 * This holds only while the bundled configuration has tfpal:
 * otherwise aqua falls back to the other configuration files and PATH.
 */
export const buildArgs = (args: string[]): string[] => [
  "-c",
  aquaConfig,
  "exec",
  "--",
  "tfpal",
  ...args,
  "--output",
  "json",
];

export type ExecOptions = {
  cwd: string;
  secretEnvs?: Record<string, string>;
  group: string;
};

/** Runs tfpal. It doesn't throw an error even if tfpal fails */
export const exec = async (
  executor: aqua.Executor,
  args: string[],
  options: ExecOptions,
): Promise<ExecResult> => {
  const out = await executor.getExecOutput("aqua", buildArgs(args), {
    cwd: options.cwd,
    ignoreReturnCode: true,
    secretEnvs: options.secretEnvs,
    group: options.group,
  });
  return { exitCode: out.exitCode, result: parseResult(out.stdout) };
};

/**
 * Lists the errors in the JSON output of tfpal.
 * Returns an empty array if tfpal didn't output JSON.
 */
export const listErrors = (r: ExecResult): string[] => [
  ...(r.result?.errors ?? []),
  ...(r.result?.directories ?? []).flatMap((d) =>
    // terraform-init runs tfpal in the root module, where dir is "."
    (d.errors ?? []).map((e) =>
      d.dir && d.dir !== "." ? `${d.dir}: ${e}` : e,
    ),
  ),
];

/** Formats the errors of tfpal for an error message */
export const formatErrors = (r: ExecResult): string => {
  if (r.result === undefined) {
    return `tfpal failed with exit code ${r.exitCode} without the JSON output. See the log of tfpal`;
  }
  const errors = listErrors(r);
  if (errors.length === 0) {
    return `tfpal failed with exit code ${r.exitCode}. See the log of tfpal`;
  }
  return `tfpal failed with exit code ${r.exitCode}:\n${errors.map((e) => `- ${e}`).join("\n")}`;
};
