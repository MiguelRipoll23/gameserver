import { inject, injectable } from "@needle-di/core";
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import { AuthenticationService } from "../../services/authentication-service.ts";
import {
  GetAuthenticationOptionsRequestSchema,
  GetAuthenticationOptionsResponseSchema,
  RefreshTokenRequestSchema,
  RefreshTokenResponseSchema,
  VerifyAuthenticationRequestSchema,
  VerifyAuthenticationResponseSchema,
} from "../../schemas/authentication-schemas.ts";
import { GuestService } from "../../services/guest-service.ts";
import { ErrorResponseSchema } from "../../schemas/error-response-schema.ts";
import { ServerResponse } from "../../models/server-response.ts";
import { extractAndValidateOrigin, getConnInfo } from "../../utils/origin-utils.ts";

@injectable()
export class PublicAuthenticationRouter {
  private app: OpenAPIHono;

  constructor(
    private authenticationService = inject(AuthenticationService),
    private guestService = inject(GuestService),
  ) {
    this.app = new OpenAPIHono();
    this.setRoutes();
  }

  public getRouter(): OpenAPIHono {
    return this.app;
  }

  private setRoutes(): void {
    this.registerGetAuthenticationOptionsRoute();
    this.registerVerifyAuthenticationResponseRoute();
    this.registerRefreshTokenRoute();
    this.registerGuestLoginRoute();
  }

  private registerGuestLoginRoute(): void {
    this.app.openapi(
      createRoute({
        method: "post",
        path: "/guest",
        summary: "Sign in as a guest",
        description:
          "Signs in without a passkey using a recycled guest account with a server-assigned display name. Disabled unless GUEST_LOGIN_ENABLED is \"true\".",
        tags: ["User authentication"],
        security: [],
        responses: {
          200: {
            description: "Responds with data",
            content: {
              "application/json": {
                schema: VerifyAuthenticationResponseSchema,
              },
            },
          },
          ...ServerResponse.Forbidden,
          503: {
            description: "Responds when every guest account is in use",
            content: {
              "application/json": {
                schema: ErrorResponseSchema,
              },
            },
          },
        },
      }),
      async (c) => {
        const connInfo = getConnInfo(c);
        const response = await this.guestService.login(connInfo);

        return c.json(response, 200);
      },
    );
  }

  private registerGetAuthenticationOptionsRoute(): void {
    this.app.openapi(
      createRoute({
        method: "post",
        path: "/options",
        summary: "Get authentication options",
        description: "Authentication options for a new credential",
        tags: ["User authentication"],
        security: [],
        request: {
          body: {
            content: {
              "application/json": {
                schema: GetAuthenticationOptionsRequestSchema,
              },
            },
          },
        },
        responses: {
          200: {
            description: "Responds with data",
            content: {
              "application/json": {
                schema: GetAuthenticationOptionsResponseSchema,
              },
            },
          },
          ...ServerResponse.BadRequest,
          ...ServerResponse.Forbidden,
        },
      }),
      async (c) => {
        const validated = c.req.valid("json");
        const origin = extractAndValidateOrigin(c);

        const response = await this.authenticationService.getOptions(
          validated,
          origin,
        );

        return c.json(response, 200);
      },
    );
  }

  private registerVerifyAuthenticationResponseRoute(): void {
    this.app.openapi(
      createRoute({
        method: "post",
        path: "/response",
        summary: "Verify authentication response",
        description:
          "Result of an authentication attempt for an existing credential",
        tags: ["User authentication"],
        security: [],
        request: {
          body: {
            content: {
              "application/json": {
                schema: VerifyAuthenticationRequestSchema,
              },
            },
          },
        },
        responses: {
          200: {
            description: "Responds with data",
            content: {
              "application/json": {
                schema: VerifyAuthenticationResponseSchema,
              },
            },
          },
          ...ServerResponse.BadRequest,
          ...ServerResponse.Forbidden,
          ...ServerResponse.Conflict,
        },
      }),
      async (c) => {
        const connInfo = getConnInfo(c);
        const validated = c.req.valid("json");
        const origin = extractAndValidateOrigin(c);

        const response = await this.authenticationService.verifyResponse(
          connInfo,
          validated,
          origin,
        );

        return c.json(response, 200);
      },
    );
  }

  private registerRefreshTokenRoute(): void {
    this.app.openapi(
      createRoute({
        method: "post",
        path: "/refresh",
        summary: "Refresh access token",
        description:
          "Rotates a refresh token and returns a new access token pair",
        tags: ["User authentication"],
        security: [],
        request: {
          body: {
            content: {
              "application/json": {
                schema: RefreshTokenRequestSchema,
              },
            },
          },
        },
        responses: {
          200: {
            description: "Responds with data",
            content: {
              "application/json": {
                schema: RefreshTokenResponseSchema,
              },
            },
          },
          ...ServerResponse.BadRequest,
          ...ServerResponse.Unauthorized,
          ...ServerResponse.Forbidden,
        },
      }),
      async (c) => {
        const validated = c.req.valid("json");
        const response = await this.authenticationService.refreshTokens(
          validated,
        );

        return c.json(response, 200);
      },
    );
  }
}
