import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, asc, eq, gt, inArray, isNull, lt, or } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { type KeysetCursor, afterKey, keysetOrder } from "@/core/database/keyset.js";
import { ilikeEscaped, toLikePattern } from "@/core/database/like.js";
import type { ContractSort } from "./contracts.schemas.js";
import {
  type ContractRow,
  type ContractSignatureRow,
  type NewContractRow,
  type NewContractSignatureRow,
  contractSignatures,
  contracts,
} from "./contracts.tables.js";
import type { ContractStatus } from "./domain/contract-status.js";

type DraftColumns =
  | "clientId"
  | "title"
  | "scope"
  | "terms"
  | "currency"
  | "billingType"
  | "totalAmount"
  | "taxRateBps"
  | "milestoneSchedule";

export type NewContract = Pick<NewContractRow, DraftColumns | "ownerId" | "number" | "proposalId">;

export type ContractDraftPatch = Partial<Pick<NewContractRow, DraftColumns>>;

export type ContractTransitionPatch = { status: ContractStatus } & Partial<
  Omit<
    NewContractRow,
    DraftColumns | "id" | "ownerId" | "proposalId" | "number" | "status" | "createdAt" | "updatedAt"
  >
>;

export type NewContractSignature = Omit<NewContractSignatureRow, "id" | "createdAt" | "updatedAt">;

export interface ListContractsOptions {
  status?: ContractStatus | undefined;
  clientId?: string | undefined;
  proposalId?: string | undefined;
  q?: string | undefined;
  sort: ContractSort;
  limit: number;
  after?: KeysetCursor | undefined;
}

export interface ListSignedOptions {
  signedBefore: Date;
  afterId?: string | undefined;
  limit: number;
}

const KEYSET_COLUMNS = { id: contracts.id };

