export class QueueUnavailableError extends Error {
  constructor(queueName: string, options?: ErrorOptions) {
    super(`Queue "${queueName}" is unavailable`, options);
    this.name = "QueueUnavailableError";
  }
}
