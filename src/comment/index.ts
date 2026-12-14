import * as fs from "fs";
import * as path from "path";
import * as core from "@actions/core";
import * as github from "@actions/github";
import Handlebars from "handlebars";

import * as lib from "../lib";
import { loadYaml } from "../lib/yaml";

export type Inputs = {
  octokit: ReturnType<typeof github.getOctokit>;
  prNumber: number;
  templateKey: string;
  vars: Record<string, string | string[]>;
};

type Metadata = {
  JobName: string;
  SHA1: string;
  TemplateKey: string;
  Vars: Record<string, string | string[]>;
};

export type ExecTemplateEntry = {
  when: string;
  template: string;
};

export type CommentConfig = {
  post: Record<string, { template: string }>;
  exec: Record<string, ExecTemplateEntry[]>;
};

export const loadConfig = (): CommentConfig => {
  const configPath = path.join(lib.GitHubActionPath, "install", "comment.yaml");
  const content = fs.readFileSync(configPath, "utf8");
  return loadYaml(content) as CommentConfig;
};

const block = "```";

export const registerHelpers = () => {
  Handlebars.registerHelper("link", () => {
    return `[Build link](${github.context.serverUrl}/${github.context.repo.owner}/${github.context.repo.repo}/actions/runs/${github.context.runId})`;
  });

  Handlebars.registerHelper(
    "join_command",
    function (this: { JoinCommand?: string }) {
      return new Handlebars.SafeString(`
${block}
${this.JoinCommand ?? ""}
${block}
`);
    },
  );

  Handlebars.registerHelper(
    "hidden_combined_output",
    function (this: { CombinedOutput?: string }) {
      return new Handlebars.SafeString(`
<details>

${block}
${this.CombinedOutput ?? ""}
${block}

</details>
`);
    },
  );

  Handlebars.registerHelper("status", function (this: { ExitCode?: number }) {
    return new Handlebars.SafeString(
      this.ExitCode === 0 ? ":white_check_mark:" : ":x:",
    );
  });
};

export const buildCommentBody = (
  message: string,
  templateKey: string,
  vars: Record<string, string | string[]>,
): string => {
  const metadata: Metadata = {
    JobName: github.context.job,
    SHA1: github.context.sha,
    TemplateKey: templateKey,
    Vars: vars,
  };

  // Escape ">" so that "-->" in the variables doesn't end the HTML comment.
  // The JSON is still valid.
  return `${message}
<!-- github-comment: ${JSON.stringify(metadata).replace(/>/g, "\\u003e")} -->
`;
};

export const postComment = async (
  octokit: ReturnType<typeof github.getOctokit>,
  prNumber: number,
  message: string,
  templateKey: string,
  vars: Record<string, string | string[]>,
  org?: string,
  repo?: string,
): Promise<void> => {
  core.summary.addRaw(message).addEOL();
  await core.summary.write();

  const body = buildCommentBody(message, templateKey, vars);
  await octokit.rest.issues.createComment({
    owner: org ?? github.context.repo.owner,
    repo: repo ?? github.context.repo.repo,
    issue_number: prNumber,
    body,
  });
};

export const post = async (inputs: Inputs): Promise<void> => {
  const config = loadConfig();
  registerHelpers();

  const templateConfig = config.post[inputs.templateKey];
  if (!templateConfig) {
    throw new Error(`Template not found: ${inputs.templateKey}`);
  }

  const template = Handlebars.compile(templateConfig.template);
  const message = template({ Vars: inputs.vars });

  await postComment(
    inputs.octokit,
    inputs.prNumber,
    message,
    inputs.templateKey,
    inputs.vars,
  );
};
