import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseInterceptors,
} from "@nestjs/common";
import {
  createCatSchema,
  deleteCatParamSchema,
  getCatSchema,
  listCatsQuerySchema,
  type CreateCatDto,
  type DeleteCatParam,
  type GetCatDto,
  type ListCatQuery,
} from "./dto/cats.dto.js";
import { CatsService } from "./cats.service.js";
import { LoggingInterceptor } from "@/interceptors/logging-interceptor.js";


@Controller("cats")
@UseInterceptors(new LoggingInterceptor())
export class CatsController {
  constructor(private readonly catsService: CatsService) {}

  @Post()
  create(@Body({ schema: createCatSchema }) dto: CreateCatDto) {
    const newCat = this.catsService.create(dto);

    return newCat;
  }


  @Get()
  findAll(@Query({ schema: listCatsQuerySchema }) query: ListCatQuery) {
    const cats = this.catsService.findAll(query);
    return cats;
  }

  @Get(":catId")
  findOne(@Param({ schema: getCatSchema }) param: GetCatDto) {
    const cat = this.catsService.findOne(param.catId);
    return cat;
  }

  @Delete(":catId")
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param({ schema: deleteCatParamSchema }) param: DeleteCatParam) {
    this.catsService.remove(param.catId);
  }
}
