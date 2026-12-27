import { expect, test, vi } from "vitest";
import {
  checkCloudPath,
  createPlatform,
  type LeaderboardDefinition,
  type PlatformPlugin,
  type PlatformServices,
} from "../src/index.ts";

test("only the configured plugin initializes and handles leaderboard calls", async () => {
  const board: LeaderboardDefinition = {
    id: "halo",
    order: "ascending",
    display: "milliseconds",
  };
  const row = { playerId: "steam-player", displayName: "Pilot", rank: 1, score: 52000 };
  const list = vi.fn(async () => [row]);
  const submitBest = vi.fn(async () => {});
  class SteamServices {
    #id = "steam-player";
    currentPlayer() {
      return { id: this.#id };
    }
    get leaderboards() {
      return { scopes: ["global"] as const, list, submitBest };
    }
  }
  const steam: PlatformPlugin = {
    id: "steam",
    create: vi.fn(() => new SteamServices()),
  };
  const wavedash: PlatformPlugin = { id: "wavedash", create: vi.fn(() => ({})) };

  const platform = createPlatform({ backend: "steam" }, [steam, wavedash]);
  const query = { scope: "global", offset: 0, limit: 10 } as const;
  expect(platform.backend).toBe("steam");
  expect(platform.currentPlayer?.()?.id).toBe("steam-player");
  expect(await platform.leaderboards?.list(board, query)).toEqual([row]);
  await platform.leaderboards?.submitBest(board, 52000);
  expect(list).toHaveBeenCalledWith(board, query);
  expect(submitBest).toHaveBeenCalledWith(board, 52000);
  expect(steam.create).toHaveBeenCalledOnce();
  expect(wavedash.create).not.toHaveBeenCalled();
});

test("offline and unavailable providers expose only the capabilities they have", () => {
  const create = vi.fn(() => ({}));
  const plugin = { id: "wavedash", create };
  expect(createPlatform({ backend: "none" }, [plugin])).toEqual({ backend: "none" });
  expect(create).not.toHaveBeenCalled();
  expect(createPlatform({ backend: "wavedash" }, [plugin])).toEqual({ backend: "wavedash" });
  expect(create).toHaveBeenCalledOnce();
});

test("configuration errors never silently select another provider", () => {
  expect(() => createPlatform({ backend: "steam" })).toThrow(
    'Platform backend "steam" is not registered',
  );
  const plugin = { id: "wavedash", create: () => ({}) };
  expect(() => createPlatform({ backend: "none" }, [plugin, plugin])).toThrow(
    'Duplicate platform backend "wavedash"',
  );
  expect(() => createPlatform({ backend: "none" }, [{ ...plugin, id: "none" }])).toThrow(
    'The platform backend "none" is reserved',
  );
});

test("forwards only the services supplied by the selected backend", () => {
  const progression = {
    request: async () => {},
    getStat: () => 4,
    setStat: () => true,
    getAchievement: () => false,
    unlock: () => true,
    store: () => true,
    onStored: () => () => {},
  };
  const cloudSaves = {
    read: async () => new Uint8Array([3]),
    write: async () => {},
    remove: async () => {},
  };
  const services: PlatformServices = {
    progression,
    cloudSaves,
    social: { friends: async () => [] },
    entitlements: { owns: async () => false },
    lobbies: {
      create: async () => "lobby",
      find: async () => [],
      get: async () => undefined,
      join: async () => {},
      leave: async () => {},
      members: () => [],
    },
    peerMessages: { maxPayloadSize: () => 900, send: () => true, receive: () => undefined },
    ugc: { list: async () => ({ items: [] }), download: async () => new Uint8Array() },
  };
  const platform = createPlatform({ backend: "test" }, [{ id: "test", create: () => services }]);
  for (const [name, service] of Object.entries(services)) {
    expect(platform[name as keyof PlatformServices]).toBe(service);
  }
  expect(platform.leaderboards).toBeUndefined();
  expect(platform.currentPlayer).toBeUndefined();
});

test("save paths stay relative and cannot escape a provider's save space", () => {
  for (const path of ["profile.json", "slots/slot 1.json", "garage/café.bin"]) {
    expect(() => checkCloudPath(path)).not.toThrow();
  }
  for (const path of ["", "/save", "a/../b", "a/./b", "a//b", "a/", "C:/data", "a\\b", "a\nfile"]) {
    expect(() => checkCloudPath(path)).toThrow(TypeError);
  }
});
