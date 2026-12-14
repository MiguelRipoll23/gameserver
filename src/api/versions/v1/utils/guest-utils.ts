import { GUEST_DISPLAY_NAME_PREFIX } from "../constants/guest-constants.ts";

export class GuestUtils {
  /**
   * Whether a display name belongs to the namespace reserved for guest users.
   * Any name starting with the guest prefix is reserved (case-insensitive,
   * after Unicode compatibility normalization) so look-alikes such as
   * `GUEST 1` or `Guest_1` cannot be registered either.
   */
  public static isReservedDisplayName(displayName: string): boolean {
    return displayName
      .normalize("NFKC")
      .trim()
      .toLowerCase()
      .startsWith(GUEST_DISPLAY_NAME_PREFIX.toLowerCase());
  }
}
