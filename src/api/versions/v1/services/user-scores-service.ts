import { inject, injectable } from "@needle-di/core";
import { Logger } from "../../../../core/utils/logger.ts";
import { CryptoService } from "./crypto-service.ts";
import { DatabaseService } from "../../../../core/services/database-service.ts";
import { NotificationService } from "./notification-service.ts";
import { NotificationChannelType } from "../enums/notification-channel-enum.ts";
import { ServerError } from "../models/server-error.ts";
import {
  GetScoresResponse,
  SaveScoresRequest,
  SaveScoresRequestSchema,
} from "../schemas/scores-schemas.ts";
import { StringPaginationParams } from "../schemas/pagination-schemas.ts";
import {
  matchesTable,
  matchUsersTable,
  userScoresTable,
  usersTable,
} from "../../../../db/schema.ts";
import { and, desc, eq, gt, lt, or, type SQL, sql } from "drizzle-orm";
import { NodePgDatabase } from "drizzle-orm/node-postgres";

@injectable()
export class UserScoresService {
  constructor(
    private cryptoService = inject(CryptoService),
    private databaseService = inject(DatabaseService),
    private notificationService = inject(NotificationService),
  ) {}

  public async list(
    params: Partial<StringPaginationParams> = {},
  ): Promise<GetScoresResponse> {
    const { cursor, limit = 20 } = params;
    const db = this.databaseService.get();

    // Build query conditions
    // Guests are disposable identities and never appear on the leaderboard
    const conditions: SQL[] = [eq(usersTable.isGuest, false)];

    // If cursor is provided, decode it and use for keyset pagination
    if (cursor !== undefined) {
      const { totalScore, id } = this.decodeCursor(cursor);
      // For ORDER BY totalScore DESC, id ASC:
      // Get records where totalScore < cursorScore OR (totalScore = cursorScore AND id > cursorId)
      conditions.push(
        or(
          lt(userScoresTable.totalScore, totalScore),
          and(
            eq(userScoresTable.totalScore, totalScore),
            gt(userScoresTable.id, id),
          ),
        )!,
      );
    }

    // Get one extra item to determine if there are more results
    const scores = await db
      .select({
        id: userScoresTable.id,
        userId: userScoresTable.userId,
        userDisplayName: usersTable.displayName,
        totalScore: userScoresTable.totalScore,
      })
      .from(userScoresTable)
      .innerJoin(usersTable, eq(userScoresTable.userId, usersTable.id))
      .where(and(...conditions))
      .orderBy(desc(userScoresTable.totalScore), userScoresTable.id)
      .limit(limit + 1);

    // Remove the extra item and use it to determine if there are more results
    const hasNextPage = scores.length > limit;
    const results = scores.slice(0, limit);

    return {
      results: results.map((score) => ({
        userId: score.userId,
        userDisplayName: score.userDisplayName,
        totalScore: score.totalScore,
      })),
      nextCursor: hasNextPage
        ? this.encodeCursor(
          results[results.length - 1].totalScore,
          results[results.length - 1].id,
        )
        : undefined,
      hasMore: hasNextPage,
    };
  }

  public async save(userId: string, body: ArrayBuffer): Promise<void> {
    // Check if user is hosting a match and get the match ID
    const matchId = await this.getHostedMatchId(userId);

    const request = await this.parseAndValidateSaveRequest(userId, body);
    Logger.debug("SaveScoresRequest", request);

    // Use database transaction to ensure atomicity
    const db = this.databaseService.get();
    let notification: string | null = null;

    try {
      await db.transaction(async (tx) => {
        // Validate non-host players are part of the match within transaction to prevent TOCTOU
        await this.validateNonHostPlayers(tx, userId, matchId, request);

        // Update all player scores within the same transaction
        for (const playerScore of request) {
          const message = await this.updateWithTransaction(
            tx,
            playerScore.userId,
            playerScore.totalScore,
          );
          if (message) {
            notification = message;
          }
        }
      });

      // Only dispatch notification if the transaction committed successfully
      if (notification) {
        await this.notificationService.notify(
          NotificationChannelType.Global,
          notification,
        );
      }
    } catch (error) {
      Logger.error("Failed to update scores in transaction:", error);
      // Notifications are not dispatched on transaction failure
      throw new ServerError(
        "SCORE_UPDATE_FAILED",
        "Failed to update player scores",
        500,
      );
    }
  }

