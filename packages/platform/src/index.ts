export interface PlayerIdentity {
  readonly id: string;
  readonly displayName?: string;
}

export interface LeaderboardDefinition {
  readonly id: string;
  readonly order: "ascending" | "descending";
  readonly display: "number" | "milliseconds";
}

export type LeaderboardQuery =
  | { readonly scope: "global" | "friends"; readonly offset: number; readonly limit: number }
  | { readonly scope: "around-player"; readonly before: number; readonly after: number };

export interface LeaderboardEntry {
  readonly playerId: string;
  readonly displayName: string;
  readonly rank: number;
  readonly score: number;
}

export interface LeaderboardService {
  readonly scopes: readonly LeaderboardQuery["scope"][];
  list(board: LeaderboardDefinition, query: LeaderboardQuery): Promise<readonly LeaderboardEntry[]>;
  submitBest(board: LeaderboardDefinition, score: number): Promise<void>;
}

/** The services the selected plugin makes available in this session. */
export interface PlatformServices {
  readonly currentPlayer?: () => PlayerIdentity | undefined;
  readonly leaderboards?: LeaderboardService;
}

export interface Platform extends PlatformServices {
  readonly backend: string;
}

export interface PlatformPlugin {
  readonly id: string;
  create(): PlatformServices;
}

export interface PlatformConfig {
  readonly backend: string;
}

/** Select one provider before the game starts. Only the selected plugin is created. */
export function createPlatform(
  config: PlatformConfig,
  plugins: readonly PlatformPlugin[] = [],
): Platform {
  const byId = new Map<string, PlatformPlugin>();
  for (const plugin of plugins) {
    if (plugin.id === "none") throw new Error('The platform backend "none" is reserved');
    if (byId.has(plugin.id)) throw new Error(`Duplicate platform backend "${plugin.id}"`);
    byId.set(plugin.id, plugin);
  }

  const { backend } = config;
  if (backend === "none") return { backend };
  const plugin = byId.get(backend);
  if (!plugin) throw new Error(`Platform backend "${backend}" is not registered`);
  const services = plugin.create();
  const currentPlayer = services.currentPlayer?.bind(services);
  const { leaderboards } = services;
  return {
    backend,
    ...(currentPlayer && { currentPlayer }),
    ...(leaderboards && { leaderboards }),
  };
}