@Injectable()
export class ContractsRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async insert(tx: DbExecutor, data: NewContract): Promise<ContractRow> {
    const [row] = await tx.insert(contracts).values(data).returning();
    if (!row) throw new Error("Insert into contracts returned no row");
    return row;
  }

  async findByIdForOwner(
    ownerId: string,
    id: string,
    tx: DbExecutor = this.db,
  ): Promise<ContractRow | null> {
    const [row] = await tx
      .select()
      .from(contracts)
      .where(and(eq(contracts.id, id), eq(contracts.ownerId, ownerId)))
      .limit(1);
    return row ?? null;
  }

  async findByProposalIdForOwner(
    ownerId: string,
    proposalId: string,
    tx: DbExecutor = this.db,
  ): Promise<ContractRow | null> {
    const [row] = await tx
      .select()
      .from(contracts)
      .where(and(eq(contracts.proposalId, proposalId), eq(contracts.ownerId, ownerId)))
      .limit(1);
    return row ?? null;
  }

  // Fetches limit + 1. The owner filter always applies, so a forged cursor only moves within these rows.
  async listForOwner(
    ownerId: string,
    options: ListContractsOptions,
    tx: DbExecutor = this.db,
  ): Promise<ContractRow[]> {
    const direction = options.sort === "createdAt" ? "asc" : "desc";
    const pattern = options.q === undefined ? undefined : toLikePattern(options.q);

    return tx
      .select()
      .from(contracts)
      .where(
        and(
          eq(contracts.ownerId, ownerId),
          options.status === undefined ? undefined : eq(contracts.status, options.status),
          options.clientId === undefined ? undefined : eq(contracts.clientId, options.clientId),
          options.proposalId === undefined
            ? undefined
            : eq(contracts.proposalId, options.proposalId),
          pattern === undefined
            ? undefined
            : or(ilikeEscaped(contracts.title, pattern), ilikeEscaped(contracts.number, pattern)),
          options.after === undefined
            ? undefined
            : afterKey(KEYSET_COLUMNS, direction, options.after),
        ),
      )
      .orderBy(...keysetOrder(KEYSET_COLUMNS, direction))
      .limit(options.limit + 1);
  }

  async lockForOwner(tx: DbExecutor, ownerId: string, id: string): Promise<ContractRow | null> {
    const [row] = await tx
      .select()
      .from(contracts)
      .where(and(eq(contracts.id, id), eq(contracts.ownerId, ownerId)))
      .limit(1)
      .for("update");
    return row ?? null;
  }

  async updateDraftForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    patch: ContractDraftPatch,
  ): Promise<ContractRow | null> {
    const [row] = await tx
      .update(contracts)
      .set(patch)
      .where(
        and(eq(contracts.id, id), eq(contracts.ownerId, ownerId), eq(contracts.status, "draft")),
      )
      .returning();
    return row ?? null;
  }

  async transitionForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    from: readonly ContractStatus[],
    patch: ContractTransitionPatch,
  ): Promise<ContractRow | null> {
    const [row] = await tx
      .update(contracts)
      .set(patch)
      .where(
        and(
          eq(contracts.id, id),
          eq(contracts.ownerId, ownerId),
          inArray(contracts.status, [...from]),
        ),
      )
      .returning();
    return row ?? null;
  }

  async deleteDraftForOwner(tx: DbExecutor, ownerId: string, id: string): Promise<boolean> {
    const deleted = await tx
      .delete(contracts)
      .where(
        and(
          eq(contracts.id, id),
          eq(contracts.ownerId, ownerId),
          eq(contracts.status, "draft"),
          eq(contracts.revision, 0),
          isNull(contracts.proposalId),
        ),
      )
      .returning({ id: contracts.id });
    return deleted.length > 0;
  }

  async insertSignature(tx: DbExecutor, data: NewContractSignature): Promise<ContractSignatureRow> {
    const [row] = await tx.insert(contractSignatures).values(data).returning();
    if (!row) throw new Error("Insert into contract_signatures returned no row");
    return row;
  }

  async findSignaturesForOwner(
    ownerId: string,
    contractId: string,
    revision: number,
    tx: DbExecutor = this.db,
  ): Promise<ContractSignatureRow[]> {
    return tx
      .select()
      .from(contractSignatures)
      .where(
        and(
          eq(contractSignatures.ownerId, ownerId),
          eq(contractSignatures.contractId, contractId),
          eq(contractSignatures.revision, revision),
        ),
      )
      .orderBy(asc(contractSignatures.signedAt), asc(contractSignatures.id));
  }

  // system
  async findByIdForSystem(id: string, tx: DbExecutor = this.db): Promise<ContractRow | null> {
    const [row] = await tx.select().from(contracts).where(eq(contracts.id, id)).limit(1);
    return row ?? null;
  }

  // system
  async findSignatures(
    contractId: string,
    revision: number,
    tx: DbExecutor = this.db,
  ): Promise<ContractSignatureRow[]> {
    return tx
      .select()
      .from(contractSignatures)
      .where(
        and(
          eq(contractSignatures.contractId, contractId),
          eq(contractSignatures.revision, revision),
        ),
      )
      .orderBy(asc(contractSignatures.signedAt), asc(contractSignatures.id));
  }

  // system: scoped by the token, not an owner
  async findByTokenHash(hash: string, tx: DbExecutor = this.db): Promise<ContractRow | null> {
    const [row] = await tx
      .select()
      .from(contracts)
      .where(eq(contracts.publicTokenHash, hash))
      .limit(1);
    return row ?? null;
  }

  // system: scoped by the token, not an owner
  async transitionByTokenHash(
    tx: DbExecutor,
    hash: string,
    from: readonly ContractStatus[],
    { contentHash }: { contentHash: string },
    patch: ContractTransitionPatch,
  ): Promise<ContractRow | null> {
    const [row] = await tx
      .update(contracts)
      .set(patch)
      .where(
        and(
          eq(contracts.publicTokenHash, hash),
          inArray(contracts.status, [...from]),
          isNull(contracts.publicTokenRevokedAt),
          eq(contracts.contentHash, contentHash),
        ),
      )
      .returning();
    return row ?? null;
  }

  // system
  async setSignedPdfIfAbsent(
    tx: DbExecutor,
    id: string,
    fileId: string,
  ): Promise<ContractRow | null> {
    const [row] = await tx
      .update(contracts)
      .set({ signedPdfFileId: fileId })
      .where(
        and(
          eq(contracts.id, id),
          eq(contracts.status, "signed"),
          isNull(contracts.signedPdfFileId),
        ),
      )
      .returning();
    return row ?? null;
  }

  // system
  async findSignedWithoutPdf(
    before: Date,
    limit: number,
    tx: DbExecutor = this.db,
  ): Promise<Pick<ContractRow, "id">[]> {
    return tx
      .select({ id: contracts.id })
      .from(contracts)
      .where(
        and(
          eq(contracts.status, "signed"),
          isNull(contracts.signedPdfFileId),
          lt(contracts.signedAt, before),
        ),
      )
      .orderBy(asc(contracts.signedAt))
      .limit(limit);
  }

  // system
  async listSigned(
    { signedBefore, afterId, limit }: ListSignedOptions,
    tx: DbExecutor = this.db,
  ): Promise<Pick<ContractRow, "id" | "ownerId">[]> {
    return tx
      .select({ id: contracts.id, ownerId: contracts.ownerId })
      .from(contracts)
      .where(
        and(
          eq(contracts.status, "signed"),
          lt(contracts.signedAt, signedBefore),
          afterId === undefined ? undefined : gt(contracts.id, afterId),
        ),
      )
      .orderBy(asc(contracts.id))
      .limit(limit);
  }

  // system
  async markViewed(tx: DbExecutor, id: string, viewedAt: Date): Promise<ContractRow | null> {
    const [row] = await tx
      .update(contracts)
      .set({ viewedAt })
      .where(and(eq(contracts.id, id), eq(contracts.status, "sent"), isNull(contracts.viewedAt)))
      .returning();
    return row ?? null;
  }
}
