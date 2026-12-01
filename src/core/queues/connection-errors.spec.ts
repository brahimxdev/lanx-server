import { isConnectionError } from "./connection-errors.js";

const withProps = (message: string, props: Record<string, unknown>) =>
  Object.assign(new Error(message), props);

describe("isConnectionError", () => {
  it.each([
    ["a refused connection", withProps("connect ECONNREFUSED", { code: "ECONNREFUSED" })],
    ["a closed connection", new Error("Connection is closed.")],
    [
      "the offline queue being off",
      new Error("Stream isn't writeable and enableOfflineQueue options is false"),
    ],
    ["exhausted retries", new Error("Reached the max retries per request limit (which is 1).")],
    ["Redis out of memory", withProps("OOM command not allowed", { name: "ReplyError" })],
  ])("recognises %s", (_, err) => {
    expect(isConnectionError(err)).toBe(true);
  });

  it.each([
    ["a BullMQ validation error", new Error("Custom Id cannot contain :")],
    [
      "a Redis reply about bad input",
      withProps("ERR wrong number of arguments", { name: "ReplyError" }),
    ],
    ["a non-error", "Connection is closed."],
  ])("ignores %s", (_, err) => {
    expect(isConnectionError(err)).toBe(false);
  });
});
