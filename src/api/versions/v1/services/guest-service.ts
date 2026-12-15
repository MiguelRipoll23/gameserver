import { inject, injectable } from "@needle-di/core";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { ConnInfo } from "hono/conninfo";
import { env } from "cloudflare:workers";
import { Logger } from "../../../../core/utils/logger.ts";
import { DatabaseService } from "../../../../core/services/database-service.ts";
import {
  userBansTable,
  userReportsAutomaticTable,
  userReportsManualTable,
  userRolesTable,
  userScoresTable,
  userSessionsTable,
  usersTable,
} from "../../../../db/schema.ts";
import type { UserEntity } from "../../../../db/tables/users-table.ts";
import { ServerError } from "../models/server-error.ts";
import type { AuthenticationResponse } from "../schemas/authentication-schemas.ts";
import { AuthenticationService } from "./authentication-service.ts";
import { SESSION_LIFETIME_SECONDS } from "../constants/authentication-constants.ts";
import {
  ENV_GUEST_LOGIN_ENABLED,
  ENV_GUEST_MAX_POOL,
} from "../constants/environment-constants.ts";
import {
  GUEST_DEFAULT_MAX_POOL,
  GUEST_DISPLAY_NAME_DIGITS,
  GUEST_DISPLAY_NAME_PREFIX,
  GUEST_NAME_GENERATION_ATTEMPTS,
  GUEST_RECYCLE_AFTER_SECONDS,
} from "../constants/guest-constants.ts";

/**
 * Passkey-less sign-in backed by a pool of recycled guest users.
 *
 * Guest users are persisted so their display names never collide, and are
 * handed out again once their previous holder is gone. Login is disabled
 * unless `GUEST_LOGIN_ENABLED` is exactly `"true"`.
 */
@injectable()
export class GuestService {
  constructor(
    private databaseService = inject(DatabaseService),
    private authenticationService = inject(AuthenticationService),
  ) {}

  public isEnabled(): boolean {
    return env[ENV_GUEST_LOGIN_ENABLED] === "true";
  }

  public async login(connectionInfo: ConnInfo): Promise<AuthenticationResponse> {
    if (!this.isEnabled()) {
      throw new ServerError(
        "GUEST_LOGIN_DISABLED",
        "Guest login is disabled",
        403,
      );
    }

    const user = await this.claimGuest();
    Logger.log(`Guest login as ${user.displayName}`);

    return await this.authenticationService.getResponseForUser(
      connectionInfo,
      user,
    );
  }

  private async claimGuest(): Promise<UserEntity> {
    const db = this.databaseService.get();

    const recycled = await db.transaction(async (tx) => {
      const claimed = await this.claimRecyclableGuest(tx);

      if (claimed !== null) {
        await this.resetGuestData(tx, claimed.id);
      }

      return claimed;
    });

    if (recycled !== null) {
      return recycled;
    }

    return await this.createGuest(db);
  }

  /**
   * Atomically takes the least recently used guest that nobody is holding.
   * `SKIP LOCKED` makes concurrent logins pick different guests, and bumping
   * the token version invalidates the refresh tokens of the previous holder.
   */
  private async claimRecyclableGuest(
    tx: NodePgDatabase,
  ): Promise<UserEntity | null> {
    const freshSessionSeconds = sql.raw(String(SESSION_LIFETIME_SECONDS));
    const recycleAfterSeconds = sql.raw(String(GUEST_RECYCLE_AFTER_SECONDS));

    const candidate = tx
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(
        and(
          eq(usersTable.isGuest, true),
          sql`${usersTable.guestLastActiveAt} < NOW() - (${recycleAfterSeconds} * INTERVAL '1 second')`,
          sql`NOT EXISTS (
            SELECT 1 FROM ${userSessionsTable}
            WHERE ${userSessionsTable.userId} = ${usersTable.id}
              AND ${userSessionsTable.updatedAt} >= NOW() - (${freshSessionSeconds} * INTERVAL '1 second')
          )`,
          sql`NOT EXISTS (
            SELECT 1 FROM ${userBansTable}
            WHERE ${userBansTable.userId} = ${usersTable.id}
              AND (${userBansTable.expiresAt} IS NULL OR ${userBansTable.expiresAt} > NOW())
          )`,
        ),
      )
      .orderBy(usersTable.guestLastActiveAt)
      .limit(1)
      .for("update", { skipLocked: true });

    const rows = await tx
      .update(usersTable)
      .set({
        guestLastActiveAt: new Date(),
        updatedAt: new Date(),
        tokenVersion: sql`${usersTable.tokenVersion} + 1`,
      })
      .where(inArray(usersTable.id, candidate))
      .returning();

    return rows[0] ?? null;
  }

  /** Clears what the previous holder left behind so it is not inherited. */
  private async resetGuestData(
    tx: NodePgDatabase,
    userId: string,
  ): Promise<void> {
    await tx.delete(userScoresTable).where(eq(userScoresTable.userId, userId));
    await tx.delete(userRolesTable).where(eq(userRolesTable.userId, userId));
    await tx
      .delete(userReportsManualTable)
      .where(eq(userReportsManualTable.userId, userId));
    await tx
      .delete(userReportsAutomaticTable)
      .where(eq(userReportsAutomaticTable.userId, userId));
  }

  private async createGuest(db: NodePgDatabase): Promise<UserEntity> {
    const maxPool = this.getMaxPool();
    const [{ count }] = await db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(usersTable)
      .where(eq(usersTable.isGuest, true));

    if (count >= maxPool) {
      throw new ServerError(
        "GUEST_CAPACITY_REACHED",
        "No guest accounts are available right now, please try again later",
        503,
      );
    }

    for (let attempt = 0; attempt < GUEST_NAME_GENERATION_ATTEMPTS; attempt++) {
      const rows = await db
        .insert(usersTable)
        .values({
          id: crypto.randomUUID(),
          displayName: this.generateDisplayName(),
          isGuest: true,
          guestLastActiveAt: new Date(),
        })
        .onConflictDoNothing({ target: usersTable.displayName })
        .returning();

      if (rows.length > 0) {
        return rows[0];
      }
    }

    throw new ServerError(
      "GUEST_CREATION_FAILED",
      "Failed to create a guest account",
      500,
    );
  }

  private generateDisplayName(): string {
    const min = 10 ** (GUEST_DISPLAY_NAME_DIGITS - 1);
    const range = 9 * min;
    const random = crypto.getRandomValues(new Uint32Array(1))[0];

    return `${GUEST_DISPLAY_NAME_PREFIX}-${min + (random % range)}`;
  }

  private getMaxPool(): number {
    const parsed = Number.parseInt(env[ENV_GUEST_MAX_POOL] ?? "", 10);

    return Number.isInteger(parsed) && parsed > 0
      ? parsed
      : GUEST_DEFAULT_MAX_POOL;
  }
}
