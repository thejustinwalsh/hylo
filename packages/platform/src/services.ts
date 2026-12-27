import type { PlayerIdentity } from "./index.js";

export type StatKind = "integer" | "float";

export interface ProgressionService {
  /** Request a refresh. A provider can finish hydration after accepting the request. */
  request(): Promise<void>;
  getStat(id: string, kind: StatKind): number | undefined;
  setStat(id: string, kind: StatKind, value: number): boolean;
  getAchievement(id: string): boolean | undefined;
  unlock(id: string): boolean;
  /** Submit staged changes. Persistence is reported separately through onStored. */
  store(): boolean;
  onStored(listener: (success: boolean) => void): () => void;
}

export type LobbyVisibility = "public" | "friends" | "private";

export interface LobbyOptions {
  readonly visibility: LobbyVisibility;
  readonly capacity?: number;
}

export interface LobbyQuery {
  readonly friendsOnly?: boolean;
}

export interface Lobby {
  readonly id: string;
  readonly ownerId?: string;
  readonly memberCount: number;
  readonly capacity?: number;
}

export type LobbyEvent =
  | {
      readonly type: "joined" | "members-changed" | "metadata-changed" | "left";
      readonly lobbyId: string;
    }
  | { readonly type: "invite"; readonly lobbyId: string; readonly from: PlayerIdentity }
  | {
      readonly type: "message";
      readonly lobbyId: string;
      readonly from: PlayerIdentity;
      readonly text: string;
    };

export interface LobbyService {
  /** Create and enter a lobby in this provider. */
  create(options: LobbyOptions): Promise<string>;
  find(options?: LobbyQuery): Promise<readonly Lobby[]>;
  get(id: string): Promise<Lobby | undefined>;
  join(id: string): Promise<void>;
  leave(id: string): Promise<void>;
  /** Current members as known by the initialized platform client. */
  members(id: string): readonly PlayerIdentity[];
  getMetadata?(id: string, key: string): string | undefined;
  setMetadata?(id: string, key: string, value: string): boolean;
  invite?(id: string, playerId: string): Promise<void>;
  sendMessage?(id: string, text: string): boolean;
  subscribe?(listener: (event: LobbyEvent) => void): () => void;
}

export interface PeerMessage {
  readonly playerId: string;
  readonly payload: Uint8Array;
}

export interface PeerMessageService {
  maxPayloadSize(): number;
  /** Queue a packet for a peer in the provider's active session. */
  send(playerId: string, channel: number, payload: Uint8Array, reliable: boolean): boolean;
  receive(channel: number): PeerMessage | undefined;
}

/** Files in the provider's per-player, per-game save space. */
export interface CloudSaveService {
  read(path: string): Promise<Uint8Array | undefined>;
  /** Accept a file into the provider's sync system. Remote sync can complete later. */
  write(path: string, bytes: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
}

export function checkCloudPath(path: string): void {
  if (
    /[:\\]/u.test(path) ||
    Array.from(path).some((character) => character < " " || character === "\u007f") ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new TypeError("Cloud save paths must be relative file paths");
  }
}

export interface Presence {
  readonly status: string;
  readonly details?: string;
}

export interface SocialService {
  friends(): Promise<readonly PlayerIdentity[]>;
  setPresence?(presence: Presence | undefined): Promise<void>;
}

export interface EntitlementService {
  /** Ownership reported by the client for UI. Server authorization is provider-specific. */
  owns(id: string): Promise<boolean>;
}

export interface UserContentItem {
  readonly id: string;
  readonly title: string;
  readonly ownerId?: string;
  readonly description?: string;
}

export interface UserContentSubmission {
  readonly id?: string;
  readonly title: string;
  readonly description?: string;
  readonly visibility: "public" | "friends" | "private";
}

export interface UserContentQuery {
  readonly cursor?: string;
  readonly limit?: number;
  readonly ownerId?: string;
}

export interface UserContentPage {
  readonly items: readonly UserContentItem[];
  readonly nextCursor?: string;
}

/** A provider community item with one game-defined binary payload. */
export interface UserContentService {
  list(options?: UserContentQuery): Promise<UserContentPage>;
  download(id: string): Promise<Uint8Array>;
  publish?(item: UserContentSubmission, payload: Uint8Array): Promise<string>;
  remove?(id: string): Promise<void>;
}
