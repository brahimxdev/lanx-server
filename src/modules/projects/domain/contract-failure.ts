import { AppException } from "@/core/errors/index.js";
import { ContractsErrors } from "@/modules/contracts/contracts.errors.js";
import { ProjectsErrors } from "../projects.errors.js";

const PERMANENT_CODES: readonly string[] = [
  ContractsErrors.CONTRACT_INVALID_STATE.code,
  ProjectsErrors.PROJECT_SCHEDULE_INVALID.code,
];

export const isPermanentContractFailure = (err: unknown): err is AppException =>
  err instanceof AppException && (err.status === 404 || PERMANENT_CODES.includes(err.code));
