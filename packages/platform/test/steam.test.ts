import { expect, test, vi } from "vitest";
import { createPlatform } from "../src/index.js";
import type { LeaderboardDefinition, LobbyEvent } from "../src/index.js";
import { steamPlugin } from "../src/steam.js";
import type {
  SteamLobbyEvent,
  SteamMatchmaking,
  SteamNetworkingMessages,
  SteamUserStats,
  SteamworksBridge,
} from "../src/steam.js";

const localId = 76561198120000001n;
const friendId = 76561198120000002n;
const outsiderId = 76561198120000003n;
const lobbyId = 109775241000000001n;
const boardId = 45612312312312312n;
const board: LeaderboardDefinition = { id: "track", order: "ascending", display: "milliseconds" };
const rows = [
  { steamId: localId, rank: 1, score: 55000 },
  { steamId: friendId, rank: 2, score: 55500 },
  { steamId: outsiderId, rank: 3, score: 60000 },
];

function client(capabilities: Partial<SteamworksBridge> = {}): SteamworksBridge {
  return {
    getSteamId: () => localId,
    getPersonaName: () => "Driver",
    getFriendPersonaName: (id) => (id === friendId ? "Friend" : ""),
    ...capabilities,
  };
}

function matchmaking(overrides: Partial<SteamMatchmaking> = {}): SteamMatchmaking {
  return {
    createLobby: async () => lobbyId,
    requestLobbyList: async () => [lobbyId],
    getLobby: async (id) => ({ id, ownerId: localId, memberCount: 2, capacity: 8 }),
    joinLobby: async () => 1,
    leaveLobby: () => {},
    getJoinedLobbyIds: () => [lobbyId],
    getLobbyMembers: () => [localId, friendId],
    ...overrides,
  };
}

function rankings(overrides: Partial<SteamUserStats> = {}): SteamUserStats {
  return {
    findLeaderboard: async () => ({ handle: boardId, sort: 1, display: 3 }),
    downloadLeaderboardEntries: async () => rows,
    uploadLeaderboardScore: async () => true,
    ...overrides,
  };
}

test("Steam remains optional and current identity preserves uint64 precision", () => {
  expect(createPlatform({ backend: "steam" }, [steamPlugin(undefined)])).toEqual({
    backend: "steam",
  });
  const empty = steamPlugin(client({ getSteamId: () => 0n }));
  expect(createPlatform({ backend: "steam" }, [empty]).currentPlayer!()).toBeUndefined();
  const player = createPlatform({ backend: "steam" }, [steamPlugin(client())]).currentPlayer!();
  expect(player).toEqual({ id: localId.toString(), displayName: "Driver" });
  expect(
    createPlatform({ backend: "steam" }, [steamPlugin(client())]).peerMessages,
  ).toBeUndefined();
});

test("Steam rankings map global, friends and around-player ranges", async () => {
  const findLeaderboard = vi.fn(rankings().findLeaderboard);
  const downloadLeaderboardEntries = vi.fn(async (_: bigint, scope: number) =>
    scope === 2 ? [rows[1]!, rows[0]!] : rows,
  );
  const plugin = steamPlugin(
    client({ userStats: rankings({ findLeaderboard, downloadLeaderboardEntries }) }),
    {
      leaderboardNames: { track: "Lap time" },
    },
  );
  const leaderboards = createPlatform({ backend: "steam" }, [plugin]).leaderboards!;
  expect(leaderboards.scopes).toEqual(["global", "friends", "around-player"]);
  await Promise.all([
    leaderboards.list(board, { scope: "global", offset: 9, limit: 10 }),
    leaderboards.list(board, { scope: "global", offset: 0, limit: 1 }),
  ]);
  const friends = await leaderboards.list(board, { scope: "friends", offset: 1, limit: 1 });
  const around = await leaderboards.list(board, { scope: "around-player", before: 1, after: 1 });
  expect(findLeaderboard.mock.calls).toEqual([["Lap time"]]);
  expect(downloadLeaderboardEntries.mock.calls).toEqual([
    [boardId, 0, 10, 19],
    [boardId, 0, 1, 1],
    [boardId, 2, 0, 0],
    [boardId, 1, -1, 1],
  ]);
  expect(friends).toEqual([
    { playerId: friendId.toString(), displayName: "Friend", rank: 2, score: 55500 },
  ]);
  expect(around.map(({ playerId }) => playerId)).toEqual([localId.toString(), friendId.toString()]);
  await expect(leaderboards.list(board, { scope: "global", offset: -1, limit: 1 })).rejects.toThrow(
    RangeError,
  );
  await expect(
    leaderboards.list({ ...board, order: "descending" }, { scope: "global", offset: 0, limit: 1 }),
  ).rejects.toThrow("different sort order");
});

