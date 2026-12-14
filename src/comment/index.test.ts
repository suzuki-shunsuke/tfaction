import { describe, it, expect, vi } from "vitest";
import { buildCommentBody } from "./index";

vi.mock("@actions/github", () => ({
  context: { job: "plan", sha: "abc" },
}));

describe("buildCommentBody", () => {
  it("escapes > in the metadata so that --> in variables doesn't end the HTML comment", () => {
    const body = buildCommentBody("hello", "key", { errors: "a --> b" });
    const m = body.match(/^hello\n<!-- github-comment: (.*) -->\n$/);
    expect(m).not.toBeNull();
    expect(m![1]).not.toContain(">");
    expect(JSON.parse(m![1])).toStrictEqual({
      JobName: "plan",
      SHA1: "abc",
      TemplateKey: "key",
      Vars: { errors: "a --> b" },
    });
  });
});
