/** Limits the server enforces. The app reads them too, so it can stop people before they hit one. */
export const LIMITS = {
  itemText: 250,
  itemNote: 1000,
  itemUnit: 20,
  minQuantity: 0.01,
  maxQuantity: 9999,
  listName: 100,
  shopName: 60,
  aisle: 20,
  /** Aisles and categories in the walking order of one shop. */
  stopsPerShop: 120,
  groupName: 60,
  memberName: 40,
  /**
   * Records stored in one group: items, lists, remembered categories, stores and their aisles,
   * including deleted ones that are still kept for syncing.
   */
  rowsPerGroup: 1000,
  membersPerGroup: 50,
  groupsPerAccount: 50,
  sessionsPerAccount: 50,
  email: 254,
  changesPerMemberPerDay: 200,
  /** Each one can write as many rows as a full group. Beyond this, removed people get no copy. */
  copiesPerGroupPerDay: 10,
  opsPerPush: 50,
  /** Characters in one message to the server. */
  messageLength: 128 * 1024,
  messagesPerTenSeconds: 60,
  connectionsPerMember: 10,
} as const;

const DAY = 24 * 60 * 60 * 1000;

export const INVITE_LIFETIME = 7 * DAY;
/** How long a deleted item is kept so that devices that were offline learn about the deletion. */
export const DELETED_LIFETIME = 30 * DAY;
/** An owner or member who hasn't used the group for this long no longer counts as active. */
export const INACTIVE_AFTER = 60 * DAY;
/** How long owners can decline when a member asks to take over. */
export const TAKEOVER_NOTICE = 14 * DAY;
/** Someone who doesn't open the app for this long has to sign in again. Browsers allow 400 days. */
export const SESSION_LIFETIME = 365 * DAY;
/** A session is renewed at most this often, because each renewal is a written row. */
export const SESSION_REFRESH = 30 * DAY;
/** After a pause ends, devices come back at random times within this window. */
export const RESUME_SPREAD = 30 * 60 * 1000;
