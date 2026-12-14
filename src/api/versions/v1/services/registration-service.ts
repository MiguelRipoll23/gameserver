import { inject, injectable } from "@needle-di/core";
import { Logger } from "../../../../core/utils/logger.ts";
import { DatabaseService } from "../../../../core/services/database-service.ts";
import { ServerError } from "../models/server-error.ts";
import {
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type RegistrationResponseJSON,
  type VerifiedRegistrationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { AuthenticationService } from "./authentication-service.ts";
import { ConnInfo } from "hono/conninfo";
import { WebAuthnUtils } from "../../../../core/utils/webauthn-utils.ts";
import { AuthenticationResponse } from "../schemas/authentication-schemas.ts";
import {
  GetRegistrationOptionsRequest,
  VerifyRegistrationRequest,
} from "../schemas/registration-schemas.ts";
import { Base64Utils } from "../../../../core/utils/base64-utils.ts";
import { userCredentialsTable, usersTable } from "../../../../db/schema.ts";
import { eq } from "drizzle-orm";
import { UserCredentialEntity } from "../../../../db/tables/user-credentials-table.ts";
import { UserEntity } from "../../../../db/tables/users-table.ts";
import { OPTIONS_EXPIRATION_TIME } from "../constants/authentication-constants.ts";
import { GuestUtils } from "../utils/guest-utils.ts";
import { AuthenticationChallengesService } from "./authentication-challenges-service.ts";

@injectable()
export class RegistrationService {
  private static readonly emojiRegex = /[\p{Extended_Pictographic}]/u;
  constructor(
    private authenticationChallengesService = inject(
      AuthenticationChallengesService,
    ),
    private databaseService = inject(DatabaseService),
    private authenticationService = inject(AuthenticationService),
  ) {}

  public async getOptions(
    registrationOptionsRequest: GetRegistrationOptionsRequest,
    origin: string,
  ): Promise<object> {
    const { transactionId, displayName } = registrationOptionsRequest;
    Logger.log("Registration options for display name", displayName);

    // Emojis are reserved for NPC
    this.validateNoEmojiInDisplayName(displayName);
    this.validateNotReservedDisplayName(displayName);

    await this.ensureUserDoesNotExist(displayName);

    if (!WebAuthnUtils.isOriginAllowed(origin)) {
      throw new ServerError(
        "ORIGIN_NOT_ALLOWED",
        "Origin is not in the allowed list",
        403,
      );
    }

    const rpID = WebAuthnUtils.getRelyingPartyID();
    const userId = crypto.randomUUID();
    const options = await generateRegistrationOptions({
      rpName: WebAuthnUtils.getRelyingPartyName(),
      rpID,
      userName: displayName,
      userDisplayName: displayName,
      userID: new TextEncoder().encode(userId) as Uint8Array<ArrayBuffer>,
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        residentKey: "required",
        requireResidentKey: true,
      },
    });

    await this.authenticationChallengesService.save(
      transactionId,
      "registration",
      options as unknown as Record<string, unknown>,
    );

    return options;
  }

  public async verifyResponse(
    connectionInfo: ConnInfo,
    registrationRequest: VerifyRegistrationRequest,
    origin: string,
  ): Promise<AuthenticationResponse> {
    const { transactionId } = registrationRequest;
    const registrationOptions = await this.consumeRegistrationOptionsOrThrow(
      transactionId,
    );

    if (!WebAuthnUtils.isOriginAllowed(origin)) {
      throw new ServerError(
        "ORIGIN_NOT_ALLOWED",
        "Origin is not in the allowed list",
        403,
      );
    }

    const registrationResponse = registrationRequest
      .registrationResponse as object as RegistrationResponseJSON;

    const verification = await this.verifyRegistrationResponse(
      registrationResponse,
      registrationOptions,
      origin,
    );

    const credential = this.createCredential(registrationOptions, verification);
    const user = this.createUser(credential, registrationOptions);

    await this.addCredentialAndUserOrThrow(credential, user);

    return this.authenticationService.getResponseForUser(connectionInfo, user);
  }

  private validateNoEmojiInDisplayName(displayName: string): void {
    if (RegistrationService.emojiRegex.test(displayName)) {
      throw new ServerError(
        "DISPLAY_NAME_CONTAINS_EMOJI",
        "Display name cannot include an emoji",
        400,
      );
    }
  }

  private validateNotReservedDisplayName(displayName: string): void {
    if (GuestUtils.isReservedDisplayName(displayName)) {
      throw new ServerError(
        "DISPLAY_NAME_RESERVED",
        "Display name is reserved",
        400,
      );
    }
  }

  private async ensureUserDoesNotExist(displayName: string): Promise<void> {
    const db = this.databaseService.get();
    const users = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.displayName, displayName))
      .limit(1);

    if (users.length > 0) {
      throw new ServerError(
        "DISPLAY_NAME_TAKEN",
        "Display name is already taken",
        409,
      );
    }
  }

  private async consumeRegistrationOptionsOrThrow(
    transactionId: string,
  ): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const challenge = await this.authenticationChallengesService.consume<
      PublicKeyCredentialCreationOptionsJSON
    >(
      transactionId,
      "registration",
    );

    if (challenge === null) {
      throw new ServerError(
        "REGISTRATION_OPTIONS_NOT_FOUND",
        "Registration options not found",
        400,
      );
    }

    if (challenge.createdAt.getTime() + OPTIONS_EXPIRATION_TIME < Date.now()) {
      throw new ServerError(
        "REGISTRATION_OPTIONS_EXPIRED",
        "Registration options expired",
        400,
      );
    }

    return challenge.data;
  }

  private async verifyRegistrationResponse(
    registrationResponse: RegistrationResponseJSON,
    registrationOptions: PublicKeyCredentialCreationOptionsJSON,
    origin: string,
  ): Promise<VerifiedRegistrationResponse> {
    try {
      const rpID = WebAuthnUtils.getRelyingPartyID();
      const verification = await verifyRegistrationResponse({
        response: registrationResponse,
        expectedChallenge: registrationOptions.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        // Registration does not request user verification (WebAuthn defaults
        // to `"preferred"`), so verification must not require it. The
        // SimpleWebAuthn default of `true` rejected authenticators without
        // user verification, blocking registration for those devices.
        requireUserVerification: false,
      });

      if (
        !verification.verified ||
        verification.registrationInfo === undefined
      ) {
        throw new Error("Verification failed or registration info not found");
      }

      return verification;
    } catch (error) {
      Logger.error(error);

      throw new ServerError(
        "REGISTRATION_VERIFICATION_FAILED",
        "Registration verification failed",
        400,
      );
    }
  }

  private createCredential(
    registrationOptions: PublicKeyCredentialCreationOptionsJSON,
    verification: VerifiedRegistrationResponse,
  ): UserCredentialEntity {
    const { registrationInfo } = verification;

    if (!registrationInfo) {
      throw new Error("Registration info not found");
    }

    const userId = Base64Utils.base64UrlToString(registrationOptions.user.id);
    const publicKey = Base64Utils.arrayBufferToBase64Url(
      registrationInfo.credential.publicKey.buffer,
    );

    return {
      id: registrationInfo.credential.id,
      userId,
      publicKey,
      counter: registrationInfo.credential.counter,
      transports: registrationInfo.credential.transports,
      deviceType: registrationInfo.credentialDeviceType,
      backupStatus: registrationInfo.credentialBackedUp,
    };
  }

  private createUser(
    credential: UserCredentialEntity,
    registrationOptions: PublicKeyCredentialCreationOptionsJSON,
  ): UserEntity {
    const { userId } = credential;

    return {
      id: userId,
      displayName: registrationOptions.user.name,
      tokenVersion: 0,
      isGuest: false,
      guestLastActiveAt: null,
      createdAt: new Date(),
      updatedAt: null,
    };
  }

  private async addCredentialAndUserOrThrow(
    credential: UserCredentialEntity,
    user: UserEntity,
  ): Promise<void> {
    const db = this.databaseService.get();

    try {
      await db.transaction(async (tx) => {
        await tx.insert(usersTable).values({
          id: user.id,
          displayName: user.displayName,
          createdAt: new Date(user.createdAt),
        });

        await tx.insert(userCredentialsTable).values({
          id: credential.id,
          userId: credential.userId,
          publicKey: credential.publicKey,
          counter: credential.counter,
          deviceType: credential.deviceType,
          backupStatus: credential.backupStatus,
          transports: credential.transports,
        });
      });

      Logger.log(`Added credential and user for ${user.displayName}`);
    } catch (error) {
      Logger.error("Failed to add credential and user:", error);
      throw new ServerError(
        "CREDENTIAL_USER_ADD_FAILED",
        "Failed to add credential and user",
        500,
      );
    }
  }
}