  /**
   * Sets the total score for a user, creating the score entry if it does not
   * exist or overwriting the existing value.
   * @param userId The ID of the user whose score should be updated
   * @param totalScore The new total score
   * @throws ServerError if the user does not exist
   */
  public async updateScore(userId: string, totalScore: number): Promise<void> {
    const db = this.databaseService.get();

    try {
      await db.transaction(async (tx) => {
        // Check if the user exists to fail with a clean 404 before upserting
        const users = await tx
          .select({ id: usersTable.id })
          .from(usersTable)
          .where(eq(usersTable.id, userId))
          .limit(1);

        if (users.length === 0) {
          throw new ServerError("USER_NOT_FOUND", "User not found", 404);
        }

        // Upsert: insert the score or overwrite the existing value
        await tx
          .insert(userScoresTable)
          .values({ userId, totalScore })
          .onConflictDoUpdate({
            target: userScoresTable.userId,
            set: { totalScore },
          });
      });
    } catch (error) {
      if (error instanceof ServerError) throw error;
      Logger.error("Failed to update user score:", error);
      throw new ServerError(
        "DATABASE_ERROR",
        "Failed to update user score",
        500,
      );
    }
  }

  /**
   * Gets the match ID for the match hosted by the user
   * @param userId The ID of the user
   * @returns The match ID
   * @throws ServerError if the user is not hosting a match
   */
  private async getHostedMatchId(userId: string): Promise<number> {
    const db = this.databaseService.get();

    const hostedMatches = await db
      .select({ id: matchesTable.id })
      .from(matchesTable)
      .where(eq(matchesTable.hostUserId, userId))
      .limit(1);

    if (hostedMatches.length === 0) {
      throw new ServerError(
        "NOT_HOSTING_MATCH",
        "Only match hosts can save scores",
        400,
      );
    }

    return hostedMatches[0].id;
  }

  private async parseAndValidateSaveRequest(
    userId: string,
    body: ArrayBuffer,
  ): Promise<SaveScoresRequest> {
    try {
      const decrypted = await this.cryptoService.decryptForUser(userId, body);
      const json = new TextDecoder().decode(decrypted);

      return SaveScoresRequestSchema.parse(JSON.parse(json));
    } catch (error) {
      Logger.error("Failed to parse and validate SaveScoresRequest:", error);
      throw new ServerError("BAD_REQUEST", "Invalid request body", 400);
    }
  }

  private async updateWithTransaction(
    tx: NodePgDatabase,
    userId: string,
    totalScore: number,
  ): Promise<string | null> {
    // Guests do not take part in the leaderboard
    if (await this.isGuest(tx, userId)) {
      return null;
    }

    // Get current highest score before update
    const currentHighestScore = await this.getCurrentHighestScore(tx);

    // Atomic upsert: insert or increment totalScore on conflict
    await tx
      .insert(userScoresTable)
      .values({
        userId,
        totalScore,
      })
      .onConflictDoUpdate({
        target: userScoresTable.userId,
        set: {
          totalScore: sql`${userScoresTable.totalScore} + EXCLUDED.total_score`,
        },
      });

    // Check if this user now becomes the #1 player on the leaderboard and prepare notification
    return await this.checkAndPrepareLeaderboardNotification(
      tx,
      userId,
      currentHighestScore,
    );
  }

  private async isGuest(tx: NodePgDatabase, userId: string): Promise<boolean> {
    const rows = await tx
      .select({ isGuest: usersTable.isGuest })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);

