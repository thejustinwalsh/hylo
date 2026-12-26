---
"@hylo/bundler": minor
---

> Branch: feat/web-address
> PR: https://github.com/thejustinwalsh/hylo/pull/27

### d658f5ad2a80ca0e89db0f6e8781fe1db13784e2
feat: warn about a WebSocket at the page's own address
Without a web address, location is a file: address in the app and such a
connection fails. The build now says where, and names the option.
Files: packages/bundler/AGENTS.md, packages/bundler/src/address-gaps.ts, packages/bundler/src/build.ts, packages/bundler/test/web-address.test.ts
Stats: 4 files changed, 127 insertions(+), 1 deletion(-)

### a3a5d1d8f051fbdfaaaefeabd5803811d52a7c95
feat: set a game's web address in native builds
--web-address, or webAddress in the plugins, names the address that the
game has on the web. A game that connects to its own server through
location then works in the app, on desktop and on phones.
Files: packages/bundler/AGENTS.md, packages/bundler/native/hermes/PLAN.md, packages/bundler/native/stage.mjs, packages/bundler/src/build.ts, packages/bundler/src/cli.ts, packages/bundler/src/compile.ts, packages/bundler/src/container.ts, packages/bundler/src/hosts.ts, packages/bundler/src/phone-app.ts, packages/bundler/src/worker-stage.ts, packages/bundler/test/web-address.test.ts
Stats: 11 files changed, 287 insertions(+), 37 deletions(-)
