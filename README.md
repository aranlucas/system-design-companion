<p align="center">
  <img src="public/icons/system-design-128.png" alt="" width="96" height="96" />
</p>

# System Design Companion

[Open the whiteboard](https://design.lucasarango.space/) · [Connect your agent](#connect-an-agent)

Sketch an architecture in Excalidraw and ask an agent to trace a request, move a component or review a bottleneck. The agent reads the components and connections directly. The voice interviewer can follow the same board.

![Two cursors connect paper components to a shared database on a dot-grid canvas.](public/cover.jpg)

## Connect an agent

Sign in to the board and your MCP client with the same owner account. A diagram URL identifies the board but grants no access by itself. Choose the command for your client.

```sh
claude mcp add --transport http system-design https://design.lucasarango.space/mcp
codex mcp add system-design --url https://design.lucasarango.space/mcp
```

Open a diagram and ask the agent to join using its URL.

## Run locally

Use the Node version in `.node-version` and the pnpm version in `package.json`.

```sh
pnpm install
pnpm dev          # https://system-design-companion.localhost
pnpm ci:check     # everything CI runs
```

`pnpm dev` runs through [Portless](https://github.com/vercel-labs/portless); its first run may ask for `sudo` to bind port 443 and trust a local certificate. Node MCP clients started outside Portless may need `NODE_EXTRA_CA_CERTS=~/.portless/ca.pem`. The browser tests need Chromium: `pnpm exec e2e-web install chromium --with-deps`.

Connect an agent, then tell it "join <diagram URL>" and approve the browser sign-in:

```sh
claude mcp add --transport http system-design https://system-design-companion.localhost/mcp
codex mcp add system-design --url https://system-design-companion.localhost/mcp
```

## Configuration

Locally, `pnpm dev` gets these from Infisical through [`.env.schema`](.env.schema), using a login in the maintainer's macOS Keychain. Without that login, set `NO_INFISICAL=true` and supply the values you need. Delete any old `.dev.vars`: it replaces these values.

Set these as Worker secrets per environment:

- `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`: a confidential client from [Auth](https://auth.lucasarango.space/account/operator) using authorization code, `client_secret_basic`, PKCE S256 and scopes `openid profile email`. Register only the exact callback, `<HTTPS origin>/api/auth/callback/sidequest`. Localhost, HTTP and wildcards are not allowed, so local sign-in needs an HTTPS tunnel.
- `BETTER_AUTH_SECRET`: `openssl rand -base64 32`. Keep it stable and never copy the central Auth secret.
- `ZEROROUTER_API_KEY`: app-scoped gateway key for the GPT-Live interviewer. Session setup appears in [ZeroRouter Requests](https://router.lucasarango.space/dashboard/#/requests).
- `MCP_EVENT_CALLBACK_HOSTS`: exact, comma-separated webhook hostnames run by operators you trust. Do not allow wildcards or user-controlled domains. Empty rejects all event subscriptions.
- `OPENAI_APPS_CHALLENGE`: optional OpenAI domain-verification token.

## Deploy (Cloudflare)

The checked-in resource IDs belong to the existing deployment. For your own, create D1, R2 and KV resources with `pnpm exec cf`, update `cloudflare.config.ts` (previews need separate ones, in its `ctx.isPreview` branch), and apply `migrations/0001_better_auth.sql` once to each D1 database before enabling the Worker. Then run `pnpm run deploy`.

## Access

Each board has one owner, and public share links no longer grant access. Unowned legacy boards stay inaccessible until the operator verifies the owner independently and assigns them in `diagram_owners`. Never use an old URL as proof of ownership. Webhook events are best-effort with no replay.
