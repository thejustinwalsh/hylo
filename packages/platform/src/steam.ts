import { checkCloudPath } from "./index.js";
import type {
  CloudSaveService,
  EntitlementService,
  LeaderboardDefinition,
  LeaderboardQuery,
  LeaderboardService,
  LobbyEvent,
  LobbyService,
  LobbyVisibility,
  PeerMessageService,
  PlatformPlugin,
  PlayerIdentity,
  ProgressionService,
  SocialService,
  UserContentService,
} from "./index.js";

export interface SteamLeaderboard {
  readonly handle: bigint;
  /** ELeaderboardSortMethod */
  readonly sort: 1 | 2;
  /** ELeaderboardDisplayType */
  readonly display: 1 | 2 | 3;
}

export interface SteamLeaderboardEntry {
  readonly steamId: bigint;
  readonly rank: number;
  readonly score: number;
}

/** An initialized Steamworks client. The host owns SDK dispatch and shutdown. */
export interface SteamworksBridge {
  getSteamId(): bigint;
  getPersonaName(): string;
  getFriendPersonaName(steamId: bigint): string;
  readonly userStats?: SteamUserStats;
  readonly progression?: SteamProgression;
  readonly matchmaking?: SteamMatchmaking;
  readonly networking?: SteamNetworkingMessages;
  readonly remoteStorage?: SteamRemoteStorage;
  readonly friends?: SteamFriends;
  readonly apps?: SteamApps;
  readonly workshop?: SteamWorkshop;
}

export interface SteamUserStats {
  findLeaderboard(name: string): Promise<SteamLeaderboard | undefined>;
  downloadLeaderboardEntries(
    handle: bigint,
    request: 0 | 1 | 2,
    start: number,
    end: number,
  ): Promise<readonly SteamLeaderboardEntry[]>;
  /** Resolve after LeaderboardScoreUploaded_t; success also covers a retained best. */
  uploadLeaderboardScore(handle: bigint, method: 1, score: number): Promise<boolean>;
}

export interface SteamProgression {
  requestCurrentStats?(): boolean;
  getStatInt(name: string): number | undefined;
  getStatFloat(name: string): number | undefined;
  setStatInt(name: string, value: number): boolean;
  setStatFloat(name: string, value: number): boolean;
  getAchievement(name: string): boolean | undefined;
  setAchievement(name: string): boolean;
  storeStats(): boolean;
  /** The host filters UserStatsStored_t to this app and user. */
  onUserStatsStored(listener: (result: number) => void): () => void;
}

export interface SteamLobby {
  readonly id: bigint;
  readonly ownerId?: bigint;
  readonly memberCount: number;
  readonly capacity?: number;
}

export type SteamLobbyEvent =
  | {
      readonly type: "lobby-entered" | "lobby-left" | "chat-update" | "data-update";
      readonly lobbyId: bigint;
    }
  | { readonly type: "invite"; readonly lobbyId: bigint; readonly steamId: bigint }
  | {
      readonly type: "chat-message";
      readonly lobbyId: bigint;
      readonly steamId: bigint;
      readonly text: string;
    };

export interface SteamMatchmaking {
  createLobby(lobbyType: 0 | 1 | 2, members: number): Promise<bigint | undefined>;
  requestLobbyList(): Promise<readonly bigint[]>;
  /** Friends currently playing this app with a visible lobby, via GetFriendGamePlayed. */
  getFriendLobbyIds?(): readonly bigint[];
  getLobby(id: bigint): Promise<SteamLobby | undefined>;
  /** Resolve the LobbyEnter_t chat room enter response. */
  joinLobby(id: bigint): Promise<number>;
  leaveLobby(id: bigint): void;
  /** The host tracks active entries and departures from Steam lobby callbacks. */
  getJoinedLobbyIds(): readonly bigint[];
  getLobbyMembers(id: bigint): readonly bigint[];
  getLobbyData?(id: bigint, key: string): string;
  setLobbyData?(id: bigint, key: string, value: string): boolean;
  inviteUserToLobby?(id: bigint, player: bigint): boolean;
  sendLobbyChatMessage?(id: bigint, text: string): boolean;
  onLobbyEvent?(listener: (event: SteamLobbyEvent) => void): () => void;
}