test("Steam retries a failed lookup and requires successful KeepBest acknowledgments", async () => {
  const findLeaderboard = vi
    .fn(rankings().findLeaderboard)
    .mockRejectedValueOnce(new Error("offline"));
  const uploadLeaderboardScore = vi
    .fn(rankings().uploadLeaderboardScore)
    .mockResolvedValueOnce(false);
  const stats = rankings({ findLeaderboard, uploadLeaderboardScore });
  const leaderboards = createPlatform({ backend: "steam" }, [
    steamPlugin(client({ userStats: stats })),
  ]).leaderboards!;
  await expect(leaderboards.submitBest(board, 55500)).rejects.toThrow("offline");
  await expect(leaderboards.submitBest(board, 55499)).rejects.toThrow("Steam rejected the score");
  await leaderboards.submitBest(board, 55498);
  await expect(leaderboards.submitBest(board, 2 ** 31)).rejects.toThrow(RangeError);
  expect(findLeaderboard.mock.calls).toEqual([["track"], ["track"]]);
  expect(uploadLeaderboardScore.mock.calls).toEqual([
    [boardId, 1, 55499],
    [boardId, 1, 55498],
  ]);
});

test("Steam serializes uploads and discards a queued score if the account changes", async () => {
  let id = localId;
  let finishUpload!: (success: boolean) => void;
  const pending = new Promise<boolean>((resolve) => {
    finishUpload = resolve;
  });
  let announceUpload!: () => void;
  const started = new Promise<void>((resolve) => {
    announceUpload = resolve;
  });
  const uploadLeaderboardScore = vi.fn(
    (..._args: Parameters<SteamUserStats["uploadLeaderboardScore"]>) => {
      announceUpload();
      return pending;
    },
  );
  const plugin = steamPlugin(
    client({ getSteamId: () => id, userStats: rankings({ uploadLeaderboardScore }) }),
  );
  const leaderboards = createPlatform({ backend: "steam" }, [plugin]).leaderboards!;
  const first = leaderboards.submitBest(board, 55300);
  const second = leaderboards.submitBest(board, 55200);
  await started;
  expect(uploadLeaderboardScore.mock.calls).toEqual([[boardId, 1, 55300]]);
  id = friendId;
  finishUpload(true);
  await first;
  await expect(second).rejects.toThrow("player changed");
  expect(uploadLeaderboardScore).toHaveBeenCalledTimes(1);
});

test("Steam progression maps typed stats and reports persistence from UserStatsStored", async () => {
  let stored: ((result: number) => void) | undefined;
  const getStatInt = vi.fn(() => 42);
  const getStatFloat = vi.fn(() => 1.5);
  const setStatInt = vi.fn(() => true);
  const setStatFloat = vi.fn(() => true);
  const setAchievement = vi.fn(() => true);
  const storeStats = vi.fn(() => true);
  const onUserStatsStored = (listener: (result: number) => void) => {
    stored = listener;
    return () => {
      stored = undefined;
    };
  };
  const mockClient = client({
    progression: {
      requestCurrentStats: () => true,
      getStatInt,
      getStatFloat,
      setStatInt,
      setStatFloat,
      getAchievement: () => false,
      setAchievement,
      storeStats,
      onUserStatsStored,
    },
  });
  const progression = createPlatform({ backend: "steam" }, [steamPlugin(mockClient)]).progression!;
  await progression.request();
  expect(progression.getStat("wins", "integer")).toBe(42);
  expect(progression.getStat("distance", "float")).toBe(1.5);
  expect(progression.setStat("wins", "integer", 45)).toBe(true);
  expect(progression.setStat("wins", "integer", NaN)).toBe(false);
  expect(progression.setStat("distance", "float", 0.5)).toBe(true);
  expect(progression.setStat("distance", "float", Number.MAX_VALUE)).toBe(false);
  expect(progression.getAchievement("win")).toBe(false);
  expect(progression.unlock("win")).toBe(true);
  expect(setStatInt.mock.calls).toEqual([["wins", 45]]);
  expect(setStatFloat.mock.calls).toEqual([["distance", 0.5]]);
  expect(setAchievement.mock.calls).toEqual([["win"]]);
  const listener = vi.fn(() => {});
  const off = progression.onStored(listener);
  expect(progression.store()).toBe(true);
  expect(listener).not.toHaveBeenCalled();
  stored?.(1);
  stored?.(2);
  off();
  expect(listener.mock.calls).toEqual([[true], [false]]);
  expect(stored).toBeUndefined();
});