    return rows[0]?.isGuest ?? false;
  }

  /**
   * Gets the current highest score in the database
   * @param tx Database transaction
   * @returns The highest total score or 0 if no scores exist
   */
  private async getCurrentHighestScore(tx: NodePgDatabase): Promise<number> {
    const result = await tx
      .select({
        maxScore: sql<number>`COALESCE(MAX(${userScoresTable.totalScore}), 0)`,
      })
      .from(userScoresTable);

    return result[0]?.maxScore ?? 0;
  }

  /**
   * Checks if the user has become the #1 player on the global leaderboard and prepares notification
   * @param tx Database transaction
   * @param userId User ID to check
   * @param previousHighestScore The highest score before the update
   * @returns Notification message to be sent after transaction commits, or null if no notification needed
   */
  private async checkAndPrepareLeaderboardNotification(
    tx: NodePgDatabase,
    userId: string,
    previousHighestScore: number,
  ): Promise<string | null> {
    // Get the user's current score after the update
    const userScore = await tx
      .select({
        totalScore: userScoresTable.totalScore,
      })
      .from(userScoresTable)
      .where(eq(userScoresTable.userId, userId))
      .limit(1);

    if (userScore.length === 0) {
      return null; // User not found, shouldn't happen but safety check
    }

    const currentUserScore = userScore[0].totalScore;

    // Check if this user has become the #1 player on the global leaderboard
    if (currentUserScore > previousHighestScore) {
      // Get user's display name for the notification
      const userInfo = await tx
        .select({
          displayName: usersTable.displayName,
        })
        .from(usersTable)
        .where(eq(usersTable.id, userId))
        .limit(1);

      if (userInfo.length > 0) {
        const displayName = userInfo[0].displayName;
        return `${displayName} is now the #1 player on the leaderboard with ${currentUserScore} points!`;
      }
    }

    return null;
  }

  /**
   * Encodes a composite cursor for pagination based on totalScore and id
   * @param totalScore The score value
   * @param id The ID value
   * @returns Base64 encoded cursor string
   */
  private encodeCursor(totalScore: number, id: number): string {
    const cursorData = { totalScore, id };
    const encoder = new TextEncoder();
    const encoded = encoder.encode(JSON.stringify(cursorData));
    return btoa(String.fromCharCode(...encoded));
  }

  /**
   * Decodes a composite cursor for pagination
   * @param cursor Base64 encoded cursor string
   * @returns Object with totalScore and id values
   */
  private decodeCursor(cursor: string): { totalScore: number; id: number } {
    try {
      const decoded = atob(cursor);
      const decoder = new TextDecoder();
      const bytes = new Uint8Array(
        decoded.split("").map((char) => char.charCodeAt(0)),
      );
      const jsonString = decoder.decode(bytes);
      const cursorData = JSON.parse(jsonString);

      if (
        typeof cursorData.totalScore !== "number" ||
        typeof cursorData.id !== "number"
      ) {
        throw new Error("Invalid cursor format");
      }

      return cursorData;
    } catch (_error) {
      throw new ServerError(
        "INVALID_CURSOR",
        "Invalid pagination cursor format",
        400,
      );
    }
  }

  /**
   * Validates that all non-host players in the score request are part of the match
   * @param tx Database transaction
   * @param hostUserId The ID of the host user
   * @param matchId The ID of the match
   * @param request The score save request containing player scores
   */
  private async validateNonHostPlayers(
    tx: NodePgDatabase,
    hostUserId: string,
    matchId: number,
    request: SaveScoresRequest,
  ): Promise<void> {
    // Get all user IDs from match_users table for this match
    const matchUsers = await tx
      .select({ userId: matchUsersTable.userId })
      .from(matchUsersTable)
      .where(eq(matchUsersTable.matchId, matchId));

    const matchUserIds = new Set(matchUsers.map((mu) => mu.userId));

    // Check that all non-host players in the request are part of the match
    for (const playerScore of request) {
      // Skip the host user
      if (playerScore.userId === hostUserId) {
        continue;
      }

      // Check if non-host player is in the match_users table
      if (!matchUserIds.has(playerScore.userId)) {
        throw new ServerError(
          "PLAYER_NOT_IN_MATCH",
          `Player ${playerScore.userId} is not part of the match`,
          400,
        );
      }
    }
  }
}
