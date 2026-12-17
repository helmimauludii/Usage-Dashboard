import { pathToFileURL } from "node:url";

export async function waitForPagesArtifact({ repository, runId, token, fetchImpl = fetch,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), attempts = 20 }) {
  if (!repository || !runId || !token) throw new Error("GitHub repository, run ID and token are required.");
  const url = `https://api.github.com/repos/${repository}/actions/runs/${runId}/artifacts?per_page=100`;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const response = await fetchImpl(url, {
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2026-03-10" },
      signal: AbortSignal.timeout(10000),
    });
    if (response.ok) {
      const data = await response.json();
      const artifact = data.artifacts?.find((item) => item.name === "github-pages" &&
        !item.expired && item.size_in_bytes > 0);
      if (artifact) return artifact.id;
    } else if (response.status < 500 && response.status !== 429) {
      throw new Error(`Cannot read Pages artifact metadata: HTTP ${response.status}.`);
    }
    if (attempt + 1 < attempts) await pause(3000);
  }
  throw new Error("Pages artifact is not available in GitHub metadata yet.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const id = await waitForPagesArtifact({ repository: process.env.GITHUB_REPOSITORY,
    runId: process.env.GITHUB_RUN_ID, token: process.env.GITHUB_TOKEN });
  console.log(`Pages artifact ready: ${id}`);
}
