/**
 * PM2 config. package.json has `"type": "module"`, so this file uses the
 * `.cjs` extension to keep PM2's CommonJS loader happy.
 *
 * Build first with `npm run build`, then `pm2 start ecosystem.config.cjs`.
 * `.env` is loaded via Node 20.6+'s native `--env-file` flag — no dotenv dep.
 */
const path = require("node:path");

module.exports = {
  apps: [
    {
      name: "github-mcp-auth-proxy",
      script: "dist/index.js",
      cwd: __dirname,
      node_args: [`--env-file=${path.join(__dirname, ".env")}`],
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "256M",
      kill_timeout: 5000,
      out_file: path.join(__dirname, "logs/out.log"),
      error_file: path.join(__dirname, "logs/error.log"),
      merge_logs: true,
      time: true,
    },
  ],
};
