import type { INestApplication } from "@nestjs/common";
import { TokenService } from "@nestjs/authentication";

export const issueAccessToken = async (app: INestApplication, userId: string): Promise<string> => {
  const { accessToken } = await app.get(TokenService).issue(userId, { method: "password" });
  return accessToken;
};

export const authHeader = (token: string): { Authorization: string } => ({
  Authorization: `Bearer ${token}`,
});
