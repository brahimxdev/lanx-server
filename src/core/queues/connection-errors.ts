const NETWORK_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "EPIPE",
]);

const CONNECTION_ERROR_MESSAGES = [
  "Connection is closed",
  "Stream isn't writeable",
  "Reached the max retries per request limit",
];

const UNAVAILABLE_REPLY = /^(OOM|LOADING|READONLY|MASTERDOWN|CLUSTERDOWN|TRYAGAIN)\b/;

export const isConnectionError = (err: unknown): boolean => {
  if (!(err instanceof Error)) return false;

  const code = (err as { code?: unknown }).code;
  if (typeof code === "string" && NETWORK_ERROR_CODES.has(code)) return true;
  if (err.name === "ReplyError") return UNAVAILABLE_REPLY.test(err.message);
  return CONNECTION_ERROR_MESSAGES.some((message) => err.message.startsWith(message));
};
