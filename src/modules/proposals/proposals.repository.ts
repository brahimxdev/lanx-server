import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, asc, eq, gt, inArray, isNull, lte, or } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { type KeysetCursor, afterKey, keysetOrder } from "@/core/database/keyset.js";
import { ilikeEscaped, toLikePattern } from "@/core/database/like.js";
import type { ProposalStatus } from "./domain/proposal-status.js";
import type { ProposalSort } from "./proposals.schemas.js";
import {
  type NewProposalLineItemRow,
  type NewProposalMilestoneRow,
  type NewProposalRow,
  type ProposalLineItemRow,
  type ProposalMilestoneRow,
  type ProposalRow,
  proposalLineItems,
  proposalMilestones,
  proposals,
} from "./proposals.tables.js";

type DraftColumns =
  | "clientId"
  | "title"
  | "summary"
  | "terms"
  | "currency"
  | "billingType"
  | "discount"
  | "taxRateBps"
  | "subtotal"
  | "tax"
  | "total"
  | "validUntilOn";

export type NewProposal = Pick<NewProposalRow, DraftColumns | "ownerId" | "number">;

export type ProposalDraftPatch = Partial<Pick<NewProposalRow, DraftColumns>>;

export type ProposalTransitionPatch = { status: ProposalStatus } & Partial<
  Omit<
    NewProposalRow,
    DraftColumns | "id" | "ownerId" | "number" | "status" | "createdAt" | "updatedAt"
  >
>;

type ChildColumns = "id" | "ownerId" | "proposalId" | "position" | "createdAt" | "updatedAt";
export type NewLineItem = Omit<NewProposalLineItemRow, ChildColumns>;
export type NewMilestone = Omit<NewProposalMilestoneRow, ChildColumns>;

export type ExpiredProposal = Pick<ProposalRow, "id" | "ownerId" | "revision">;

export interface ListProposalsOptions {
  status?: ProposalStatus | undefined;
  clientId?: string | undefined;
  q?: string | undefined;
  sort: ProposalSort;
  limit: number;
  after?: KeysetCursor | undefined;
}

const KEYSET_COLUMNS = { id: proposals.id };

