# Hylo platform services

Give the game one TypeScript interface and choose a backend in the game's build configuration. Register the plugins shipped with that build and pass the chosen backend to `createPlatform`.

```ts
const platform = createPlatform({ backend: buildConfig.backend }, [wavedashPlugin, steamPlugin]);
const player = platform.currentPlayer?.();
const leaderboards = platform.leaderboards;
```

The `none` backend exposes no online services. A plugin can also leave a service unavailable when its host has no active user or does not support a capability. List scopes describe the queries a leaderboard provider supports. An unregistered backend is a configuration error.

Leaderboard identifiers belong to the game. Each plugin maps them to the boards owned by its store or service. Player IDs belong to the selected provider. A game that shares accounts or rankings across providers needs its own server-side mapping.
