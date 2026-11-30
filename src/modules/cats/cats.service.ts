import { Injectable, NotFoundException } from "@nestjs/common";
import type { CreateCatDto, ListCatQuery } from "./dto/cats.dto.js";
import { AppException } from "../../errors/app-exception.js";

@Injectable()
export class CatsService {
  private readonly cats: (CreateCatDto & { catId: string })[] = [];

  create(createCatDto: CreateCatDto) {
    const cat = {
      catId: crypto.randomUUID(),
      ...createCatDto,
    };

    this.cats.push(cat);
    return cat;
  }

  findAll(query: ListCatQuery) {
    let cats = this.cats;

    if (query.age !== undefined) {
      cats = cats.filter((cat) => cat.age === query.age);
    }

    if (query.breed !== undefined) {
      cats = cats.filter((cat) => cat.breed === query.breed);
    }

    return cats;
  }

  findOne(catId: string) {
    const cat = this.cats.find((cat) => cat.catId === catId);

    if (!cat) {
      throw new NotFoundException()
    }

    return cat;
  }

  remove(catId: string) {
    const index = this.cats.findIndex((cat) => cat.catId === catId);

    if (index === -1) {
      throw new AppException("NOT_FOUND", { detail: `Cat ${catId} not found.` });
    }

    this.cats.splice(index, 1);
  }
}
