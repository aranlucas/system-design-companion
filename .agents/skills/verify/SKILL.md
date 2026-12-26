---
name: verify
description: Verify system-design-companion by running the app and Worker locally, signing in, taking an MCP client through the real OAuth flow, editing a board with its MCP tools and watching the edit arrive in the browser canvas. Use before shipping a change to MCP tools, OAuth, rooms, storage, the canvas or the MCP App view; skip for docs-only or test-only changes.
---

# Verify system-design-companion

`pnpm ci:check` covers the suites. This drives what they fake: sign-in, OAuth consent, the Durable Object room and live edits. `test/verify/` replaces shared auth only; its users `alice` and `bob` are made up. It never reads `.env` or `.dev.vars`.

Run from the repository root in one macOS zsh. Use a fresh evidence directory. Keep the printed recovery line. Clean up before relaunching after edits.

## Launch

Each run installs a copy of the working tree with its own home, registry, D1 state and HTTPS proxy. It skips ignored files, local settings and agent skills. Run one at a time. We call Portless directly to avoid loading credentials through varlock.

```sh
setopt interactivecomments
replace_shell= PROXY=
REPO=$PWD
NAME=verify.system-design-companion DB=821bb52f-1ad9-4534-9db0-09232af6e753
owned() {
  local identity
  [[ $RUN = /private/tmp/companion.?????????? && -O $RUN && -d $RUN && ! -L $RUN &&
     $STATE = "$RUN/state" && -d $STATE && ! -L $STATE &&
     -d $EVIDENCE && ! -L $EVIDENCE && -f $RUN/.verify-run && ! -L $RUN/.verify-run ]] &&
    identity=$(stat -f '%d:%i' "$RUN" "$STATE" "$EVIDENCE") &&
    [[ $(cat "$RUN/.verify-run") = "$RUN $EVIDENCE $identity" ]]
}
iso() {
  owned || return 1
  ${replace_shell:+exec} env -i PATH="$PATH" HOME="$RUN/home" TMPDIR="$RUN/tmp" HUSKY=0 CI=true WRANGLER_SEND_METRICS=false \
    VERIFY_STATE="$STATE" CLOUDFLARE_DEV_REGISTRY_PATH="$RUN/registry" MCP_STORAGE_DIR="$RUN/inspector" \
    PORTLESS_STATE_DIR="$RUN/portless" PORTLESS_HTTPS=1 PORTLESS_SYNC_HOSTS=0 PORTLESS_PORT="$PROXY" "$@"
}
files() { git -C "$REPO" ls-files -coz --exclude-standard -- ':!.claude' ':!.agents' ':!.env*' ':!**/.env*' ':!.dev.vars*' ':!**/.dev.vars*'; }
portless() { iso "$RUN/app/node_modules/.bin/portless" "$@"; }
probe() { curl -q --noproxy '*' --cacert "$RUN/portless/ca.pem" -m 10 "$@"; }
start_app() { local replace_shell=1; cd "$RUN/app" && portless run --no-worktree --name "$NAME" "$RUN/app/node_modules/.bin/vite" dev -c test/verify/vite.config.ts; }
launch() {
  setopt localoptions pipefail noclobber
  RUN= APP= CHECKED= URL= STATE= EVIDENCE=
  RUN=$(mktemp -d /private/tmp/companion.XXXXXXXXXX) && [[ $RUN = /private/tmp/companion.?????????? && -O $RUN && $RUN = ${RUN:A} ]] || return 1
  [[ -d $RUN && -z $(ls -A "$RUN" 2>&1) ]] || return 1
  EVIDENCE=${VERIFY_EVIDENCE:-$(mktemp -d)} && [[ -n $EVIDENCE ]] || return 1
  EVIDENCE=${EVIDENCE:A} STATE=$RUN/state
  [[ $EVIDENCE/ != "$REPO/"* && $EVIDENCE/ != "$RUN/"* ]] &&
    mkdir -p "$EVIDENCE" && mkdir "$STATE" "$RUN"/{app,home,tmp} &&
    print -r -- "$RUN $EVIDENCE $(stat -f '%d:%i' "$RUN" "$STATE" "$EVIDENCE")" > "$RUN/.verify-run" && owned || return 1
  printf 'RUN=%q STATE=%q EVIDENCE=%q\n' "$RUN" "$STATE" "$EVIDENCE"
  files > "$RUN/files" && tar -cf "$RUN/copy.tar" --null -T "$RUN/files" && tar -xf "$RUN/copy.tar" -C "$RUN/app" &&
    (cd "$RUN/app" && [[ -z $(find . -type l 2>&1) ]] && xargs -0 shasum < "$RUN/files" > "$RUN/sums" &&
      iso pnpm install --frozen-lockfile && iso pnpm build:view && shasum public/mcp-view.html > "$RUN/sums.view" &&
      iso pnpm exec cf d1 migrations apply "$DB" --local --persist-to "$STATE" --dir migrations &&
      iso npm install --ignore-scripts --prefix "$RUN/cli" @playwright/cli@0.1.27 @modelcontextprotocol/inspector@2.20.0) \
      > "$EVIDENCE/build.log" 2>&1 < /dev/null || return 1
  PROXY=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})') &&
    owned && (cd "$RUN/app" && portless proxy start --https --skip-trust -p "$PROXY") < /dev/null || return 1
  start_app > "$EVIDENCE/app.log" 2>&1 < /dev/null & APP=$!
  echo "$APP" > "$RUN/app.pid" || return 1
  URL=https://$NAME.localhost:$PROXY
  probe -sf --retry 60 --retry-delay 1 --retry-all-errors "$URL/.well-known/oauth-protected-resource/mcp" | jq -e --arg url "$URL/mcp" '.resource == $url'
}
launch
```

