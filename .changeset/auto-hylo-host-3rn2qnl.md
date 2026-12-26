---
"@hylo/host": minor
---

> Branch: feat/web-address
> PR: https://github.com/thejustinwalsh/hylo/pull/27

### 61c77ca7f6e419563932dfd4aacd5a8d9c83b725
feat: let a page have the game's address on the web
The page then sees that address in location, and a request goes to the
app's own file if the app has it, else to the game's server. WebSocket and
fetch send the address's origin. Without an address nothing changes.
Files: packages/host/blitz-dom/audio-element.ts, packages/host/blitz-dom/dom.ts, packages/host/blitz-dom/media.ts, packages/host/blitz-dom/page.ts, packages/host/runtime/hermes/apis/network.ts, packages/host/runtime/hermes/apis/web-socket.ts, packages/host/workers/scope.ts, packages/host/workers/send-origin.ts, packages/host/workers/web-address.ts, packages/host/workers/worker.ts, packages/ubrowser/core.ts
Stats: 11 files changed, 160 insertions(+), 13 deletions(-)