test("Steam lobby visibility, results, friends, metadata, and callbacks map explicitly", async () => {
  let callback: ((event: SteamLobbyEvent) => void) | undefined;
  const createLobby = vi.fn(matchmaking().createLobby);
  const joinLobby = vi.fn(matchmaking().joinLobby).mockResolvedValueOnce(2);
  const leaveLobby = vi.fn(matchmaking().leaveLobby);
  const native = matchmaking({
    createLobby,
    joinLobby,
    leaveLobby,
    getFriendLobbyIds: () => [lobbyId, lobbyId],
    getLobbyData: (_id, key) => (key === "region" ? "north" : ""),
    setLobbyData: () => true,
    inviteUserToLobby: () => true,
    sendLobbyChatMessage: () => true,
    onLobbyEvent: (listener) => {
      callback = listener;
      return () => {
        callback = undefined;
      };
    },
  });
  const lobby = createPlatform({ backend: "steam" }, [
    steamPlugin(client({ matchmaking: native })),
  ]).lobbies!;
  const id = lobbyId.toString();
  expect(await lobby.create({ visibility: "private" })).toBe(id);
  expect(await lobby.create({ visibility: "friends", capacity: 6 })).toBe(id);
  expect(await lobby.create({ visibility: "public", capacity: 10 })).toBe(id);
  expect(createLobby.mock.calls).toEqual([
    [0, 8],
    [1, 6],
    [2, 10],
  ]);
  await expect(lobby.create({ visibility: "public", capacity: 251 })).rejects.toThrow(RangeError);
  await expect(lobby.join(id)).rejects.toThrow("join failed (2)");
  await lobby.join(id);
  expect(joinLobby.mock.calls).toEqual([[lobbyId], [lobbyId]]);
  expect(await lobby.find({ friendsOnly: true })).toEqual([
    { id, ownerId: localId.toString(), memberCount: 2, capacity: 8 },
  ]);
  expect(lobby.members(id).map(({ id }) => id)).toEqual([localId.toString(), friendId.toString()]);
  expect(lobby.getMetadata!(id, "region")).toBe("north");
  expect(lobby.getMetadata!(id, "bad")).toBeUndefined();
  expect(lobby.setMetadata!(id, "region", "west")).toBe(true);
  expect(lobby.sendMessage!(id, "Hi")).toBe(true);
  await lobby.invite!(id, friendId.toString());
  const listener = vi.fn((_event: LobbyEvent) => {});
  const off = lobby.subscribe!(listener);
  callback?.({ type: "chat-update", lobbyId });
  callback?.({ type: "invite", lobbyId, steamId: friendId });
  expect(listener.mock.calls).toEqual([
    [{ type: "members-changed", lobbyId: id }],
    [{ type: "invite", lobbyId: id, from: { id: friendId.toString(), displayName: "Friend" } }],
  ]);
  off();
  expect(callback).toBeUndefined();
  await lobby.leave(id);
  expect(leaveLobby.mock.calls).toEqual([[lobbyId]]);
});