Expect `true`. On failure, check the build and app logs in `$EVIDENCE`, clean up and stop.

## Helpers

```sh
ready() { owned && [[ $CHECKED = "$RUN $APP $URL" && $APP = $(< "$RUN/app.pid") ]] && kill -0 "$APP"; }
request() { ready && probe "$@"; }
inspect() { ready && iso env NODE_EXTRA_CA_CERTS="$RUN/portless/ca.pem" "$RUN/cli/node_modules/.bin/mcp-inspector" --cli --server-url "$URL/mcp" --stored-auth-only --format json "$@"; }
call() { inspect --header "Authorization: Bearer $1" --method tools/call --tool-name $2 --tool-args-json "$3"; }
on() { jq -nc --arg diagram $BOARD "{diagram: \$diagram} + $1"; }
labels() { setopt localoptions pipefail; call $ALICE get_scene "$(on '{}')" | jq -c '[.result.structuredContent.nodes[].label]'; }
sql() { setopt localoptions pipefail; jq -n --arg sql "$1" '{sql: $sql}' | request -sf $URL/cdn-cgi/local/explorer/api/d1/database/$DB/raw -H 'Content-Type: application/json' --data @- | jq -c '.result[0].results.rows[]'; }
pw() { ready && (cd "$EVIDENCE" && iso "$RUN/cli/node_modules/.bin/playwright-cli" -s="verify-$APP" "$@"); }
page() { pw --raw run-code "async page => { $1; return 'done'; }"; }
see() { page "await page.$1.first().waitFor({ timeout: 15000 })"; }
```

## Doctor

```sh
doctor() {
  setopt localoptions pipefail
  CHECKED=
  local view=$RUN/app/public/mcp-view.html route listener newer
  owned && [[ $APP = <1-> && $APP = $(< "$RUN/app.pid") && $URL = https://$NAME.localhost:$PROXY ]] &&
    ps -ww -p "$APP" -o command= | grep -Fq "$RUN/app/node_modules/.bin/vite dev -c test/verify/vite.config.ts" &&
    lsof -a -p "$APP" -d cwd -Fn | grep -Fx "n$RUN/app" &&
    portless doctor > "$EVIDENCE/portless.txt" && grep -F 'PID file points to the responding proxy' "$EVIDENCE/portless.txt" &&
    route=$(portless list --json | jq -er --arg name "$NAME.localhost" --arg pid "$APP" '.routes[] | select(.hostname == $name and (.pid|tostring) == $pid) | .port') &&
    listener=$(lsof -nP -iTCP:$route -sTCP:LISTEN -Fp | grep '^p') &&
    [[ $listener = p<1-> ]] && lsof -a -p "${listener#p}" -d cwd -Fn | grep -Fx "n$RUN/app" &&
    files | cmp - "$RUN/files" && (cd "$REPO" && shasum -c --status "$RUN/sums") &&
    (cd "$RUN/app" && shasum -c --status "$RUN/sums" "$RUN/sums.view") && [[ -s $view ]] &&
    newer=$(find "$REPO"/{src,test/verify,vite.views.config.ts} "$RUN/app"/{src,test/verify,vite.views.config.ts} -type f -newer "$view") && [[ -z $newer ]] &&
    probe -sf "$URL/.well-known/oauth-protected-resource/mcp" | jq -e --arg url "$URL/mcp" '.resource == $url' &&
    probe -s -o /dev/null -w '%{redirect_url}\n' "$URL/api/auth/login" | grep -Fq "$URL/verify/authorize?" &&
    CHECKED="$RUN $APP $URL" && echo ready
}
doctor
```

