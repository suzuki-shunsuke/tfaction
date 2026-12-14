import { describe, it, expect } from "vitest";
import { formatErrors, maxErrorsLength } from "./comment";

describe("formatErrors", () => {
  it("lists single line errors with HTML escaped", () => {
    expect(formatErrors(["a >= 1", "b <c>"])).toBe(
      "- a &gt;= 1\n\n- b &lt;c&gt;",
    );
  });

  it("puts a multi-line error in a collapsed code block without ANSI escape sequences", () => {
    const error =
      "terraform init failed\n\u001b[31m│\u001b[0m Error: Failed\n# not a heading";
    expect(formatErrors([error])).toBe(`<details>
<summary>terraform init failed</summary>

\`\`\`
terraform init failed
│ Error: Failed
# not a heading
\`\`\`

</details>`);
  });

  it("uses a code fence longer than the backticks in the error", () => {
    const got = formatErrors(["a\n````\nb"]);
    expect(got).toContain("\n`````\na\n````\nb\n`````\n");
  });

  it("truncates long errors and omits the rest", () => {
    const long = "x".repeat(maxErrorsLength + 10);
    const got = formatErrors([long, "next", "last"]);
    expect(got).toContain("The error is truncated. See the log of tfpal.");
    expect(got).toContain("2 more errors are omitted. See the log of tfpal.");
    expect(got.length).toBeLessThan(maxErrorsLength + 500);
  });

  it("returns an empty string without errors", () => {
    expect(formatErrors([])).toBe("");
  });
});