test("Steam merges concurrent public lobby lookups and can retry after a failure", async () => {
  let fail!: (error: Error) => void;
  const pending = new Promise<readonly bigint[]>((_, reject) => {
    fail = reject;
  });
  const requestLobbyList = vi.fn(matchmaking().requestLobbyList).mockReturnValueOnce(pending);
  const plugin = steamPlugin(client({ matchmaking: matchmaking({ requestLobbyList }) }));
  const lobby = createPlatform({ backend: "steam" }, [plugin]).lobbies!;
  const first = Promise.allSettled([lobby.find(), lobby.find()]);
  expect(requestLobbyList).toHaveBeenCalledTimes(1);
  fail(new Error("offline"));
  expect((await first).map(({ status }) => status)).toEqual(["rejected", "rejected"]);
  const [a, b] = await Promise.all([lobby.find(), lobby.find()]);
  expect(requestLobbyList).toHaveBeenCalledTimes(2);
  expect(a).toEqual(b);
  expect(a[0]?.id).toBe(lobbyId.toString());
});

test("Steam peer sessions and packets are restricted to current shared lobby members", () => {
  let members = [localId, friendId];
  let admitted: ((peer: bigint) => boolean) | undefined;
  const payload = new Uint8Array([7]);
  const queue = [
    { sender: outsiderId, payload },
    { sender: friendId, payload },
  ];
  const setSessionRequestHandler = vi.fn((handler: (peer: bigint) => boolean) => {
    admitted = handler;
  });
  const sendMessageToUser = vi.fn(
    (..._args: Parameters<SteamNetworkingMessages["sendMessageToUser"]>) => 1,
  );
  const networking: SteamNetworkingMessages = {
    maxMessageSize: 8,
    setSessionRequestHandler,
    sendMessageToUser,
    receiveMessageOnChannel: () => queue.shift(),
  };
  const sdk = client({ matchmaking: matchmaking({ getLobbyMembers: () => members }), networking });
  const plugin = steamPlugin(sdk);
  expect(createPlatform({ backend: "none" }, [plugin])).toEqual({ backend: "none" });
  expect(setSessionRequestHandler).not.toHaveBeenCalled();
  const peers = createPlatform({ backend: "steam" }, [plugin]).peerMessages!;
  expect(admitted!(localId)).toBe(false);
  expect(admitted!(outsiderId)).toBe(false);
  expect(admitted!(friendId)).toBe(true);
  expect(peers.maxPayloadSize()).toBe(8);
  expect(peers.send(friendId.toString(), 3, payload, true)).toBe(true);
  expect(peers.send(friendId.toString(), 4, payload, false)).toBe(true);
  expect(peers.send(outsiderId.toString(), 3, payload, true)).toBe(false);
  expect(peers.send(friendId.toString(), 3, new Uint8Array(9), true)).toBe(false);
  expect(peers.receive(3)).toEqual({ playerId: friendId.toString(), payload });
  queue.push({ sender: friendId, payload });
  members = [localId];
  expect(admitted!(friendId)).toBe(false);
  expect(peers.receive(3)).toBeUndefined();
  expect(peers.send(friendId.toString(), 3, payload, true)).toBe(false);
  expect(sendMessageToUser.mock.calls).toEqual([
    [friendId, payload, 8, 3],
    [friendId, payload, 0, 4],
  ]);
  createPlatform({ backend: "steam" }, [plugin]);
  expect(setSessionRequestHandler).toHaveBeenCalledTimes(1);
  expect(
    createPlatform({ backend: "steam" }, [steamPlugin(client({ networking }))]).peerMessages,
  ).toBeUndefined();
});

