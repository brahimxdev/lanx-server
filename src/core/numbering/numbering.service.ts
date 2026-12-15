import { Injectable } from "@nestjs/common";
import { sql } from "drizzle-orm";
import type { DbExecutor } from "@/core/database/database.types.js";
import { type DocumentKind, formatDocumentNumber } from "./document-number.js";
import { documentSequences } from "./numbering.tables.js";

@Injectable()
export class DocumentNumbers {
  // The upsert's row lock serialises one owner's callers until the caller's transaction ends.
  async next(tx: DbExecutor, ownerId: string, kind: DocumentKind): Promise<string> {
    const [row] = await tx
      .insert(documentSequences)
      .values({ ownerId, kind, lastValue: 1 })
      .onConflictDoUpdate({
        target: [documentSequences.ownerId, documentSequences.kind],
        set: { lastValue: sql`${documentSequences.lastValue} + 1`, updatedAt: sql`now()` },
      })
      .returning({ lastValue: documentSequences.lastValue });
    if (!row) throw new Error("document_sequences upsert returned no row");
    return formatDocumentNumber(kind, row.lastValue);
  }
}
