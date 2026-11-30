import { z } from "zod";

export const createCatSchema = z.object({
  name: z.string().trim().min(1),
  age: z.number().int().min(1).max(20),
  breed: z.string().toLowerCase().trim().min(1),
});

export type CreateCatDto = z.infer<typeof createCatSchema>;

export const getCatSchema = z.object({
  catId: z.uuid("Invalid cat id"),
});

export type GetCatDto = z.infer<typeof getCatSchema>;

export const listCatsQuerySchema = z.object({
  age: z.coerce.number().int().min(1).max(20).optional(),
  breed: z.string().toLowerCase().trim().min(1).optional(),
});

export type ListCatQuery = z.infer<typeof listCatsQuerySchema>;

export const deleteCatParamSchema = getCatSchema;

export type DeleteCatParam = z.infer<typeof deleteCatParamSchema>;
