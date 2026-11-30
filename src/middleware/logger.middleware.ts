import type { NestMiddleware } from "@nestjs/common";
import type { Request, Response, NextFunction } from "express";

export class LoggerMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    console.log("Request.....");
    next();
  }
}

export const logger = (req: Request, res: Response, next: NextFunction) => {
  console.log("Request.....");
  next();
};
