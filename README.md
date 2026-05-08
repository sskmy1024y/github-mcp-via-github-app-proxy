# github-mcp-via-github-app-proxy

A tiny auth proxy that injects a **GitHub App Installation Access Token** into requests, so you can use the [GitHub Remote MCP server](https://github.com/github/github-mcp-server) (or the REST API) without a Personal Access Token.

## How it works

1. Sign a JWT with your App's private key
2. Resolve the installation ID from the configured target (repo / org / user)
3. Exchange the JWT for an installation access token (cached, auto-refreshed 5 min before expiry)
4. Forward incoming requests to `UPSTREAM_URL` with `Authorization: Bearer <token>`

Auth API calls always go to `api.github.com`. The proxy upstream is independent.

## Setup

```bash
npm install
cp .env.example .env
# edit .env (see below)
npm run dev
```

Requires Node.js `>=20.6.0`.

## Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `GITHUB_APP_ID` | yes | App ID (JWT `iss` claim) |
| `GITHUB_PRIVATE_KEY_PATH` | one of | Path to the `.pem` file (recommended) |
| `GITHUB_PRIVATE_KEY` | one of | Inline PEM (`\n` escapes accepted) |
| `GITHUB_TARGET_REPO` | one of | `{owner}/{repo}` |
| `GITHUB_TARGET_ORG` | one of | Organization name |
| `GITHUB_TARGET_USER` | one of | Username |
| `GITHUB_INSTALLATION_ID` | one of | Skip lookup, use this ID directly |
| `UPSTREAM_URL` | no | Default: `https://api.githubcopilot.com/mcp/` |
| `HOST` | no | Bind address. Default: `127.0.0.1`. Set `0.0.0.0` to expose on LAN |
| `PORT` | no | Default: `3000` |
| `API_KEY` | no | If set, requests must send this value in `x-api-key`. Required when `HOST` is non-loopback |
| `API_KEY_HEADER` | no | Header name for the API key. Default: `x-api-key` |

Specify exactly one target and exactly one private key source.

## Usage

The proxy is a drop-in replacement for the Remote MCP base URL. **Just change the URL in your MCP client config** — no other changes needed.

```jsonc
// Before (Remote MCP with PAT)
{
  "github": {
    "url": "https://api.githubcopilot.com/mcp/",
    "headers": { "Authorization": "Bearer <PAT>" }
  }
}

// After (this proxy — auth is injected server-side)
{
  "github": {
    "url": "http://localhost:3000/",
    // Only required when API_KEY is set on the proxy
    "headers": { "x-api-key": "<API_KEY>" }
  }
}
```

The proxy overwrites the `Authorization` header on every request, so any token the client sends is ignored. The `x-api-key` header (if `API_KEY` is configured) is checked and stripped before forwarding.

### Endpoints

- `GET /token` — returns the current installation token as JSON (for debugging or scripting)
- `GET /healthz` — health check
- `* /*` — forwarded to `UPSTREAM_URL` with auth injected

## Running with pm2

```bash
npm run build
pm2 start ecosystem.config.cjs
pm2 logs github-mcp-auth-proxy
```

The ecosystem config loads `.env` via Node's `--env-file` flag (no dotenv needed).

## License

MIT