export interface SteamNetworkingMessages {
  readonly maxMessageSize: number;
  /** The host accepts a Steam session request only when the handler returns true. */
  setSessionRequestHandler(handler: (peer: bigint) => boolean): void;
  /** ISteamNetworkingMessages::SendMessageToUser, returning EResult. */
  sendMessageToUser(peer: bigint, payload: Uint8Array, sendFlags: 0 | 8, channel: number): number;
  /** The host copies data and releases each SteamNetworkingMessage_t before returning. */
  receiveMessageOnChannel(
    channel: number,
  ): { readonly sender: bigint; readonly payload: Uint8Array } | undefined;
}

export interface SteamRemoteStorage {
  fileRead(path: string): Promise<Uint8Array | undefined>;
  fileWrite(path: string, data: Uint8Array): Promise<boolean>;
  fileExists(path: string): boolean;
  fileDelete(path: string): boolean;
}

export interface SteamFriends {
  /** Enumerate friends using k_EFriendFlagImmediate. */
  getFriendIds(): readonly bigint[];
  setRichPresence?(key: string, value: string): boolean;
}

export interface SteamApps {
  isSubscribedApp(appId: number): boolean;
}

export interface SteamWorkshop {
  queryItems(query: {
    readonly cursor?: string;
    readonly limit?: number;
    readonly ownerId?: bigint;
  }): Promise<{
    readonly items: readonly {
      readonly id: bigint;
      readonly title: string;
      readonly ownerId?: bigint;
      readonly description?: string;
    }[];
    readonly nextCursor?: string;
  }>;
  /** Resolve the designated payload of an installed Workshop item. */
  downloadItem(id: bigint): Promise<Uint8Array>;
  /** The host stages the payload and resolves the CreateItem/SubmitItemUpdate results. */
  publishItem?(
    item: {
      readonly id?: bigint;
      readonly title: string;
      readonly description?: string;
      readonly visibility: 0 | 1 | 2;
    },
    payload: Uint8Array,
  ): Promise<bigint>;
  deleteItem?(id: bigint): Promise<boolean>;
}

export interface SteamPlatformConfig {
  /** Maps game board IDs to existing Steamworks leaderboard API names. */
  readonly leaderboardNames?: Readonly<Record<string, string>>;
  /** Maps game entitlement IDs to Steam AppIds. */
  readonly entitlementAppIds?: Readonly<Record<string, number>>;
  /** Published Steam rich-presence localization token, such as #GameStatus. */
  readonly richPresenceDisplayToken?: string;
}

const maximumSignedInteger = 0x7fff_ffff;
const maximumUnsignedId = 0xffff_ffff_ffff_ffffn;

function isSteamId(steamId: bigint): boolean {
  return steamId > 0n && steamId <= maximumUnsignedId;
}

function nonnegativeInteger(number: number, name: string) {
  if (!Number.isInteger(number) || number < 0 || number > maximumSignedInteger) {
    throw new RangeError(`Steam ${name} must be a nonnegative 32-bit integer`);
  }
}

function steamPlayer(bridge: SteamworksBridge): PlayerIdentity | undefined {
  const steamId = bridge.getSteamId();
  if (!isSteamId(steamId)) return undefined;
  const displayName = bridge.getPersonaName();
  return { id: steamId.toString(), ...(displayName && { displayName }) };
}

