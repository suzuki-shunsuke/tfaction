import stripAnsi from "strip-ansi";

/**
 * The maximum length of the errors in a comment.
 * GitHub rejects a comment longer than 65536 characters,
 * and the comment also has the errors in the metadata of github-comment.
 */
export const maxErrorsLength = 20000;

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The maximum length of the summary of a collapsed error */
const maxSummaryLength = 200;

const summarize = (line: string): string =>
  line.length > maxSummaryLength
    ? `${line.slice(0, maxSummaryLength)}...`
    : line;

/** Returns a code fence longer than any run of backticks in s */
const codeFence = (s: string): string => {
  const longest = Math.max(0, ...(s.match(/`+/g) ?? []).map((r) => r.length));
  return "`".repeat(Math.max(3, longest + 1));
};

/**
 * Formats the errors of tfpal as Markdown for a pull request comment.
 * A single line error is a list item.
 * A multi-line error, such as the output of terraform init, is put in a collapsed code block,
 * so that it isn't interpreted as Markdown.
 * ANSI escape sequences are removed, and the errors are truncated to maxErrorsLength characters.
 */
export const formatErrors = (errors: string[]): string => {
  let rest = maxErrorsLength;
  let omitted = 0;
  const blocks: string[] = [];
  for (const error of errors) {
    if (rest <= 0) {
      omitted++;
      continue;
    }
    let s = stripAnsi(error).trim();
    let truncated = false;
    if (s.length > rest) {
      s = s.slice(0, rest);
      truncated = true;
    }
    rest -= s.length;
    const lines = s.split("\n");
    if (lines.length === 1 && !truncated) {
      blocks.push(`- ${escapeHtml(s)}`);
      continue;
    }
    const fence = codeFence(s);
    blocks.push(`<details>
<summary>${escapeHtml(summarize(lines[0]))}</summary>

${fence}
${s}
${fence}
${truncated ? "\nThe error is truncated. See the log of tfpal.\n" : ""}
</details>`);
  }
  if (omitted > 0) {
    blocks.push(
      `${omitted} more error${omitted > 1 ? "s are" : " is"} omitted. See the log of tfpal.`,
    );
  }
  return blocks.join("\n\n");
};
