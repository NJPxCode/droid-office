import { homedir } from 'node:os';
import { gh } from './github.js';
export const ANDROID_RELEASE_REPO = 'nikships/droid-office';
export type GhRunner = (args: string[]) => Promise<string>;
export const ghRunner: GhRunner = (args) => gh(args, homedir(), 20_000);
export type GitHubRelease = { tag_name: string; draft: boolean; prerelease: boolean; assets: { name: string; browser_download_url: string; size: number; digest: string | null; state: string }[] };
const RELEASE_JQ = '{tag_name, draft, prerelease, assets: [.assets[] | {name, browser_download_url, size, digest, state}]}';
export async function latestGitHubRelease(repo: string, run: GhRunner = ghRunner): Promise<GitHubRelease> {
  const out = await run(['api', `repos/${repo}/releases/latest`, '--jq', RELEASE_JQ]);
  let release: unknown;
  try {
    release = JSON.parse(out);
  } catch {
    release = undefined;
  }
  if (!release || typeof release !== 'object' || Array.isArray(release)) throw new Error(`gh answered something other than ${repo}'s latest release`);
  return release as GitHubRelease;
}
export function cachedLatestRelease(repo: string, run: GhRunner = ghRunner, now: () => number = Date.now, ttlMs = 60_000) {
  let kept: { at: number; release: GitHubRelease } | undefined;
  let inflight: Promise<GitHubRelease> | undefined;
  return (): Promise<GitHubRelease> => {
    if (kept && now() - kept.at < ttlMs) return Promise.resolve(kept.release);
    return (
      (inflight ??= latestGitHubRelease(repo, run)
        .then((release) => ((kept = { at: now(), release }), release))
        .finally(() => void (inflight = undefined))),
      inflight
    );
  };
}