function createLeaderboards(
  bridge: SteamworksBridge,
  stats: SteamUserStats,
  names: Readonly<Record<string, string>>,
): LeaderboardService {
  const opened = new Map<string, Promise<SteamLeaderboard | undefined>>();
  let uploads = Promise.resolve();

  async function getBoard(board: LeaderboardDefinition) {
    const name = (Object.hasOwn(names, board.id) ? names[board.id] : board.id) ?? "";
    if (!name || name.includes("\0"))
      throw new Error(`Invalid Steam leaderboard name for "${board.id}"`);
    let found = opened.get(name);
    if (!found) {
      found = stats.findLeaderboard(name);
      opened.set(name, found);
    }
    let leaderboard: SteamLeaderboard | undefined;
    try {
      leaderboard = await found;
    } catch (error) {
      if (opened.get(name) === found) opened.delete(name);
      throw error;
    }
    if (!leaderboard || leaderboard.handle <= 0n || leaderboard.handle > maximumUnsignedId) {
      if (opened.get(name) === found) opened.delete(name);
      throw new Error(`Steam leaderboard "${name}" was not found`);
    }
    if (
      leaderboard.sort !== (board.order === "ascending" ? 1 : 2) ||
      leaderboard.display !== (board.display === "milliseconds" ? 3 : 1)
    ) {
      throw new Error(`Steam leaderboard "${name}" has a different sort order or display type`);
    }
    return leaderboard.handle;
  }

  async function listEntries(board: LeaderboardDefinition, query: LeaderboardQuery) {
    if (query.scope === "around-player") {
      nonnegativeInteger(query.before, "entries before player");
      nonnegativeInteger(query.after, "entries after player");
      nonnegativeInteger(query.before + 1 + query.after, "leaderboard range");
      const steamId = bridge.getSteamId();
      if (!isSteamId(steamId)) return [];
      const entries = await stats.downloadLeaderboardEntries(
        await getBoard(board),
        1,
        0 - query.before,
        query.after,
      );
      if (bridge.getSteamId() !== steamId) return [];
      const sorted = [...entries].sort((left, right) => left.rank - right.rank);
      const self = sorted.findIndex((entry) => entry.steamId === steamId);
      if (self < 0) return [];
      // Steam fills an equivalent number of rows at the ends of the board.
      return sorted.slice(Math.max(0, self - query.before), self + query.after + 1);
    }

    nonnegativeInteger(query.offset, "leaderboard offset");
    nonnegativeInteger(query.limit, "leaderboard limit");
    nonnegativeInteger(query.offset + query.limit, "leaderboard range");
    if (query.limit === 0) return [];
    const handle = await getBoard(board);
    if (query.scope === "global") {
      // Steam uses inclusive, one-based ranks.
      return stats.downloadLeaderboardEntries(
        handle,
        0,
        query.offset + 1,
        query.offset + query.limit,
      );
    }
    const entries = await stats.downloadLeaderboardEntries(handle, 2, 0, 0);
    return [...entries]
      .sort((left, right) => left.rank - right.rank)
      .slice(query.offset, query.offset + query.limit);
  }

  return {
    scopes: ["global", "friends", "around-player"],
    async list(board, query) {
      return (await listEntries(board, query)).map((entry) => ({
        playerId: entry.steamId.toString(),
        displayName: bridge.getFriendPersonaName(entry.steamId),
        rank: entry.rank,
        score: entry.score,
      }));
    },
    async submitBest(board, score) {
      if (!int32(score)) {
        throw new RangeError("Steam leaderboard scores must be signed 32-bit integers");
      }
      const steamId = bridge.getSteamId();
      if (!isSteamId(steamId)) throw new Error("Steam has no active player");
      const upload = uploads.then(async () => {
        const handle = await getBoard(board);
        if (bridge.getSteamId() !== steamId)
          throw new Error("The Steam player changed before score upload");
        if (!(await stats.uploadLeaderboardScore(handle, 1, score))) {
          throw new Error(`Steam rejected the score for leaderboard "${board.id}"`);
        }
      });
      // Steam accepts one score upload at a time across all boards.
      uploads = upload.catch(() => {});
      await upload;
    },
  };
}

function parseSteamId(id: string): bigint {
  if (/^[1-9][0-9]{0,19}$/u.test(id)) {
    const value = BigInt(id);
    if (isSteamId(value)) return value;
  }
  throw new TypeError("Expected a decimal Steam uint64 ID");
}

function steamIdentity(bridge: SteamworksBridge, id: bigint): PlayerIdentity {
  const displayName = bridge.getFriendPersonaName(id);
  return { id: id.toString(), ...(displayName && { displayName }) };
}

