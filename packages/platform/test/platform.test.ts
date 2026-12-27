import { expect, test, vi } from "vitest";
import { createPlatform, type LeaderboardDefinition, type PlatformPlugin } from "../src/index.ts";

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