Only proceed on `ready`. A failed check disables the helpers. Run Doctor again if the server or source changes.

## Drive

[features/README.md](features/README.md) lists each feature. Run `connect-agent.md` first; it makes the tokens. Then run the ones your change touches, or all of them for a change to the Worker entry point, auth, rooms, D1 or `cloudflare.config.ts`.

## Evidence

Everything goes in `$EVIDENCE`, outside the repository. Open every screenshot. Pair each action with the scene, row or page it changed. The tokens and cookies there are made up.

## Clean up

Even after an interruption, use the printed assignments and this block in the repository root. In a new shell also paste the `owned` function from Launch. A failed process check leaves the run intact. Retry once inspection works.

```sh
list_owned() {
  local procs dirs executables live=
  if [[ -e $RUN/app.pid || -n $APP ]]; then
    [[ -f $RUN/app.pid && ! -L $RUN/app.pid ]] && live=$(cat "$RUN/app.pid") || return 1
    [[ -n $live && $live != *[^0-9]* && $live != 0* && ${APP:-$live} = "$live" ]] || return 1
    builtin kill -0 "$live" 2>/dev/null || live=
  fi
  procs=$(ps -axww -o pid=,lstart=,command=) && dirs=$(lsof -a -u "$(id -u)" -d cwd -Fpn) || return 1
  executables=$(ps -axww -o pid=,comm=) || return 1
  awk -v root="$RUN/" -v me="$$" -v live="$live" '
    FILENAME==ARGV[1] {
      if ($1==me) inspected=1
      if ($0 ~ /\/(Google Chrome|Chromium|chrome|chrome-headless-shell)( Helper.*)?$/) browser[$1]=1
      next
    }
    FILENAME==ARGV[2] { if (/^p/) pid=substr($0,2); if (/^n/) {
      if (pid==me) cwd=1
      if (index(substr($0,2) "/",root)==1) ours[pid]=1
    } next }
    $1==me { shell=1; next }
    {
      node = $7 ~ /(^|\/)node$/
      app = node && index($8,root "app/node_modules/")==1
      wrapper = app && $8 ~ /\/portless\/dist\/cli.js$/ && $9=="run" && /vite dev -c test\/verify\/vite.config.ts/
      if ($1==live && ours[$1] && wrapper) found=1
    }
    wrapper || (app && $8 ~ /\/portless\/dist\/cli.js$/ && $9=="proxy") ||
      (app && $8 ~ /\/vite\/bin\/vite.js$/ && /dev -c test\/verify\/vite.config.ts/) ||
      (index($7,root "app/node_modules/")==1 && $7 ~ /\/workerd$/ && $8=="serve") ||
      (node && index($8,root "cli/node_modules/")==1) ||
      (browser[$1] && index($0," --user-data-dir=" root "tmp/")) {print; next}
    ours[$1] {unknown=1}
    END {if (!inspected || !shell || !cwd || unknown || (live && !found)) exit 1}' <(printf '%s\n' "$executables") <(printf '%s\n' "$dirs") <(printf '%s\n' "$procs")
}
clean_up() {
  local rows sig pid now i rest
  CHECKED=
  owned && [[ -d $EVIDENCE && $EVIDENCE/ != "$RUN/"* ]] || return 1
  for i in {1..20}; do
    owned && rows=$(list_owned) || return 1
    if [[ -z $rows ]]; then
      owned && rm -rf "$RUN" && ls -d "$EVIDENCE" && git status --short
      return
    fi
    sig=TERM
    if (( i >= 10 )); then sig=KILL; fi
    while read -r pid rest; do
      now=$(ps -ww -p "$pid" -o pid=,lstart=,command=) || continue
      owned || return 1
      grep -Fxq "$now" <<< "$rows" && kill -"$sig" "$pid"
    done <<< "$rows"
    sleep 0.3
  done
  return 1
}
clean_up
```

Expect the surviving evidence directory and only your own changes.

## Report

Give each command, its result and the evidence path. Say that shared auth was replaced, so this cannot prove deployed sign-in. ChatGPT sign-in and the Interviewer were not run: they need a real ChatGPT plan. `pnpm test:e2e` drives that UI with a mocked model. Event webhooks and Cloudflare's hosted D1, R2 and Durable Objects were not covered. On a deployed server, `apply_patch`, `restore` and `tidy` change the user's own boards and need their go-ahead.
