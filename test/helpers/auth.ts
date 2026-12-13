import type { INestApplication } from "@nestjs/common";
import { TokenService } from "@nestjs/authentication";

/** A real access token for `userId`, as sign-in would issue it (the user row must exist). */
export const issueAccessToken = async (app: INestApplication, userId: string): Promise<string> => {
  const { accessToken } = await app.get(TokenService).issue(userId, { method: "password" });
  return accessToken;
};

/** The header that carries an access token, for supertest's `.set()`. */
export const authHeader = (token: string): { Authorization: string } => ({
  Authorization: `Bearer ${token}`,
});