test("Steam cloud files validate paths and report asynchronous writes and delete failures", async () => {
  const fileRead = vi.fn(async () => new Uint8Array([1]));
  const fileWrite = vi
    .fn(async (_path: string, _bytes: Uint8Array) => true)
    .mockResolvedValueOnce(false);
  const fileDelete = vi.fn(() => false);
  const storage = {
    fileRead,
    fileWrite,
    fileExists: (path: string) => path !== "missing",
    fileDelete,
  };
  const cloud = createPlatform({ backend: "steam" }, [
    steamPlugin(client({ remoteStorage: storage })),
  ]).cloudSaves!;
  await expect(cloud.read("../profile")).rejects.toThrow(TypeError);
  expect(fileRead).not.toHaveBeenCalled();
  expect(await cloud.read("profile/slot-1")).toEqual(new Uint8Array([1]));
  await expect(cloud.write("profile/slot-1", new Uint8Array([2]))).rejects.toThrow(
    "rejected the cloud save",
  );
  const data = new Uint8Array([3]);
  const queued = cloud.write("profile/slot-1", data);
  data[0] = 4;
  await queued;
  expect(fileWrite.mock.calls[1]?.[1]).toEqual(new Uint8Array([3]));
  await expect(cloud.remove("profile/slot-1")).rejects.toThrow("could not remove");
  await cloud.remove("missing");
  expect(fileDelete).toHaveBeenCalledTimes(1);
});

test("Steam friends, rich presence and app ownership keep their real identities and capabilities", async () => {
  const setRichPresence = vi.fn((_key: string, _value: string) => true);
  const isSubscribedApp = vi.fn((appId: number) => appId === 903);
  const mockClient = client({
    friends: { getFriendIds: () => [friendId, 0n], setRichPresence },
    apps: { isSubscribedApp },
  });
  const plugin = steamPlugin(mockClient, {
    entitlementAppIds: { dlc: 903 },
    richPresenceDisplayToken: "#Race",
  });
  const platform = createPlatform({ backend: "steam" }, [plugin]);
  expect(await platform.social!.friends()).toEqual([
    { id: friendId.toString(), displayName: "Friend" },
  ]);
  await platform.social!.setPresence!({ status: "Racing", details: "Halo" });
  await platform.social!.setPresence!(undefined);
  expect(setRichPresence.mock.calls).toEqual([
    ["status", "Racing"],
    ["details", "Halo"],
    ["steam_display", "#Race"],
    ["status", ""],
    ["details", ""],
    ["steam_display", ""],
  ]);
  expect(await platform.entitlements!.owns("dlc")).toBe(true);
  expect(await platform.entitlements!.owns("unconfigured")).toBe(false);
  expect(isSubscribedApp.mock.calls).toEqual([[903]]);
});

test("Steam Workshop preserves IDs, cursors and payloads while keeping optional mutations explicit", async () => {
  const itemId = 123456789012345679n;
  const workshop = {
    queryItems: vi.fn(async (_query: { cursor?: string; limit?: number; ownerId?: bigint }) => ({
      items: [{ id: itemId, title: "Ghost", ownerId: friendId }],
      nextCursor: "next",
    })),
    downloadItem: vi.fn(async (_id: bigint) => new Uint8Array([5])),
    publishItem: vi.fn(async (_item: { title: string }, _bytes: Uint8Array) => itemId),
    deleteItem: vi.fn(async (_id: bigint) => false),
  };
  const platform = createPlatform({ backend: "steam" }, [steamPlugin(client({ workshop }))]);
  const ugc = platform.ugc!;
  const id = itemId.toString();
  expect(await ugc.list({ cursor: "first", limit: 5, ownerId: friendId.toString() })).toEqual({
    items: [{ id, title: "Ghost", ownerId: friendId.toString() }],
    nextCursor: "next",
  });
  expect(workshop.queryItems.mock.calls).toEqual([
    [{ cursor: "first", limit: 5, ownerId: friendId }],
  ]);
  expect(await ugc.download(id)).toEqual(new Uint8Array([5]));
  expect(
    await ugc.publish!({ id, title: "Ghost", visibility: "friends" }, new Uint8Array([5])),
  ).toBe(id);
  expect(workshop.publishItem.mock.calls).toEqual([
    [{ id: itemId, title: "Ghost", visibility: 1 }, new Uint8Array([5])],
  ]);
  await expect(ugc.remove!(id)).rejects.toThrow("could not remove");
  const readOnly = client({
    workshop: { queryItems: workshop.queryItems, downloadItem: workshop.downloadItem },
  });
  const readOnlyUgc = createPlatform({ backend: "steam" }, [steamPlugin(readOnly)]).ugc!;
  expect(readOnlyUgc.publish).toBeUndefined();
  expect(readOnlyUgc.remove).toBeUndefined();
});
