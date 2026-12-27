# Hylo platform services

Give the game one TypeScript interface and choose a backend in the game's build configuration. Register the plugins shipped with that build and pass the chosen backend to `createPlatform`.

```ts
const platform = createPlatform({ backend: buildConfig.backend }, [wavedashPlugin, steamPlugin]);
const player = platform.currentPlayer?.();
const leaderboards = platform.leaderboards;
```

The `none` backend exposes no online services. A plugin can also leave a service unavailable when its host has no active user or does not support a capability. List scopes describe the queries a leaderboard provider supports. An unregistered backend is a configuration error.

The game can use progression, leaderboards, lobbies, peer messages, social presence, cloud saves, community content and entitlement reads through this interface. See the [provider comparison](providers.md) for the platform mapping and setup.

Leaderboard identifiers belong to the game. Each plugin maps them to the boards owned by its store or service. Player, lobby and community item IDs belong to the selected provider. A game that shares accounts, rankings or multiplayer rooms across providers needs its own service for that data.
