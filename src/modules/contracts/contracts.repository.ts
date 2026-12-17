import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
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
}
