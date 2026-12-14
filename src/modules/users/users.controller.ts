import { Body, Controller, Get, Patch } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse } from "@nestjs/swagger";
import { CurrentOwner } from "@/core/http/index.js";
import { toBusinessProfileResponse, toUserResponse } from "./users.mapper.js";
import {
  type BusinessProfileResponse,
  businessProfileResponseSchema,
  type UpdateBusinessProfileRequest,
  type UpdateProfileRequest,
  updateBusinessProfileRequestSchema,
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

  @Get("business")
  @ApiOkResponse({ standardSchema: businessProfileResponseSchema })
  async getBusinessProfile(@CurrentOwner() ownerId: string): Promise<BusinessProfileResponse> {
    const { profile, logoUrl } = await this.usersService.getBusinessProfile(ownerId);
    return toBusinessProfileResponse(profile, logoUrl);
  }

  @Patch("business")
  @ApiOkResponse({ standardSchema: businessProfileResponseSchema })
  async updateBusinessProfile(
    @CurrentOwner() ownerId: string,
    @Body({ schema: updateBusinessProfileRequestSchema }) body: UpdateBusinessProfileRequest,
  ): Promise<BusinessProfileResponse> {
    const { profile, logoUrl } = await this.usersService.updateBusinessProfile(ownerId, body);
    return toBusinessProfileResponse(profile, logoUrl);
  }
}
