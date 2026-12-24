# Setup

How to run, deploy and connect System Design Companion. For what it does, see the
[README](../README.md); for how it works, see [design.md](design.md).

## Run locally

```sh
pnpm install
pnpm dev          # https://system-design-companion.localhost
```

1. Configure [Auth credentials](#sign-in-for-browser-and-agents), open the origin printed by `pnpm dev`, sign in, and create a diagram (optionally from a template).
2. Add the MCP server once (use the deployed URL + `/mcp` in production):
   - Claude Code: `claude mcp add --transport http system-design https://system-design-companion.localhost/mcp`
   - Codex: `codex mcp add system-design --url https://system-design-companion.localhost/mcp`
3. Tell the agent "join <diagram URL>", then draw together.

If you previously registered this server as `canvas`, remove that entry in your MCP client
and add it again as `system-design` using the command above. Existing diagram bookmarks work only for the signed-in owner.

### Portless

`pnpm dev` runs Vite through [Portless](https://github.com/vercel-labs/portless) (a dev
dependency); its first run may ask for `sudo` to bind port 443 and trust a local
certificate. Linked Git worktrees get a branch prefix, such as
`https://fix-ui.system-design-companion.localhost`; use an HTTPS tunnel on a non-loopback host for sign-in. Node MCP clients started outside Portless may need
`NODE_EXTRA_CA_CERTS=~/.portless/ca.pem`.

## Deploy (Cloudflare)

Resource administration and deployment use the pinned `cf` CLI. The checked-in resource IDs
belong to the existing deployment; provision your own resources and update
`cloudflare.config.ts` before deploying a separate instance.

```sh
pnpm exec cf d1 create --name system-design-companion   # paste the ID into cloudflare.config.ts if not auto-provisioned
pnpm exec cf r2 buckets create --name system-design-companion
pnpm exec cf kv namespaces create --title system-design-companion-oauth  # update OAUTH_KV in cloudflare.config.ts
pnpm run deploy
```

Then `claude mcp add --transport http system-design https://<your-worker>.workers.dev/mcp`
(or `codex mcp add system-design --url …/mcp`).

Git-connected Workers Builds deploy `main` with `pnpm run deploy --no-provision` and build a
Preview for every other branch with `pnpm run deploy:preview`, with no separate build command.
Previews get their own Durable Object storage automatically but need separate D1, R2 and KV
resources, set in the `ctx.isPreview` branch of `cloudflare.config.ts`:

```sh
pnpm exec cf d1 create --name system-design-companion-preview        # update the preview D1 ID in cloudflare.config.ts
pnpm exec cf r2 buckets create --name system-design-companion-preview
pnpm exec cf kv namespaces create --title system-design-companion-preview-oauth  # update preview OAUTH_KV in cloudflare.config.ts
```

## Sign-in for browser and agents

Browser and MCP sign-in use [Auth](https://auth.aranlucas.workers.dev/) through OIDC.
The issuer is `https://auth.aranlucas.workers.dev/api/auth`; discovery is available at
`https://auth.aranlucas.workers.dev/api/auth/.well-known/openid-configuration`.
Auth owns account sign-in; this app owns its HttpOnly session and MCP consent grants.
Public diagram URLs stop working. Anyone who used one needs an operator-provisioned
shared Auth account. In the shared auth repo, target the correct remote Auth D1
with `D1_ACCOUNT_ID`, `D1_DATABASE_ID` and `D1_API_TOKEN`. Run
`pnpm run create-user user@example.test "Name"` for each new user and deliver
the generated password securely. Each board has one owner. Accounts alone do
not confer access to someone else's board.

Keep existing key data inert. For any unowned
legacy board, verify the owner independently before assigning its diagram ID
in `diagram_owners` to the exact `user_id` produced by
`encodeURIComponent("auth:" + sub)`. Never use an old URL as proof of ownership.
Existing owners keep their boards. Recreate webhook subscriptions under the
owner account to use the new subscription identifiers.

Apply [the Better Auth migration](../migrations/0001_better_auth.sql) once to each
app D1 database before enabling the new Worker. Use the local emulator for development,
`system-design-companion-preview` for previews and `system-design-companion` for production.
The migration adds only Better Auth tables and indexes. Existing browser sessions
are signed out once. D1 stores new sessions and login state. Keep `OAUTH_KV` for MCP
tokens, grants and consent. Existing Auth owner IDs need no mapping.

On [Auth's operator page](https://auth.aranlucas.workers.dev/account/operator),
use **Create client** for a confidential web client named **System Design Companion**
per environment. Use authorization code, HTTP Basic (`client_secret_basic`), PKCE S256
and scopes `openid profile email`. Leave post-logout URLs empty. Register only the
exact HTTPS callback on a non-loopback host.

- Production uses `https://system-design-companion.aranlucas.workers.dev/api/auth/callback/sidequest`.
- For each preview or development tunnel append `/api/auth/callback/sidequest` to
  its exact HTTPS origin. Open that origin in the browser. Do not register a wildcard,
  localhost or an HTTP origin.

Set these Worker secrets separately per environment (locally use ignored `.dev.vars`).

- `AUTH_CLIENT_ID` and `AUTH_CLIENT_SECRET` from the corresponding client.
- `BETTER_AUTH_SECRET` generated independently for this app, e.g. `openssl rand -base64 32`.
  Keep it stable and never copy the central Auth secret.

Any shared Auth user can sign in, and each user sees only the boards they own.
Disabling a user in shared Auth stops new sign-ins. Their existing sessions and MCP
grants last until they expire.

The only local provider is Better Auth genericOAuth with provider ID `sidequest`.
The Worker requires a verified RS256 ID token and matching UserInfo subject before
creating a local identity. Email is profile data only. Missing email falls back to
`<sub>@users.sidequest.invalid`. Account linking and password login are disabled.
After cutover retire the old callback and unused client credentials.

Logout clears this app's session and interviewer connection. It does not sign out the
central Auth account or other apps.

MCP clients authorize interactively in a browser. Tokens do not replace a board's
diagram URL. See [access contracts](design.md#identity-and-board-access) for scope
and ownership rules.

## Checks

Use the Node version in `.node-version` and pnpm version in `package.json`.

```sh
pnpm ci:check     # everything below, in order; CI runs this same command
pnpm check        # TypeScript, Oxlint, Oxfmt
pnpm test         # Vitest: real SQL in local SQLite, fake R2 / KV; outbound calls in workerd
pnpm build        # production build, no deployment
pnpm test:e2e     # local browser journeys with network fixtures
```

On a fresh machine, the browser runner needs Chromium:
`pnpm exec e2e-web install chromium --with-deps`. E2E starts its own Vite server
with `vite.e2e.config.ts`, without Cloudflare bindings or model credentials. It
does not prove real OAuth, provider inference, or hosted MCP Apps behavior.
Traces, screenshots, and JUnit output go to ignored `.e2e/`; CI uploads them.

For bundle inspection, run `pnpm build:view`, then `pnpm exec vite build --sourcemap`.
Inspect assets and Worker bundles separately under `.cloudflare/output/v1/workers/default/`.
Run `pnpm build` afterward to return to a build without source maps.

## MCP events

This integration follows [OpenAI's MCP Events guide](https://developers.openai.com/plugins/build/mcp-events)
and requires protocol version `2026-07-28` for event discovery and subscriptions.

Before subscribing, configure `MCP_EVENT_CALLBACK_HOSTS` with the exact callback
hostnames operated by your trusted MCP receivers. Obtain the hostname from the
connector's callback configuration or the redacted `url` in a `host_not_allowed`
subscription error. Do not infer it from the name of the client and do not allow
user-controlled domains or wildcards. Add `MCP_EVENT_CALLBACK_HOSTS` (comma-separated hostnames) to the private
secrets JSON used by `cf deploy --secrets-file` in the [sign-in setup](#sign-in-for-browser-and-agents).

For local development, add `MCP_EVENT_CALLBACK_HOSTS=<trusted-callback-host>` to
`.dev.vars`. Configure preview deployments separately. An empty list rejects all
subscriptions; ordinary MCP tools remain available.

Callbacks must use HTTPS on port 443. The server checks both A and AAAA DNS answers
before every verification or delivery, rejects non-public addresses, bounds response
sizes and timeouts, and refuses redirects. Workers `fetch` does not expose address
pinning while preserving TLS hostname verification, so this implementation requires
trusted callback operators and `global_fetch_strictly_public`. DNS preflight alone
does not guarantee protection from DNS rebinding. For arbitrary untrusted callback
hosts, use an egress service that pins validated public addresses rather than widening
the allowlist.

Receivers discover `diagram.changed`, `diagram.renamed`, and
`diagram.checkpointed`, then subscribe with the diagram URL. Agent edits are
withheld unless `include_agent` is requested. Events are best-effort with no replay;
[delivery and authorization semantics](design.md#mcp-events) describe retries,
signing-key rotation, and revocation.

To test the hosted integration in ChatGPT:

1. Connect the authenticated `/mcp` endpoint through your plugin and rescan it.
2. Confirm tools and the three events appear after discovery.
3. Ask it to watch a diagram link; check that callback verification succeeds.
4. Edit the board, rename it and save a named checkpoint. Confirm the expected
   deliveries and the response in the subscribed chat.
5. Confirm agent edits are withheld unless `include_agent: true` was requested.
6. Stop monitoring, then confirm no further events arrive. Also revoke the connector
   and confirm subscriptions stop after the revocation becomes visible.

The automated tests cover the real OAuth provider and MCP transport with local SQLite, fake KV
and receiver APIs. This ChatGPT test needs a deployed server, configured sign-in and
trusted callback hostnames.

## Sidebar interviewer

The canvas **Interviewer** action opens a docked Excalidraw sidebar. It uses
[`login-with-chatgpt`](https://github.com/opencoredev/login-with-chatgpt) for device
sign-in and subscription-backed inference, with the AI SDK for conversation and
streaming. No OpenAI API key is needed. This third-party SDK uses ChatGPT's Codex
transport; it is distinct from OpenAI's registered website identity-only sign-in.

Configure `LWC_SECRET` as a stable, private random value on each deployment. For
local development, put it in the ignored `.dev.vars` file; for deployment, add it
to the private secrets JSON passed to `cf deploy --secrets-file`. Changing it disconnects existing
ChatGPT sessions. The server refuses to enable ChatGPT login without this secret.
The SDK signs its HttpOnly session cookie and encrypts account tokens before our
D1 adapter stores them. Sessions and rate counters are shared across Workers,
expired records are removed on writes, and Disconnect deletes the session.
The ChatGPT login, session and proxy endpoints require an active shared Auth browser session.
ChatGPT connects the interviewer to the user's plan. It does not authenticate the
homepage library or MCP clients; those use Auth. Homepage **Sign out** clears the
app session and ChatGPT connection. Sidebar **Disconnect** clears only the
ChatGPT connection.

The sidebar currently uses `gpt-5.5`; access depends on the connected account.
Response failures appear with **Retry response**.

To practice:

1. Open a board and select **Interviewer** (also available in the mobile canvas menu).
2. Select **Continue with ChatGPT**, review the SDK's consent screen, and complete
   device authorization in the OpenAI window.
3. Select **Start interview**. The interviewer uses `gpt-5.5`.
4. Draw and explain your decisions. After 2.5 seconds without an edit, the
   interviewer receives the latest semantic diagram, a change summary, and a
   bounded canvas preview when available. Automatic questions are spaced at least
   15 seconds apart and wait for the previous response to finish.
5. Answer in the sidebar, pause/resume, or disconnect. Closing the sidebar pauses
   automatic requests. The conversation stays in the current tab and resets on reload.

Pointer movement, selection, zoom and opening panels do not count as drawing
changes. Drawing while the interviewer is responding is collected for the next
turn. Requests consume the connected user's ChatGPT plan and are limited to 12
per minute per session. A plan limit or expired connection appears as a retryable
conversation error. The interviewer observes the design; it does not edit it.

## Domain verification

For OpenAI domain verification, configure `OPENAI_APPS_CHALLENGE` with the exact
portal token. `/.well-known/openai-apps-challenge` serves that token as plain text;
it returns 404 when unset. The path must reach the Worker before SPA fallback
(see `src/worker/oauth-paths.ts`, used by `cloudflare.config.ts`).

[Publishing acceptance](openai-plugin-readiness.md) records outstanding release
decisions and host review scenarios; it is not a live deployment assessment.
