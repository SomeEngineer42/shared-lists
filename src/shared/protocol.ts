import type { CategoryId } from "./categories";
import type { Stop } from "./layout";

/** Messages and records shared by the server, the web app and other clients. */

export type Role = "owner" | "member";
export type CategorySource = "auto" | "person";

export interface List {
  id: string;
  name: string;
  /** Whether to sort items into categories and pick amounts out of what people type. */
  shopping: boolean;
  /** The shop whose layout sorts this list. It may have been deleted since. */
  shopId: string | null;
  pos: number;
  deleted: boolean;
}

export interface Item {
  id: string;
  listId: string;
  text: string;
  /** Null when no amount was given. */
  quantity: number | null;
  /** Such as "lb" or "boxes". Empty when there is none. */
  unit: string;
  note: string;
  category: CategoryId;
  /** An automatic guess never replaces a person's choice. */
  categorySource: CategorySource;
  done: boolean;
  pos: number;
  deleted: boolean;
  /** Id of the member who added it. No longer in the member list once that person has left. */
  by: string;
}

/** The category someone in the group picked for an item name, used the next time it is added. */
export interface Choice {
  /** The item name as written by `choiceKey`. */
  id: string;
  category: CategoryId;
}

/** A store people shop at. Called a shop in the code, where a store is something that keeps data. */
export interface Shop {
  id: string;
  name: string;
  /** The walking order, as far as someone arranged it. See `stops`. */
  order: Stop[];
  deleted: boolean;
}

/** The aisle of a category or an item in one shop. */
export interface Place {
  /** Written by `placeId`. */
  id: string;
  /** Empty once someone cleared it. */
  aisle: string;
}

/**
 * One change. `at` is the sending device's clock when the person made it. A change to an id the
 * group doesn't have creates it, provided the required fields are present.
 */
export interface ListOp {
  k: "list";
  id: string;
  at: number;
  name?: string;
  shopping?: boolean;
  shopId?: string | null;
  pos?: number;
  deleted?: boolean;
}

export interface ItemOp {
  k: "item";
  id: string;
  at: number;
  listId?: string;
  text?: string;
  /**
   * What someone typed or said, such as "2 lb pasta", sent instead of the text, amount and category
   * by clients that can't work those out themselves. The server does it for them, and brings back a
   * checked-off item of that name instead of adding it again.
   */
  typed?: string;
  quantity?: number | null;
  unit?: string;
  note?: string;
  /** Always sent together with categorySource. */
  category?: CategoryId;
  categorySource?: CategorySource;
  done?: boolean;
  pos?: number;
  deleted?: boolean;
}

export interface ChoiceOp {
  k: "choice";
  id: string;
  at: number;
  category: CategoryId;
}

export interface ShopOp {
  k: "shop";
  id: string;
  at: number;
  name?: string;
  order?: Stop[];
  deleted?: boolean;
}

export interface PlaceOp {
  k: "place";
  id: string;
  at: number;
  aisle: string;
}

export type Op = ListOp | ItemOp | ChoiceOp | ShopOp | PlaceOp;

/** Records of every kind, as sent to a device. */
export interface Rows {
  lists: List[];
  items: Item[];
  choices: Choice[];
  shops: Shop[];
  places: Place[];
}

export interface Member {
  id: string;
  name: string;
  role: Role;
  /** A system such as Home Assistant rather than a person. It can use the lists and nothing else. */
  automatic?: true;
}

/** A member's request to become an owner too, because the owners are away. */
export interface Takeover {
  /** Id of the member who asked. */
  by: string;
  /** When they become an owner, unless an owner declines first. */
  at: number;
}

export interface GroupInfo {
  name: string;
  membersCanInvite: boolean;
  /** The group this is a private copy of, made when its owner was removed there. */
  copyOf?: string;
  /** No owner has used the group for so long that a member may ask to take over. */
  ownersAway?: true;
  takeover?: Takeover;
  /** Longest-standing first. */
  members: Member[];
}

/** How the server wants a device to behave, so that the service can slow down instead of failing. */
export type Pace =
  | { mode: "live" }
  /** Collect changes and send them at most this often. */
  | { mode: "batch"; ms: number }
  /** Sync when the app is opened, then disconnect. */
  | { mode: "open" }
  /** Keep changes on the device until a random moment within `spread` ms after `until`. */
  | { mode: "hold"; until: number; spread: number };

export type RejectReason = "invalid" | "full";

export type ServerMessage =
  | ({
      t: "hello";
      you: string;
      seq: number;
      /** True when the rows are everything there is, so the device must replace its copy. */
      full: boolean;
      group: GroupInfo;
      pace: Pace;
    } & Rows)
  | ({ t: "changes"; seq: number } & Rows)
  | { t: "ack"; id: number; rejected?: { index: number; reason: RejectReason }[] }
  /** None of push `id` was saved. The device keeps the changes and follows the new pace. */
  | { t: "pace"; id?: number; pace: Pace }
  | { t: "group"; group: GroupInfo };

/** `now` is the device's clock when sending, which lets the server correct a wrong clock. */
export type ClientMessage = { t: "push"; id: number; now: number; ops: Op[] };

export const CLOSE = {
  /** This device is no longer a member and must delete its copy. */
  removed: 4403,
  /** The server doesn't know the group. */
  noGroup: 4404,
  tooFast: 4429,
} as const;

export const WS_PROTOCOL = "lists.v1";
export const WS_TOKEN_PREFIX = "token.";

export interface Credentials {
  groupId: string;
  memberId: string;
  token: string;
}

/** A group someone left, and who they were in it. */
export type LeftGroup = Pick<Credentials, "groupId" | "memberId">;

export interface AccountInfo {
  name: string;
  email: string;
  groups: Credentials[];
}

export interface AccountAnswer {
  /** Whether this service offers Google sign-in. */
  google: boolean;
  /** Null when nobody is signed in on this browser. */
  account: AccountInfo | null;
  /** The account this browser was signed in to was deleted, so its lists must go from here too. */
  deleted?: true;
}

/** What an account holds besides its groups. */
export interface AccountData {
  name: string;
  email: string;
  /** Null in an export made while the service couldn't be asked. */
  created: number | null;
  /** When each signed-in browser's session was last renewed. */
  sessions: number[];
}

/** What a group holds about one member that isn't sent while syncing. */
export interface MemberData {
  joined: number;
  lastActive: number | null;
  changesToday: number;
}

export interface Invite {
  secret: string;
  expires: number;
}

export type ApiError =
  | "bad-request"
  | "not-found"
  | "forbidden"
  | "signed-out"
  | "invite-invalid"
  | "group-full"
  | "owner-active"
  | "too-many-requests";
