import { ACCESS_TOKEN_EXPIRATION_SECONDS } from "./authentication-constants.ts";

// Display names starting with this prefix are reserved for guest users.
export const GUEST_DISPLAY_NAME_PREFIX = "Guest";

// Guest users are named `Guest-` followed by this many random digits.
export const GUEST_DISPLAY_NAME_DIGITS = 6;

// Maximum attempts to find an unused guest display name.
export const GUEST_NAME_GENERATION_ATTEMPTS = 5;

// Default maximum number of guest users kept in the database.
export const GUEST_DEFAULT_MAX_POOL = 1000;

// A guest can be handed to someone else only after its previous holder's
// access token (stateless, cannot be revoked) is guaranteed to have expired.
export const GUEST_RECYCLE_AFTER_SECONDS = ACCESS_TOKEN_EXPIRATION_SECONDS +
  5 * 60;