function int32(value: number): boolean {
  return (
    Number.isInteger(value) && value >= -maximumSignedInteger - 1 && value <= maximumSignedInteger
  );
}

function createProgression(stats: SteamProgression): ProgressionService {
  return {
    async request() {
      if (stats.requestCurrentStats?.() === false)
        throw new Error("Steam refused the stats request");
    },
    getStat(id, kind) {
      return kind === "integer" ? stats.getStatInt(id) : stats.getStatFloat(id);
    },
    setStat(id, kind, value) {
      if (kind === "integer") return int32(value) && stats.setStatInt(id, value);
      return Number.isFinite(Math.fround(value)) && stats.setStatFloat(id, value);
    },
    getAchievement: (id) => stats.getAchievement(id),
    unlock: (id) => stats.setAchievement(id),
    store: () => stats.storeStats(),
    onStored: (listener) => stats.onUserStatsStored((result) => listener(result === 1)),
  };
}

const steamLobbyTypes = { private: 0, friends: 1, public: 2 } as const satisfies Record<
  LobbyVisibility,
  number
>;

function createLobbies(bridge: SteamworksBridge, matchmaking: SteamMatchmaking): LobbyService {
  let activePublicSearch: Promise<readonly bigint[]> | undefined;

  async function readLobby(id: bigint) {
    const lobby = await matchmaking.getLobby(id);
    if (!lobby || lobby.id !== id) return undefined;
    const { ownerId, memberCount, capacity } = lobby;
    return {
      id: lobby.id.toString(),
      memberCount,
      ...(ownerId !== undefined && isSteamId(ownerId) && { ownerId: ownerId.toString() }),
      ...(capacity !== undefined && { capacity }),
    };
  }

  const { getLobbyData, setLobbyData, inviteUserToLobby, sendLobbyChatMessage, onLobbyEvent } =
    matchmaking;
  return {
    async create({ visibility, capacity = 8 }) {
      if (!Number.isInteger(capacity) || capacity < 1 || capacity > 250) {
        throw new RangeError("Steam lobbies support 1 to 250 members");
      }
      const lobby = await matchmaking.createLobby(steamLobbyTypes[visibility], capacity);
      if (lobby === undefined || !isSteamId(lobby))
        throw new Error("Steam could not create the lobby");
      return lobby.toString();
    },
    async find(options) {
      let ids: readonly bigint[];
      if (options?.friendsOnly) {
        if (!matchmaking.getFriendLobbyIds)
          throw new Error("Steam friend lobby discovery is unavailable");
        ids = matchmaking.getFriendLobbyIds();
      } else {
        // RequestLobbyList cancels an outstanding search when a new one starts.
        activePublicSearch ??= matchmaking.requestLobbyList().finally(() => {
          activePublicSearch = undefined;
        });
        ids = await activePublicSearch;
      }
      const lobbies = await Promise.all([...new Set(ids)].filter(isSteamId).map(readLobby));
      return lobbies.filter((lobby) => lobby !== undefined);
    },
    async get(id) {
      return readLobby(parseSteamId(id));
    },
    async join(id) {
      const result = await matchmaking.joinLobby(parseSteamId(id));
      if (result !== 1) throw new Error(`Steam lobby join failed (${result})`);
    },
    async leave(id) {
      matchmaking.leaveLobby(parseSteamId(id));
    },
    members(id) {
      return matchmaking
        .getLobbyMembers(parseSteamId(id))
        .filter(isSteamId)
        .map((member) => steamIdentity(bridge, member));
    },
    ...(getLobbyData && {
      getMetadata: (id: string, key: string) =>
        getLobbyData.call(matchmaking, parseSteamId(id), key) || undefined,
    }),
    ...(setLobbyData && {
      setMetadata: (id: string, key: string, value: string) =>
        setLobbyData.call(matchmaking, parseSteamId(id), key, value),
    }),
    ...(inviteUserToLobby && {
      async invite(id: string, playerId: string) {
        if (!inviteUserToLobby.call(matchmaking, parseSteamId(id), parseSteamId(playerId))) {
          throw new Error("Steam declined the lobby invitation");
        }
      },
    }),
    ...(sendLobbyChatMessage && {
      sendMessage: (id: string, text: string) =>
        sendLobbyChatMessage.call(matchmaking, parseSteamId(id), text),
    }),
    ...(onLobbyEvent && {
      subscribe: (listener: (event: LobbyEvent) => void) =>
        onLobbyEvent.call(matchmaking, (event) => {
          if (!isSteamId(event.lobbyId)) return;
          const lobbyId = event.lobbyId.toString();
          switch (event.type) {
            case "lobby-entered":
              listener({ type: "joined", lobbyId });
              break;
            case "lobby-left":
              listener({ type: "left", lobbyId });
              break;
            case "chat-update":
              listener({ type: "members-changed", lobbyId });
              break;
            case "data-update":
              listener({ type: "metadata-changed", lobbyId });
              break;
            case "invite":
              if (isSteamId(event.steamId))
                listener({ type: "invite", lobbyId, from: steamIdentity(bridge, event.steamId) });
              break;
            case "chat-message":
              if (isSteamId(event.steamId)) {
                listener({
                  type: "message",
                  lobbyId,
                  from: steamIdentity(bridge, event.steamId),
                  text: event.text,
                });
              }
          }
        }),
    }),
  };
}

