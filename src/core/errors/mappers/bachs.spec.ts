import {
  BachsOutcomeUnknownError,
  BachsRequestRefusedError,
  BachsUnavailableError,
  BachsUnexpectedResponseError,
} from "@/core/bachs/index.js";
import { toProblem } from "../problem.js";

const operation = "GET /v1/payments/{chargeId}";

describe("mapBachsError", () => {
  it.each([BachsUnavailableError, BachsOutcomeUnknownError])("maps %o to 503", (ErrorClass) => {
    const { problem, headers } = toProblem(new ErrorClass({ operation }));

    expect(problem).toMatchObject({ errorCode: "SERVICE_UNAVAILABLE", statusCode: 503 });
    expect(problem.detail).not.toContain("Bachs");
    expect(headers).toBeUndefined();
  });

  it("passes on the Retry-After Bachs sent", () => {
    const { headers } = toProblem(new BachsUnavailableError({ operation, retryAfterSeconds: 42 }));
    expect(headers).toEqual({ "Retry-After": "42" });
  });

  it.each([
    new BachsRequestRefusedError({ operation, status: 422, errorCode: "VALIDATION_ERROR" }),
    new BachsUnexpectedResponseError({ operation, status: 200 }, "invalid body"),
  ])("leaves $name to the caller, else a generic 500", (error) => {
    const { problem } = toProblem(error);
    expect(problem).toMatchObject({ errorCode: "INTERNAL_ERROR", statusCode: 500 });
    expect(problem.detail).not.toContain("Bachs");
  });
});
