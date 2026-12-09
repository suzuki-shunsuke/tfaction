import type * as github from "@actions/github";

type Octokit = ReturnType<typeof github.getOctokit>;

export type LockFileLocation = {
  repoOwner: string;
  repoName: string;
  /** Empty means the default branch of the repository */
  ref: string;
  path: string;
};

/**
 * Gets the content of the central provider allowlist lock file with the GitHub API.
 * The raw media type is used so that files over 1 MB can be got.
 */
export const fetchLockFile = async (
  octokit: Octokit,
  location: LockFileLocation,
): Promise<string> => {
  const name = `${location.repoOwner}/${location.repoName}/${location.path}`;
  let ref = location.ref;
  try {
    if (ref === "") {
      const { data } = await octokit.rest.repos.get({
        owner: location.repoOwner,
        repo: location.repoName,
      });
      ref = data.default_branch;
    }
    const { data } = await octokit.rest.repos.getContent({
      owner: location.repoOwner,
      repo: location.repoName,
      path: location.path,
      ref,
      mediaType: { format: "raw" },
    });
    if (typeof data !== "string") {
      throw new Error("the path isn't a file");
    }
    return data;
  } catch (error) {
    throw new Error(
      `failed to get the provider allowlist lock file ${name}${ref ? ` (ref: ${ref})` : ""}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
};
