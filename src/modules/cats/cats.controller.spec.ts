import { beforeEach, describe, expect, test, vi } from "vitest";

import { CatsController } from "./cats.controller.js";
import { CatsService } from "./cats.service.js";
import type { ListCatQuery } from "./dto/cats.dto.js";
import { Test } from "@nestjs/testing";


describe("CatsController", () => {
  let catsController: CatsController;
  let catsService: CatsService;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [CatsController],
      providers: [CatsService],
    }).compile();

    catsService = await moduleRef.resolve(CatsService);
    catsController = await moduleRef.resolve(CatsController);
  });

  describe("findAll", () => {
    test("should return an array of cats", async () => {
      const query = {} as ListCatQuery;

      const result = [
        { catId: "cat-1", name: "Milo", age: 2, breed: "persian" },
        { catId: "cat-2", name: "Luna", age: 3, breed: "siamese" },
      ];

      const findAllSpy = vi.spyOn(catsService, "findAll").mockReturnValue(result);

      expect(await catsController.findAll(query)).toEqual(result);

      expect(findAllSpy).toHaveBeenCalledWith(query);
      expect(findAllSpy).toHaveBeenCalledTimes(1);
    });
  });
});
