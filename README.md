# github-mcp-via-github-app

[github/github-mcp-server](https://github.com/github/github-mcp-server) を **Personal Access Token ではなく GitHub App の Installation Access Token** で動かすための、軽量な認証プロキシです。

## 何をするか

1. 環境変数の private key で **JWT** を署名 (`iss` = App ID, 有効期限10分)
2. ターゲット指定 (`{owner}/{repo}` / 組織 / ユーザ) から **Installation ID を解決**
   - `GET /repos/{owner}/{repo}/installation` 等のApp認証エンドポイントを使用
   - 解決結果はプロセスメモリにキャッシュ
3. `POST /app/installations/:installation_id/access_tokens` で **Installation Access Token** を取得 (約1時間有効)
4. トークンをメモリにキャッシュし、期限の5分前に自動更新
5. 受け取ったHTTPリクエストを上流(`api.github.com` など)へ転送し、`Authorization: Bearer <token>` を付与

## 構成

```
src/
  auth.ts    # JWT署名 + Installation token取得 + キャッシュ
  index.ts   # Honoによるプロキシサーバ本体
```

## セットアップ

```bash
npm install
cp .env.example .env
# .env を編集して GITHUB_APP_ID / GITHUB_INSTALLATION_ID / GITHUB_PRIVATE_KEY を設定
npm run dev
```

Node.js は `>=20.6.0`(`--env-file` フラグを利用)。

## 環境変数

| 変数 | 必須 | 説明 |
| --- | --- | --- |
| `GITHUB_APP_ID` | ✓ | App ID (JWTの `iss`) |
| `GITHUB_TARGET_REPO` | ※1 | リポジトリスコープ。`{owner}/{repo}` 形式 |
| `GITHUB_TARGET_ORG` | ※1 | 組織スコープ。組織名 |
| `GITHUB_TARGET_USER` | ※1 | ユーザスコープ。ユーザ名 |
| `GITHUB_INSTALLATION_ID` | ※1 | 直接Installation ID指定(解決処理をスキップ) |
| `GITHUB_PRIVATE_KEY_PATH` | ※2 | **推奨**。GitHub Appからダウンロードした `.pem` ファイルへのパス |
| `GITHUB_PRIVATE_KEY` | ※2 | フォールバック。インラインPEM。改行は実改行か `\n` エスケープのどちらでも可 |
| `GITHUB_CLIENT_ID` | – | 起動ログに出すだけの参考情報 |
| `UPSTREAM_URL` | – | 転送先。既定: `https://api.github.com` |
| `PORT` | – | 既定: `3000` |

- ※1: `TARGET_REPO` / `TARGET_ORG` / `TARGET_USER` / `INSTALLATION_ID` のうち**ちょうど1つ**を指定。複数指定すると起動時エラー。
- ※2: `PRIVATE_KEY_PATH` か `PRIVATE_KEY` のいずれか必須。両方セットされた場合は `_PATH` を優先。

### ターゲット指定について

`TARGET_REPO` / `TARGET_ORG` / `TARGET_USER` を指定した場合、起動後の最初のトークン取得時に以下のエンドポイントを呼び出してInstallation IDを解決し、プロセス内でキャッシュします:

| 指定 | 呼び出すエンドポイント |
| --- | --- |
| `GITHUB_TARGET_REPO=octocat/hello-world` | `GET /repos/octocat/hello-world/installation` |
| `GITHUB_TARGET_ORG=my-org` | `GET /orgs/my-org/installation` |
| `GITHUB_TARGET_USER=octocat` | `GET /users/octocat/installation` |

GitHub Appがそのスコープに**インストールされていない**と404が返ります。インストール済みかは GitHub App設定の "Install App" タブで確認できます。

### 鍵の渡し方

**推奨: ファイル指定**

GitHub Appの設定画面からダウンロードした `.pem` ファイルをそのまま使えます。リポジトリ外(または `secrets/` 配下)に置き、権限を絞ってください。

```bash
mkdir -p secrets && mv ~/Downloads/your-app.*.private-key.pem secrets/github-app.private-key.pem
chmod 600 secrets/github-app.private-key.pem
echo "GITHUB_PRIVATE_KEY_PATH=./secrets/github-app.private-key.pem" >> .env
```

利点: 改行の整形不要 / `chmod` で権限制御 / プロセスのenvに鍵本体が載らない。

**フォールバック: インライン**

ファイルが置けない実行環境(一部PaaS等)向け。ダブルクォートで囲み `\n` をリテラルで書きます。

```
GITHUB_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAA...\n-----END RSA PRIVATE KEY-----\n"
```

## エンドポイント

### `GET /token`

現在有効なinstallation access tokenを返します(キャッシュ済みならそれを返す)。

```bash
curl -s http://localhost:3000/token
# {"token":"ghs_xxxxxxxxxxxxxxxxxxxx","expires_at":"2026-05-09T12:34:56Z"}
```

### `* /*` (それ以外すべて)

`UPSTREAM_URL` にそのまま転送し、`Authorization: Bearer <token>` を付与します。

```bash
curl -s http://localhost:3000/repos/octocat/hello-world
# api.github.com の応答が返る
```

## github-mcp-server から使う

### A. トークンを env に流し込む(最も単純)

トークンは1時間で失効するので、起動時に取り直す前提のシェルラッパー:

```bash
export GITHUB_PERSONAL_ACCESS_TOKEN=$(curl -s http://localhost:3000/token | jq -r .token)
docker run -i --rm -e GITHUB_PERSONAL_ACCESS_TOKEN ghcr.io/github/github-mcp-server
```

長時間セッションには向きません(再起動が必要)。

### B. プロキシ経由でAPIを呼ばせる

`github-mcp-server` の `GITHUB_HOST` をこのプロキシに向け、Authorizationはプロキシ側で付与する構成です。Dockerからホストへ到達できるアドレス(`host.docker.internal` 等)を使います。

```bash
docker run -i --rm \
  -e GITHUB_HOST=http://host.docker.internal:3000 \
  -e GITHUB_PERSONAL_ACCESS_TOKEN=dummy \
  ghcr.io/github/github-mcp-server
```

プロキシが `Authorization` ヘッダを上書きするため、`GITHUB_PERSONAL_ACCESS_TOKEN` はダミーで構いません。

### C. Remote MCP (`api.githubcopilot.com/mcp`) を使う場合

`UPSTREAM_URL=https://api.githubcopilot.com/mcp` に設定すれば、Remote MCPに対してBearer認証付きで透過プロキシできます。

## pm2 で常駐起動

`ecosystem.config.cjs` を同梱しています。`.env` は Node の `--env-file` で読み込むので、追加の依存はありません。

```bash
npm install
npm run build                       # dist/ を生成
pm2 start ecosystem.config.cjs      # 起動
pm2 logs github-mcp-auth-proxy      # ログ確認
pm2 restart github-mcp-auth-proxy   # .env 変更後の再読み込み
pm2 stop github-mcp-auth-proxy
```

ログは `logs/out.log` / `logs/error.log` に出力されます。OS再起動後も自動起動させたい場合は `pm2 save && pm2 startup` を実行してください。

## キャッシュ動作

- トークンは初回リクエストで取得されメモリに保持
- 期限の5分前に次のリクエストで再取得
- 再取得中の同時リクエストは同じPromiseを共有(thundering herd回避)
- プロセス再起動でキャッシュは消える(永続化はしない)

## ライセンス

MIT
