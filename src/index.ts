import { readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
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
const UPSTREAM_URL = process.env.UPSTREAM_URL ?? "https://api.githubcopilot.com/mcp/";
const HOST = process.env.HOST ?? "127.0.0.1";
const PORT = Number(process.env.PORT ?? 3000);
const API_KEY = process.env.API_KEY;
const API_KEY_HEADER = (process.env.API_KEY_HEADER ?? "x-api-key").toLowerCase();

const creds: AppCredentials = {
  appId: APP_ID,
  privateKey: PRIVATE_KEY,
};

const app = new Hono();

app.get("/healthz", (c) => c.text("ok"));

if (API_KEY) {
  const expected = Buffer.from(API_KEY);
  app.use("*", async (c, next) => {
    if (c.req.path === "/healthz") return next();
    const provided = c.req.header(API_KEY_HEADER);
    if (!provided) return c.json({ error: "missing api key" }, 401);
    const got = Buffer.from(provided);
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
      return c.json({ error: "invalid api key" }, 401);
    }
    return next();
  });
}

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
  headers.delete("host");
  headers.delete("content-length");
  if (API_KEY) headers.delete(API_KEY_HEADER);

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

serve({ fetch: app.fetch, hostname: HOST, port: PORT }, (info) => {
  console.log(
    `[github-mcp-via-github-app] listening on http://${info.address}:${info.port}`,
  );
  console.log(`  app_id: ${APP_ID}`);
  if (CLIENT_ID) console.log(`  client_id: ${CLIENT_ID}`);
  console.log(`  target: ${describeTarget(TARGET)}`);
  console.log(`  upstream: ${UPSTREAM_URL}`);
  console.log(
    `  auth: ${API_KEY ? `required (${API_KEY_HEADER} header)` : "disabled"}`,
  );
  if (!API_KEY && HOST !== "127.0.0.1" && HOST !== "localhost") {
    console.warn(
      `  WARNING: bound to ${HOST} without API_KEY — anyone reaching this port can use your GitHub App token`,
    );
  }
});
