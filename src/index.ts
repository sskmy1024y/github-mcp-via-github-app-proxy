import { readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import {
  getAccessToken,
  type AppCredentials,
  type Target,
} from "./auth.js";

const APP_ID = required("GITHUB_APP_ID");
const PRIVATE_KEY = loadPrivateKey();
const TARGET = parseTarget();
const CLIENT_ID = process.env.GITHUB_CLIENT_ID;
const UPSTREAM_URL = process.env.UPSTREAM_URL ?? "https://api.github.com";
const PORT = Number(process.env.PORT ?? 3000);

const creds: AppCredentials = {
  appId: APP_ID,
  privateKey: PRIVATE_KEY,
};

const app = new Hono();

app.get("/healthz", (c) => c.text("ok"));

app.get("/token", async (c) => {
  try {
    const { token, expiresAt } = await getAccessToken(creds, TARGET);
    return c.json({
      token,
      expires_at: new Date(expiresAt).toISOString(),
    });
  } catch (err) {
    return c.json({ error: (err as Error).message }, 500);
  }
});

app.all("*", async (c) => {
  let token: string;
  try {
    ({ token } = await getAccessToken(creds, TARGET));
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502);
  }

  const incoming = new URL(c.req.url);
  const upstream = new URL(UPSTREAM_URL);
  const basePath = upstream.pathname.replace(/\/$/, "");
  const target = new URL(`${basePath}${incoming.pathname}${incoming.search}`, upstream);

  const headers = new Headers(c.req.raw.headers);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("Accept", headers.get("Accept") ?? "application/vnd.github+json");
  headers.set("X-GitHub-Api-Version", "2022-11-28");
  headers.delete("host");
  headers.delete("content-length");

  const init: RequestInit & { duplex?: "half" } = {
    method: c.req.method,
    headers,
    redirect: "manual",
  };
  if (!["GET", "HEAD"].includes(c.req.method)) {
    init.body = c.req.raw.body;
    init.duplex = "half";
  }

  const upstreamRes = await fetch(target, init);

  const responseHeaders = new Headers(upstreamRes.headers);
  responseHeaders.delete("content-encoding");
  responseHeaders.delete("transfer-encoding");

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    headers: responseHeaders,
  });
});

function required(key: string): string {
  const v = process.env[key];
  if (!v) {
    console.error(`Missing required env var: ${key}`);
    process.exit(1);
  }
  return v;
}

function loadPrivateKey(): string {
  const path = process.env.GITHUB_PRIVATE_KEY_PATH;
  if (path) {
    try {
      return readFileSync(path, "utf8");
    } catch (err) {
      console.error(
        `Failed to read GITHUB_PRIVATE_KEY_PATH=${path}: ${(err as Error).message}`,
      );
      process.exit(1);
    }
  }
  const inline = process.env.GITHUB_PRIVATE_KEY;
  if (!inline) {
    console.error(
      "Missing private key: set GITHUB_PRIVATE_KEY_PATH (recommended) or GITHUB_PRIVATE_KEY",
    );
    process.exit(1);
  }
  return inline.includes("\\n") ? inline.replace(/\\n/g, "\n") : inline;
}

function parseTarget(): Target {
  const id = process.env.GITHUB_INSTALLATION_ID;
  const repo = process.env.GITHUB_TARGET_REPO;
  const org = process.env.GITHUB_TARGET_ORG;
  const user = process.env.GITHUB_TARGET_USER;

  const provided = [id, repo, org, user].filter(Boolean).length;
  if (provided === 0) {
    console.error(
      "Specify exactly one of: GITHUB_TARGET_REPO ({owner}/{repo}), GITHUB_TARGET_ORG, GITHUB_TARGET_USER, or GITHUB_INSTALLATION_ID",
    );
    process.exit(1);
  }
  if (provided > 1) {
    console.error(
      "Multiple target env vars set; specify exactly one of GITHUB_TARGET_REPO, GITHUB_TARGET_ORG, GITHUB_TARGET_USER, GITHUB_INSTALLATION_ID",
    );
    process.exit(1);
  }

  if (id) return { kind: "installation", id };
  if (repo) {
    const match = /^([^/\s]+)\/([^/\s]+)$/.exec(repo);
    if (!match) {
      console.error(
        `GITHUB_TARGET_REPO must be in {owner}/{repo} format, got: ${repo}`,
      );
      process.exit(1);
    }
    return { kind: "repo", owner: match[1]!, repo: match[2]! };
  }
  if (org) return { kind: "org", name: org };
  return { kind: "user", name: user! };
}

function describeTarget(t: Target): string {
  switch (t.kind) {
    case "installation":
      return `installation_id=${t.id}`;
    case "repo":
      return `repo=${t.owner}/${t.repo}`;
    case "org":
      return `org=${t.name}`;
    case "user":
      return `user=${t.name}`;
  }
}

serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(
    `[github-mcp-via-github-app] listening on http://localhost:${info.port}`,
  );
  console.log(`  app_id: ${APP_ID}`);
  if (CLIENT_ID) console.log(`  client_id: ${CLIENT_ID}`);
  console.log(`  target: ${describeTarget(TARGET)}`);
  console.log(`  upstream: ${UPSTREAM_URL}`);
});
