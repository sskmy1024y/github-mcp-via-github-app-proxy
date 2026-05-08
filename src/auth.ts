import jwt from "jsonwebtoken";

export interface AppCredentials {
  readonly appId: string;
  readonly privateKey: string;
}

export type Target =
  | { readonly kind: "installation"; readonly id: string }
  | { readonly kind: "repo"; readonly owner: string; readonly repo: string }
  | { readonly kind: "org"; readonly name: string }
  | { readonly kind: "user"; readonly name: string };

export interface AccessToken {
  readonly token: string;
  readonly expiresAt: number;
}

const GITHUB_API = "https://api.github.com";
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const USER_AGENT = "github-mcp-via-github-app";

let installationIdCache: string | null = null;
let installationIdInflight: Promise<string> | null = null;
let tokenCache: AccessToken | null = null;
let tokenInflight: Promise<AccessToken> | null = null;

function signAppJwt({ appId, privateKey }: AppCredentials): string {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign(
    { iat: now - 60, exp: now + 600, iss: appId },
    privateKey,
    { algorithm: "RS256" },
  );
}

async function appApi<T>(
  creds: AppCredentials,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetch(`${GITHUB_API}${path}`, {
    ...init,
    headers: {
      ...init.headers,
      Authorization: `Bearer ${signAppJwt(creds)}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": USER_AGENT,
    },
  });
  if (!res.ok) {
    throw new Error(
      `GitHub App API ${init.method ?? "GET"} ${path} failed: ${res.status} ${res.statusText} ${await res.text()}`,
    );
  }
  return (await res.json()) as T;
}

function installationLookupPath(target: Target): string {
  switch (target.kind) {
    case "repo":
      return `/repos/${target.owner}/${target.repo}/installation`;
    case "org":
      return `/orgs/${target.name}/installation`;
    case "user":
      return `/users/${target.name}/installation`;
    case "installation":
      throw new Error("installation kind does not require lookup");
  }
}

async function resolveInstallationId(
  creds: AppCredentials,
  target: Target,
): Promise<string> {
  if (target.kind === "installation") return target.id;
  if (installationIdCache) return installationIdCache;
  if (installationIdInflight) return installationIdInflight;

  installationIdInflight = (async () => {
    try {
      const data = await appApi<{ id: number }>(
        creds,
        installationLookupPath(target),
      );
      const id = String(data.id);
      installationIdCache = id;
      return id;
    } finally {
      installationIdInflight = null;
    }
  })();

  return installationIdInflight;
}

async function fetchInstallationToken(
  creds: AppCredentials,
  installationId: string,
): Promise<AccessToken> {
  const data = await appApi<{ token: string; expires_at: string }>(
    creds,
    `/app/installations/${installationId}/access_tokens`,
    { method: "POST" },
  );
  return {
    token: data.token,
    expiresAt: new Date(data.expires_at).getTime(),
  };
}

export async function getAccessToken(
  creds: AppCredentials,
  target: Target,
): Promise<AccessToken> {
  const now = Date.now();
  if (tokenCache && tokenCache.expiresAt - now > REFRESH_MARGIN_MS) {
    return tokenCache;
  }
  if (tokenInflight) return tokenInflight;

  tokenInflight = (async () => {
    try {
      const installationId = await resolveInstallationId(creds, target);
      const fresh = await fetchInstallationToken(creds, installationId);
      tokenCache = fresh;
      return fresh;
    } finally {
      tokenInflight = null;
    }
  })();

  return tokenInflight;
}

export function clearCache(): void {
  installationIdCache = null;
  tokenCache = null;
}
