import {
  boolean,
  index,
  integer,
  pgPolicy,
  pgTable,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { authenticatedUserRole, isCurrentUser } from "../rls.ts";

export const usersTable = pgTable.withRLS(
  "users",
  {
    id: uuid("id").primaryKey(),
    displayName: varchar("display_name", { length: 16 }).notNull().unique(),
    tokenVersion: integer("token_version").notNull().default(0),
    // Guest users are pooled, anonymous identities without passkeys that are
    // recycled between guest logins.
    isGuest: boolean("is_guest").notNull().default(false),
    // Last time a guest was claimed or released. Drives guest recycling.
    guestLastActiveAt: timestamp("guest_last_active_at", {
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (table) => [
    index("users_guest_last_active_at_idx")
      .on(table.guestLastActiveAt)
      .where(sql`${table.isGuest}`),
    // Users can read their own user record
    pgPolicy("users_select_own", {
      for: "select",
      to: authenticatedUserRole,
      using: isCurrentUser(table.id),
    }),
    // Users can update their own user record
    pgPolicy("users_update_own", {
      for: "update",
      to: authenticatedUserRole,
      using: isCurrentUser(table.id),
      withCheck: isCurrentUser(table.id),
    }),
  ],
);

export type UserEntity = typeof usersTable.$inferSelect;
export type UserInsertEntity = typeof usersTable.$inferInsert;
