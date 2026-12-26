import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { setTimeout } from "node:timers/promises";
import {
  maxGitHubTeams, type GitHubCoverage, type GitHubPreferences, type GitHubResult, type GitHubReview,
  type GitHubSettings,
} from "../shared/contracts/briefing.ts";

const githubApi = "https://api.github.com";
const parallelRepositoryReads = 4;
const renewalBufferMs = 60_000;
const loginPattern = /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i;
const namePattern = /^[a-z\d_.-]{1,100}$/i;

type Failure = NonNullable<GitHubCoverage["reason"]>;
type Installation = { id?: number; account?: { login?: string; type?: string } };
type InstallationRepositories = { repositories?: { full_name?: string }[] };
type Token = { value: string; expiresAt: number };
type Pull = {
  number?: number;
  title?: string;
  updated_at?: string;
  requested_reviewers?: { login?: string }[] | null;
  requested_teams?: { slug?: string; organization?: { login?: string } }[] | null;
};

export const defaultGitHubPreferences: GitHubPreferences = { login: "", teams: [] };

export type GitHubCredentials = { appId: string; privateKeyPath: string };

class GitHubFailure extends Error {
  readonly reason: Failure;
  constructor(reason: Failure) {
    super("GitHub briefing request failed");
    this.reason = reason;
  }
}

function validSlug(value: string) {
  const [owner, name, ...rest] = value.split("/");
  return !rest.length && !!owner && !!name && loginPattern.test(owner) && namePattern.test(name) && name !== "." && name !== "..";
}

export function validGitHubPreferences({ login, teams }: GitHubPreferences) {
  return (login === "" || loginPattern.test(login)) && teams.length <= maxGitHubTeams &&
    teams.every(validSlug) && new Set(teams.map((team) => team.toLowerCase())).size === teams.length;
}

function nextPage(response: Response) {
  return /\brel="next"/.test(response.headers.get("link") ?? "");
}

function failure(error: unknown, signal: AbortSignal): Failure {
  return signal.aborted ? "timeout" : error instanceof GitHubFailure ? error.reason : "unavailable";
}

function appJwt(appId: string, key: KeyObject) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const data = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: appId, iat: now - 60, exp: now + 540 })}`;
  return `${data}.${sign("RSA-SHA256", Buffer.from(data), key).toString("base64url")}`;
}

function retryDelay(response: Response) {
  const retryAfter = response.headers.get("retry-after");
  const reset = response.headers.get("x-ratelimit-reset");
  const limited = response.status === 429 ||
    (response.status === 403 && (response.headers.get("x-ratelimit-remaining") === "0" || retryAfter !== null));
  if (!limited && response.status < 500) return;
  if (retryAfter !== null && /^\d+$/.test(retryAfter)) return Number(retryAfter) * 1000;
  if (limited && reset && /^\d+$/.test(reset)) return Math.max(0, Number(reset) * 1000 - Date.now());
  return limited ? 60_000 : 300;
}

async function responseFailure(response: Response, lookup = false): Promise<never> {
  const { status } = response;
  const limited = status < 500 && retryDelay(response) !== undefined;
  await response.body?.cancel().catch(() => {});
  throw new GitHubFailure(limited ? "rate_limited" : status === 401 ? "credentials"
    : lookup && status === 404 ? "installation" : status === 403 || status === 404 || status === 422 ? "permissions" : "unavailable");
}

function toReview(repository: string, item: Pull, login: string, teams: Set<string>): GitHubReview | undefined {
  if (typeof item.number !== "number" || !Number.isSafeInteger(item.number) || item.number <= 0) return;
  const direct = item.requested_reviewers?.some((reviewer) => reviewer.login?.toLowerCase() === login) ?? false;
  const owner = repository.split("/", 1)[0]!;
  const matchedTeams = (item.requested_teams ?? []).flatMap(({ slug, organization }) => {
    const team = slug && `${organization?.login ?? owner}/${slug}`.toLowerCase();
    return team && teams.has(team) ? [team] : [];
  });
  if (!direct && !matchedTeams.length) return;
  const date = typeof item.updated_at === "string" ? Date.parse(item.updated_at) : NaN;
  return {
    repository, number: item.number, direct, teams: [...new Set(matchedTeams)],
    title: typeof item.title === "string" && item.title.trim() ? item.title.trim().slice(0, 240) : "Pull request",
    url: `https://github.com/${repository}/pull/${item.number}`,
    updatedAt: Number.isFinite(date) ? new Date(date).toISOString() : undefined,
  };
}

