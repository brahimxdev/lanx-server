import { describe, expect, it } from "vitest";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { ContractsErrors } from "@/modules/contracts/contracts.errors.js";
import { isPermanentContractFailure } from "../domain/contract-failure.js";
import { ProjectsErrors } from "../projects.errors.js";

describe("isPermanentContractFailure", () => {
  it.each([
    PlatformErrors.NOT_FOUND,
    ContractsErrors.CONTRACT_INVALID_STATE,
    ProjectsErrors.PROJECT_SCHEDULE_INVALID,
  ])("is true for $code", (definition) => {
    expect(isPermanentContractFailure(new AppException(definition))).toBe(true);
  });

  it.each([
    PlatformErrors.SERVICE_UNAVAILABLE,
    PlatformErrors.CONFLICT,
    ProjectsErrors.PROJECT_INVALID_STATE,
  ])("is false for $code", (definition) => {
    expect(isPermanentContractFailure(new AppException(definition))).toBe(false);
  });

  it("is false for anything that isn't an AppException", () => {
    expect(isPermanentContractFailure(new Error("Connection reset"))).toBe(false);
    expect(isPermanentContractFailure({ status: 404 })).toBe(false);
  });
});