function createPeers(
  bridge: SteamworksBridge,
  matchmaking: SteamMatchmaking,
  networking: SteamNetworkingMessages,
): PeerMessageService {
  const isActivePeer = (peer: bigint) => {
    const local = bridge.getSteamId();
    return (
      isSteamId(local) &&
      isSteamId(peer) &&
      peer !== local &&
      matchmaking.getJoinedLobbyIds().some((id) => {
        const members = matchmaking.getLobbyMembers(id);
        return members.includes(local) && members.includes(peer);
      })
    );
  };
  networking.setSessionRequestHandler(isActivePeer);

  // Limit the time spent discarding queued packets after a member leaves.
  const discardedMessageLimit = 32;
  return {
    maxPayloadSize: () => networking.maxMessageSize,
    send(playerId, channel, payload, reliable) {
      nonnegativeInteger(channel, "message channel");
      const peer = parseSteamId(playerId);
      if (payload.byteLength > networking.maxMessageSize || !isActivePeer(peer)) return false;
      return networking.sendMessageToUser(peer, payload, reliable ? 8 : 0, channel) === 1;
    },
    receive(channel) {
      nonnegativeInteger(channel, "message channel");
      for (let index = 0; index < discardedMessageLimit; index += 1) {
        const message = networking.receiveMessageOnChannel(channel);
        if (!message) return undefined;
        if (
          message.payload.byteLength <= networking.maxMessageSize &&
          isActivePeer(message.sender)
        ) {
          return { playerId: message.sender.toString(), payload: message.payload };
        }
      }
      return undefined;
    },
  };
}

function createCloudSaves(storage: SteamRemoteStorage): CloudSaveService {
  return {
    async read(path) {
      checkCloudPath(path);
      return storage.fileRead(path);
    },
    async write(path, data) {
      checkCloudPath(path);
      if (!(await storage.fileWrite(path, Uint8Array.from(data))))
        throw new Error("Steam rejected the cloud save");
    },
    async remove(path) {
      checkCloudPath(path);
      if (storage.fileExists(path) && !storage.fileDelete(path) && storage.fileExists(path)) {
        throw new Error("Steam could not remove the cloud save");
      }
    },
  };
}

function createSocial(
  bridge: SteamworksBridge,
  friends: SteamFriends,
  displayToken: string | undefined,
): SocialService {
  const { setRichPresence } = friends;
  return {
    async friends() {
      return friends
        .getFriendIds()
        .filter(isSteamId)
        .map((id) => steamIdentity(bridge, id));
    },
    ...(setRichPresence && {
      async setPresence(presence) {
        const entries: readonly (readonly [string, string])[] = [
          ["status", presence?.status ?? ""],
          ["details", presence?.details ?? ""],
          ...(displayToken ? [["steam_display", presence ? displayToken : ""] as const] : []),
        ];
        for (const [key, value] of entries) {
          if (!setRichPresence.call(friends, key, value))
            throw new Error(`Steam rejected rich presence key "${key}"`);
        }
      },
    }),
  };
}

