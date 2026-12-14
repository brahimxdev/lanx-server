import { Public } from "@nestjs/authentication";
import { Controller, Get, Header } from "@nestjs/common";
import { ApiOkResponse } from "@nestjs/swagger";
import {
  COUNTRY_LIST,
  type CountryListResponse,
  countryListResponseSchema,
  CURRENCY_LIST,
  type CurrencyListResponse,
  currencyListResponseSchema,
  PROFESSION_LIST,
  type ProfessionListResponse,
  professionListResponseSchema,
} from "./reference.schemas.js";

const CACHE_FOR_A_DAY = "public, max-age=86400";

@Public()
@Controller("reference")
export class ReferenceController {
  @Get("countries")
  @Header("Cache-Control", CACHE_FOR_A_DAY)
  @ApiOkResponse({ standardSchema: countryListResponseSchema })
  listCountries(): CountryListResponse {
    return COUNTRY_LIST;
  }

  @Get("currencies")
  @Header("Cache-Control", CACHE_FOR_A_DAY)
  @ApiOkResponse({ standardSchema: currencyListResponseSchema })
  listCurrencies(): CurrencyListResponse {
    return CURRENCY_LIST;
  }

  @Get("professions")
  @Header("Cache-Control", CACHE_FOR_A_DAY)
  @ApiOkResponse({ standardSchema: professionListResponseSchema })
  listProfessions(): ProfessionListResponse {
    return PROFESSION_LIST;
  }
}
