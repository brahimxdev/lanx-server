import { Body, Controller, Get, Patch } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse } from "@nestjs/swagger";
import { CurrentOwner } from "@/core/http/index.js";
import { toUserResponse } from "./users.mapper.js";
import {
  type UpdateProfileRequest,
  type UserResponse,
  updateProfileRequestSchema,
  userResponseSchema,
} from "./users.schemas.js";
import { UsersService } from "./users.service.js";

/** The signed-in user's profile. No `:id`: the user comes from the token only (TRD §9 row 27). */
@Controller("me")
@ApiBearerAuth("access-token")
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @ApiOkResponse({ standardSchema: userResponseSchema })
  async getProfile(@CurrentOwner() ownerId: string): Promise<UserResponse> {
    const { user, avatarUrl } = await this.usersService.getProfile(ownerId);
    return toUserResponse(user, avatarUrl);
  }

  @Patch()
  @ApiOkResponse({ standardSchema: userResponseSchema })
  async updateProfile(
    @CurrentOwner() ownerId: string,
    @Body({ schema: updateProfileRequestSchema }) body: UpdateProfileRequest,
  ): Promise<UserResponse> {
    const { user, avatarUrl } = await this.usersService.updateProfile(ownerId, body);
    return toUserResponse(user, avatarUrl);
  }
}