@Injectable()
export class ProposalsRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async insert(tx: DbExecutor, data: NewProposal): Promise<ProposalRow> {
    const [row] = await tx.insert(proposals).values(data).returning();
    if (!row) throw new Error("Insert into proposals returned no row");
    return row;
  }

  async findByIdForOwner(
    ownerId: string,
    id: string,
    tx: DbExecutor = this.db,
  ): Promise<ProposalRow | null> {
    const [row] = await tx
      .select()
      .from(proposals)
      .where(and(eq(proposals.id, id), eq(proposals.ownerId, ownerId)))
      .limit(1);
    return row ?? null;
  }

  // Fetches limit + 1. The owner filter always applies, so a forged cursor only moves within these rows.
  async listForOwner(
    ownerId: string,
    options: ListProposalsOptions,
    tx: DbExecutor = this.db,
  ): Promise<ProposalRow[]> {
    const direction = options.sort === "createdAt" ? "asc" : "desc";
    const pattern = options.q === undefined ? undefined : toLikePattern(options.q);

    return tx
      .select()
      .from(proposals)
      .where(
        and(
          eq(proposals.ownerId, ownerId),
          options.status === undefined ? undefined : eq(proposals.status, options.status),
          options.clientId === undefined ? undefined : eq(proposals.clientId, options.clientId),
          pattern === undefined
            ? undefined
            : or(ilikeEscaped(proposals.title, pattern), ilikeEscaped(proposals.number, pattern)),
          options.after === undefined
            ? undefined
            : afterKey(KEYSET_COLUMNS, direction, options.after),
        ),
      )
      .orderBy(...keysetOrder(KEYSET_COLUMNS, direction))
      .limit(options.limit + 1);
  }

  async lockForOwner(tx: DbExecutor, ownerId: string, id: string): Promise<ProposalRow | null> {
    const [row] = await tx
      .select()
      .from(proposals)
      .where(and(eq(proposals.id, id), eq(proposals.ownerId, ownerId)))
      .limit(1)
      .for("update");
    return row ?? null;
  }

  async updateDraftForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    patch: ProposalDraftPatch,
  ): Promise<ProposalRow | null> {
    const [row] = await tx
      .update(proposals)
      .set(patch)
      .where(
        and(eq(proposals.id, id), eq(proposals.ownerId, ownerId), eq(proposals.status, "draft")),
      )
      .returning();
    return row ?? null;
  }

  async replaceLineItems(
    tx: DbExecutor,
    ownerId: string,
    proposalId: string,
    lines: readonly NewLineItem[],
  ): Promise<ProposalLineItemRow[] | null> {
    if (!(await this.isOwnedBy(tx, ownerId, proposalId))) return null;
    await tx
      .delete(proposalLineItems)
      .where(
        and(eq(proposalLineItems.ownerId, ownerId), eq(proposalLineItems.proposalId, proposalId)),
      );
    if (lines.length === 0) return [];
    return tx
      .insert(proposalLineItems)
      .values(lines.map((line, position) => ({ ...line, ownerId, proposalId, position })))
      .returning();
  }

  async replaceMilestones(
    tx: DbExecutor,
    ownerId: string,
    proposalId: string,
    milestones: readonly NewMilestone[],
  ): Promise<ProposalMilestoneRow[] | null> {
    if (!(await this.isOwnedBy(tx, ownerId, proposalId))) return null;
    await tx
      .delete(proposalMilestones)
      .where(
        and(eq(proposalMilestones.ownerId, ownerId), eq(proposalMilestones.proposalId, proposalId)),
      );
    if (milestones.length === 0) return [];
    return tx
      .insert(proposalMilestones)
      .values(
        milestones.map((milestone, position) => ({ ...milestone, ownerId, proposalId, position })),
      )
      .returning();
  }

  async findLineItemsForOwner(
    ownerId: string,
    proposalId: string,
    tx: DbExecutor = this.db,
  ): Promise<ProposalLineItemRow[]> {
    return tx
      .select()
      .from(proposalLineItems)
      .where(
        and(eq(proposalLineItems.ownerId, ownerId), eq(proposalLineItems.proposalId, proposalId)),
      )
      .orderBy(asc(proposalLineItems.position));
  }

  async findMilestonesForOwner(
    ownerId: string,
    proposalId: string,
    tx: DbExecutor = this.db,
  ): Promise<ProposalMilestoneRow[]> {
    return tx
      .select()
      .from(proposalMilestones)
      .where(
        and(eq(proposalMilestones.ownerId, ownerId), eq(proposalMilestones.proposalId, proposalId)),
      )
      .orderBy(asc(proposalMilestones.position));
  }

  // Returns null when nothing matched, so the caller can reload the row.
  async transitionForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    from: readonly ProposalStatus[],
    patch: ProposalTransitionPatch,
  ): Promise<ProposalRow | null> {
    const [row] = await tx
      .update(proposals)
      .set(patch)
      .where(
        and(
          eq(proposals.id, id),
          eq(proposals.ownerId, ownerId),
          inArray(proposals.status, [...from]),
        ),
      )
      .returning();
    return row ?? null;
  }

  async deleteDraftForOwner(tx: DbExecutor, ownerId: string, id: string): Promise<boolean> {
    const deleted = await tx
      .delete(proposals)
      .where(
        and(
          eq(proposals.id, id),
          eq(proposals.ownerId, ownerId),
          eq(proposals.status, "draft"),
          eq(proposals.revision, 0),
        ),
      )
      .returning({ id: proposals.id });
    return deleted.length > 0;
  }

  private async isOwnedBy(tx: DbExecutor, ownerId: string, id: string): Promise<boolean> {
    return (
      (await tx.$count(proposals, and(eq(proposals.id, id), eq(proposals.ownerId, ownerId)))) > 0
    );
  }

  // system
  async findByIdForSystem(id: string, tx: DbExecutor = this.db): Promise<ProposalRow | null> {
    const [row] = await tx.select().from(proposals).where(eq(proposals.id, id)).limit(1);
    return row ?? null;
  }

  // system: scoped by the token, not an owner
  async findByTokenHash(hash: string, tx: DbExecutor = this.db): Promise<ProposalRow | null> {
    const [row] = await tx
      .select()
      .from(proposals)
      .where(eq(proposals.publicTokenHash, hash))
      .limit(1);
    return row ?? null;
  }

  // system: scoped by the token, not an owner
  async transitionByTokenHash(
    tx: DbExecutor,
    hash: string,
    from: readonly ProposalStatus[],
    activeAt: Date,
    patch: ProposalTransitionPatch,
  ): Promise<ProposalRow | null> {
    const [row] = await tx
      .update(proposals)
      .set(patch)
      .where(
        and(
          eq(proposals.publicTokenHash, hash),
          inArray(proposals.status, [...from]),
          isNull(proposals.publicTokenRevokedAt),
          or(isNull(proposals.expiresAt), gt(proposals.expiresAt, activeAt)),
        ),
      )
      .returning();
    return row ?? null;
  }

  // system
  async markViewed(tx: DbExecutor, id: string, viewedAt: Date): Promise<ProposalRow | null> {
    const [row] = await tx
      .update(proposals)
      .set({ viewedAt })
      .where(and(eq(proposals.id, id), eq(proposals.status, "sent"), isNull(proposals.viewedAt)))
      .returning();
    return row ?? null;
  }

  // system
  async expireDue(tx: DbExecutor, now: Date, limit: number): Promise<ExpiredProposal[]> {
    const due = tx
      .select({ id: proposals.id })
      .from(proposals)
      .where(and(eq(proposals.status, "sent"), lte(proposals.expiresAt, now)))
      .orderBy(asc(proposals.expiresAt))
      .limit(limit)
      .for("update", { skipLocked: true });
    return tx
      .update(proposals)
      .set({ status: "expired", expiredAt: now })
      .where(and(inArray(proposals.id, due), eq(proposals.status, "sent")))
      .returning({ id: proposals.id, ownerId: proposals.ownerId, revision: proposals.revision });
  }
}
