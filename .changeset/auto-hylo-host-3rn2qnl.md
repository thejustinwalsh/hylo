---
"@hylo/host": minor
---

> Branch: feat/web-address
> PR: https://github.com/thejustinwalsh/hylo/pull/27

### e235bda8c6cf6b2f25d910f3d31ac7f97e5e97ab
fix: resolve web sockets from the worker location
Files: packages/bundler/native/e2e/game/src/online.js, packages/bundler/native/e2e/run.mjs, packages/bundler/test/platforms.test.ts, packages/bundler/test/web-address.test.ts, packages/host/workers/scope.ts, packages/host/workers/send-origin.ts
Stats: 6 files changed, 24 insertions(+), 12 deletions(-)

### b9c231609b041475dc18e84057b450aeceb35d9c
feat: let a page have the game's address on the web
The page then sees that address in location, and a request goes to the
app's own file if the app has it, else to the game's server. WebSocket and
fetch send the address's origin. Without an address nothing changes.
Files: packages/host/blitz-dom/audio-element.ts, packages/host/blitz-dom/dom.ts, packages/host/blitz-dom/media.ts, packages/host/blitz-dom/page.ts, packages/host/runtime/hermes/apis/network.ts, packages/host/runtime/hermes/apis/web-socket.ts, packages/host/workers/scope.ts, packages/host/workers/send-origin.ts, packages/host/workers/web-address.ts, packages/host/workers/worker.ts, packages/ubrowser/core.ts
Stats: 11 files changed, 160 insertions(+), 13 deletions(-)
