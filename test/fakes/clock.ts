import { Clock } from "@/core/time/index.js";

/** A clock that only moves when the test moves it. */
export class FakeClock extends Clock {
  private current: Date;

  constructor(start: Date = new Date("2026-12-08T10:05:00.000Z")) {
    super();
    this.current = new Date(start);
  }

  now(): Date {
    return new Date(this.current);
  }

  set(date: Date): void {
    this.current = new Date(date);
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}