export function openGitHub(credentials?: GitHubCredentials, fetchRequest = globalThis.fetch) {
  const appId = credentials?.appId ?? "";
  let key: KeyObject | undefined;
  if (/^\d+$/.test(appId) && credentials && isAbsolute(credentials.privateKeyPath)) {
    try {
      const loaded = createPrivateKey(readFileSync(credentials.privateKeyPath));
      if (loaded.asymmetricKeyType === "rsa") key = loaded;
    } catch {}
  }
  const credentialsStatus: GitHubSettings["credentials"] = key ? "configured" : credentials ? "invalid" : "missing";
  const close = new AbortController();

  async function request(path: string, token: string, signal: AbortSignal, body?: object) {
    const url = new URL(path, githubApi);
    if (url.origin !== githubApi) throw new Error("Unexpected GitHub API origin");
    const attempt = () => fetchRequest(url, {
      method: body ? "POST" : "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.any([close.signal, signal, AbortSignal.timeout(8_000)]),
    });
    const response = await attempt();
    const delay = retryDelay(response);
    if (delay === undefined || delay > 1500) return response;
    await response.body?.cancel();
    await setTimeout(delay, undefined, { signal });
    return attempt();
  }

  async function userInstallation(login: string, signal: AbortSignal) {
    if (!key) throw new GitHubFailure("credentials");
    const installation = await request(`/users/${login}/installation`, appJwt(appId, key), signal);
    if (!installation.ok) return responseFailure(installation, true);
    const { id, account } = await installation.json() as Installation;
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 ||
      account?.type !== "User" || account.login?.toLowerCase() !== login) throw new GitHubFailure("installation");
    return id;
  }

  async function mint(installation: number, signal: AbortSignal) {
    if (!key) throw new GitHubFailure("credentials");
    const response = await request(`/app/installations/${installation}/access_tokens`, appJwt(appId, key), signal, {
      permissions: { pull_requests: "read" },
    });
    if (!response.ok) return responseFailure(response);
    const { token, expires_at } = await response.json() as { token?: string; expires_at?: string };
    const expiresAt = expires_at ? Date.parse(expires_at) : NaN;
    if (typeof token !== "string" || !token || !(expiresAt > Date.now())) throw new GitHubFailure("credentials");
    return { value: token, expiresAt };
  }

  function forInstallation(installation: number, signal: AbortSignal) {
    let saved: Token | undefined;
    let pending: Promise<Token> | undefined;
    async function access(rejected?: string) {
      if (saved && saved.value !== rejected && saved.expiresAt > Date.now() + renewalBufferMs) return saved.value;
      pending ??= mint(installation, signal).then((token) => { saved = token; return token; })
        .finally(() => { pending = undefined; });
      return (await pending).value;
    }
    return async (path: string) => {
      const token = await access();
      const response = await request(path, token, signal);
      if (response.status !== 401) return response;
      await response.body?.cancel();
      return request(path, await access(token), signal);
    };
  }

  type InstallationGet = ReturnType<typeof forInstallation>;

  async function discover(get: InstallationGet, login: string, signal: AbortSignal) {
    const repositories = new Map<string, string>();
    let reason: Failure | undefined;
    try {
      for (let page = 1; ; page++) {
        signal.throwIfAborted();
        const response = await get(`/installation/repositories?per_page=100&page=${page}`);
        if (!response.ok) await responseFailure(response);
        const result = await response.json() as InstallationRepositories;
        if (!Array.isArray(result.repositories)) throw new GitHubFailure("unavailable");
        for (const { full_name: name } of result.repositories) {
          if (typeof name !== "string" || !validSlug(name)) continue;
          const normalized = name.toLowerCase();
          if (normalized.startsWith(`${login}/`)) repositories.set(normalized, name);
        }
        if (!nextPage(response)) break;
      }
    } catch (error) {
      reason = failure(error, signal);
    }
    return { repositories: [...repositories.values()], reason };
  }

  async function pulls(get: InstallationGet, repository: string, login: string, teams: Set<string>, signal: AbortSignal) {
    const coverage: GitHubCoverage = { repository, status: "unavailable" };
    const reviews = new Map<number, GitHubReview>();
    try {
      for (let page = 1; ; page++) {
        signal.throwIfAborted();
        const response = await get(`/repos/${repository}/pulls?state=open&sort=updated&direction=desc&per_page=100&page=${page}`);
        if (!response.ok) await responseFailure(response);
        const items = await response.json() as Pull[];
        if (!Array.isArray(items)) throw new GitHubFailure("unavailable");
        for (const item of items) {
          const review = toReview(repository, item, login, teams);
          if (review) reviews.set(review.number, review);
        }
        coverage.status = "incomplete";
        if (!nextPage(response)) {
          coverage.status = "available";
          break;
        }
      }
    } catch (error) {
      coverage.reason = failure(error, signal);
    }
    return { coverage, reviews: [...reviews.values()] };
  }

  return {
    status: credentialsStatus,
    async collect({ login, teams }: GitHubPreferences, signal: AbortSignal): Promise<GitHubResult> {
      if (credentialsStatus !== "configured" || !login) {
        return { status: "unavailable", reason: credentialsStatus === "invalid" ? "credentials" : "setup", coverage: [], reviews: [] };
      }
      const owner = login.toLowerCase();
      const memberships = new Set(teams.map((team) => team.toLowerCase()));
      const coverage: GitHubCoverage[] = [];
      const reviews: GitHubReview[] = [];
      try {
        const get = forInstallation(await userInstallation(owner, signal), signal);
        const { repositories, reason } = await discover(get, owner, signal);
        for (let index = 0; index < repositories.length; index += parallelRepositoryReads) {
          if (signal.aborted) {
            coverage.push(...repositories.slice(index).map((repository) =>
              ({ repository, status: "unavailable", reason: "timeout" }) satisfies GitHubCoverage));
            break;
          }
          const batch = repositories.slice(index, index + parallelRepositoryReads);
          for (const result of await Promise.all(batch.map((repo) => pulls(get, repo, owner, memberships, signal)))) {
            coverage.push(result.coverage);
            reviews.push(...result.reviews);
          }
        }
        const complete = !reason && coverage.every((repo) => repo.status === "available");
        const status = complete ? "available" : coverage.some((repo) => repo.status !== "unavailable") ? "partial" : "unavailable";
        reviews.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
        return { status, reason, coverage, reviews };
      } catch (error) {
        return { status: "unavailable", reason: failure(error, signal), coverage, reviews };
      }
    },
    close() {
      close.abort();
    },
  };
}