function createEntitlements(
  apps: SteamApps,
  appIds: Readonly<Record<string, number>>,
): EntitlementService {
  return {
    async owns(id) {
      const appId = Object.hasOwn(appIds, id) ? appIds[id] : undefined;
      if (appId === undefined) return false;
      if (!Number.isInteger(appId) || appId < 1 || appId > 0xffff_ffff) {
        throw new RangeError(`Invalid Steam AppId for entitlement "${id}"`);
      }
      return apps.isSubscribedApp(appId);
    },
  };
}

const steamWorkshopVisibility = { public: 0, friends: 1, private: 2 } as const;

function createWorkshop(workshop: SteamWorkshop): UserContentService {
  const { publishItem, deleteItem } = workshop;
  return {
    async list({ cursor, limit, ownerId } = {}) {
      if (limit !== undefined) nonnegativeInteger(limit, "Workshop item limit");
      if (limit === 0) return { items: [] };
      const page = await workshop.queryItems({
        ...(cursor !== undefined && { cursor }),
        ...(limit !== undefined && { limit }),
        ...(ownerId !== undefined && { ownerId: parseSteamId(ownerId) }),
      });
      const items = page.items
        .filter(({ id }) => isSteamId(id))
        .map(({ id, title, ownerId, description }) => ({
          id: id.toString(),
          title,
          ...(ownerId !== undefined && isSteamId(ownerId) && { ownerId: ownerId.toString() }),
          ...(description !== undefined && { description }),
        }));
      return { items, ...(page.nextCursor !== undefined && { nextCursor: page.nextCursor }) };
    },
    async download(id) {
      return workshop.downloadItem(parseSteamId(id));
    },
    ...(publishItem && {
      async publish({ id, title, description, visibility }, payload) {
        const item = await publishItem.call(
          workshop,
          {
            title,
            visibility: steamWorkshopVisibility[visibility],
            ...(id !== undefined && { id: parseSteamId(id) }),
            ...(description !== undefined && { description }),
          },
          Uint8Array.from(payload),
        );
        if (!isSteamId(item)) throw new Error("Steam returned an invalid Workshop item ID");
        return item.toString();
      },
    }),
    ...(deleteItem && {
      async remove(id: string) {
        if (!(await deleteItem.call(workshop, parseSteamId(id))))
          throw new Error("Steam could not remove the Workshop item");
      },
    }),
  };
}

function createServices(bridge: SteamworksBridge, config: SteamPlatformConfig) {
  const {
    userStats,
    progression,
    matchmaking,
    networking,
    remoteStorage,
    friends,
    apps,
    workshop,
  } = bridge;
  return {
    currentPlayer: () => steamPlayer(bridge),
    ...(userStats && {
      leaderboards: createLeaderboards(bridge, userStats, config.leaderboardNames ?? {}),
    }),
    ...(progression && { progression: createProgression(progression) }),
    ...(matchmaking && { lobbies: createLobbies(bridge, matchmaking) }),
    ...(matchmaking &&
      networking && { peerMessages: createPeers(bridge, matchmaking, networking) }),
    ...(remoteStorage && { cloudSaves: createCloudSaves(remoteStorage) }),
    ...(friends && { social: createSocial(bridge, friends, config.richPresenceDisplayToken) }),
    ...(apps &&
      config.entitlementAppIds && {
        entitlements: createEntitlements(apps, config.entitlementAppIds),
      }),
    ...(workshop && { ugc: createWorkshop(workshop) }),
  };
}

export function steamPlugin(
  bridge: SteamworksBridge | undefined,
  config: SteamPlatformConfig = {},
): PlatformPlugin {
  if (!bridge) return { id: "steam", create: () => ({}) };
  let services: ReturnType<typeof createServices> | undefined;
  return { id: "steam", create: () => (services ??= createServices(bridge, config)) };
}
