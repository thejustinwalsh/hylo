---
"@hylo/bundler": minor
---

> Branch: feat/web-address
> PR: https://github.com/thejustinwalsh/hylo/pull/27

### fa7aa8063b1f1bffffa8006e73317a4c32ef97d0
fix: initialize phone worker web addresses before scope
Files: packages/bundler/src/phone-compile.ts
Stats: 1 file changed, 2 insertions(+), 1 deletion(-)

### e235bda8c6cf6b2f25d910f3d31ac7f97e5e97ab
fix: resolve web sockets from the worker location
Files: packages/bundler/native/e2e/game/src/online.js, packages/bundler/native/e2e/run.mjs, packages/bundler/test/platforms.test.ts, packages/bundler/test/web-address.test.ts, packages/host/workers/scope.ts, packages/host/workers/send-origin.ts
Stats: 6 files changed, 24 insertions(+), 12 deletions(-)

### f6922bb75734752b1da4df148ff269221b9f70b0
feat: warn about a WebSocket at the page's own address
Without a web address, location is a file: address in the app and such a
connection fails. The build now says where, and names the option.
Files: packages/bundler/AGENTS.md, packages/bundler/src/address-gaps.ts, packages/bundler/src/build.ts, packages/bundler/test/web-address.test.ts
Stats: 4 files changed, 127 insertions(+), 1 deletion(-)

### 9cd9d74f68476b05befa79d24e482db2c0d242c3
feat: set a game's web address in native builds
--web-address, or webAddress in the plugins, names the address that the
game has on the web. A game that connects to its own server through
location then works in the app, on desktop and on phones.
Files: packages/bundler/AGENTS.md, packages/bundler/native/hermes/PLAN.md, packages/bundler/native/stage.mjs, packages/bundler/src/build.ts, packages/bundler/src/cli.ts, packages/bundler/src/compile.ts, packages/bundler/src/container.ts, packages/bundler/src/hosts.ts, packages/bundler/src/phone-app.ts, packages/bundler/src/worker-stage.ts, packages/bundler/test/web-address.test.ts
Stats: 11 files changed, 287 insertions(+), 37 deletions(-)
