import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import {
  type ActivityActor,
  type ActivityEventRow,
  ActivityRecorder,
} from "@/core/activity/index.js";
import type { MilestoneInput } from "@/core/billing/index.js";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import {
  decodeCursor,
  encodeCursor,
  type FieldError,
  type Page,
  toPage,
} from "@/core/http/index.js";
import { MoneyRangeError, lineAmount, sumMinor } from "@/core/money/index.js";
import { DocumentNumbers } from "@/core/numbering/index.js";
import { DomainEvents } from "@/core/outbox/index.js";
import { isWellFormedToken, PublicLinksService } from "@/core/public-links/index.js";
import { Clock } from "@/core/time/index.js";
import { ClientsService } from "@/modules/clients/clients.service.js";
import { UsersService } from "@/modules/users/users.service.js";
import { expiresAtFor, todayIn } from "./domain/expires-at.js";
import { problemsOf } from "./domain/proposal-sendability.js";
import { allowedFrom, assertTransition, type ProposalStatus } from "./domain/proposal-status.js";
import { isPublicLinkActive } from "./domain/public-link.js";
import { computeTotals, type ProposalTotals } from "./domain/proposal-totals.js";
import { ProposalsErrors } from "./proposals.errors.js";
import { proposalAccepted, proposalDeclined, proposalSent } from "./proposals.events.js";
import {
  type AcceptedProposal,
  type ProposalDetail,
  type ProposalListRow,
  toClientSnapshot,
  toDraftPatch,
  toMilestoneRows,
  toAcceptedProposal,
  toSenderSnapshot,
} from "./proposals.mapper.js";
import {
  type NewLineItem,
  type ProposalTransitionPatch,
  ProposalsRepository,
} from "./proposals.repository.js";
import type {
  AcceptProposalRequest,
  ActivityQuery,
  CreateProposalRequest,
  DeclineProposalRequest,
  LineItemInput,
  ListProposalsQuery,
  UpdateProposalRequest,
} from "./proposals.schemas.js";
import type { ProposalLineItemRow, ProposalMilestoneRow, ProposalRow } from "./proposals.tables.js";

const proposalNotFound = () =>
  new AppException(PlatformErrors.NOT_FOUND, { detail: "Proposal not found." });

interface Pricing {
  lines: readonly { quantity: number | string; unitAmount: number }[];
  milestones: readonly { amount: number }[];
  newMilestones?: readonly MilestoneInput[] | undefined;
  discount: number;
  taxRateBps: number;
}

interface Priced {
  lineAmounts: number[];
  totals: ProposalTotals;
}

const tryMoney = <T>(compute: () => T, errors: FieldError[], path: string): T | undefined => {
  try {
    return compute();
  } catch (err) {
    if (!(err instanceof MoneyRangeError)) throw err;
    errors.push({ path, message: err.message });
    return undefined;
  }
};

// Checked here so the request fails with a field path, before a CHECK constraint would.
const price = ({ lines, milestones, newMilestones, discount, taxRateBps }: Pricing): Priced => {
  const errors: FieldError[] = [];
  const lineAmounts = lines.map(
    (line, i) =>
      tryMoney(() => lineAmount(line.unitAmount, line.quantity), errors, `lineItems.${i}`) ?? 0,
  );
  newMilestones?.forEach((milestone, i) => {
    if (milestone.invoiceTrigger === "on_due_date" && !milestone.dueOn) {
      errors.push({
        path: `milestones.${i}.dueOn`,
        message: "Required when invoiceTrigger is on_due_date",
      });
    }
  });
  tryMoney(() => sumMinor(milestones.map((m) => m.amount)), errors, "milestones");

  const subtotal =
    errors.length === 0 ? tryMoney(() => sumMinor(lineAmounts), errors, "lineItems") : undefined;
  if (subtotal !== undefined && discount > subtotal) {
    errors.push({ path: "discount", message: "Must not exceed the subtotal" });
  }
  const totals =
    errors.length === 0
      ? tryMoney(() => computeTotals({ lineAmounts, discount, taxRateBps }), errors, "taxRateBps")
      : undefined;

  if (!totals || errors.length > 0) {
    throw new AppException(PlatformErrors.VALIDATION_FAILED, { extensions: { errors } });
  }
  return { lineAmounts, totals };
};

const toLineRows = (lines: readonly LineItemInput[], amounts: readonly number[]): NewLineItem[] =>
  lines.map((line, i) => ({
    description: line.description,
    quantity: line.quantity.toFixed(3),
    unitAmount: line.unitAmount,
    amount: amounts[i] ?? 0,
  }));

export interface ProposalContent {
  proposal: ProposalRow;
  lines: ProposalLineItemRow[];
  milestones: ProposalMilestoneRow[];
}

const LINKED_STATUSES: ReadonlySet<ProposalRow["status"]> = new Set([
  "sent",
  "accepted",
  "declined",
]);

export interface AcceptanceEvidence {
  ip: string | null;
  userAgent: string | null;
}

interface PublicAction {
  action: "accept" | "decline";
  repeatOf: ProposalStatus;
  patch: ProposalTransitionPatch;
  topic: typeof proposalAccepted | typeof proposalDeclined;
}

const storedTotals = ({ subtotal, tax, total }: ProposalTotals) => ({ subtotal, tax, total });

@Injectable()
export class ProposalsService {
  private readonly logger = new Logger(ProposalsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly proposalsRepository: ProposalsRepository,
    private readonly clientsService: ClientsService,
    private readonly usersService: UsersService,
    private readonly documentNumbers: DocumentNumbers,
    private readonly activityRecorder: ActivityRecorder,
    private readonly clock: Clock,
    private readonly publicLinks: PublicLinksService,
    private readonly events: DomainEvents,
  ) {}

  async create(ownerId: string, body: CreateProposalRequest): Promise<ProposalDetail> {
    const saved = await this.db.transaction(async (tx) => {
      await this.clientsService.requireActiveForOwner(ownerId, body.clientId, tx);
      const { lineAmounts, totals } = price({
        lines: body.lineItems,
        milestones: body.milestones,
        newMilestones: body.milestones,
        discount: body.discount,
        taxRateBps: body.taxRateBps,
      });
      const number = await this.documentNumbers.next(tx, ownerId, "proposal");

      const proposal = await this.proposalsRepository.insert(tx, {
        ownerId,
        number,
        clientId: body.clientId,
        title: body.title,
        summary: body.summary || null,
        terms: body.terms || null,
        currency: body.currency,
        billingType: body.billingType,
        discount: body.discount,
        taxRateBps: body.taxRateBps,
        validUntilOn: body.validUntilOn,
        ...storedTotals(totals),
      });
      const lines = await this.proposalsRepository.replaceLineItems(
        tx,
        ownerId,
        proposal.id,
        toLineRows(body.lineItems, lineAmounts),
      );
      const milestones = await this.proposalsRepository.replaceMilestones(
        tx,
        ownerId,
        proposal.id,
        toMilestoneRows(body.milestones),
      );
      await this.record(tx, proposal, "proposal.created");
      this.logger.log(`Proposal ${proposal.id} created for owner ${ownerId}`);
      return { proposal, lines: lines ?? [], milestones: milestones ?? [] };
    });
    return this.toDetail(ownerId, saved);
  }

  async get(ownerId: string, id: string): Promise<ProposalDetail> {
    const proposal = await this.proposalsRepository.findByIdForOwner(ownerId, id);
    if (!proposal) throw proposalNotFound();
    const [lines, milestones] = await Promise.all([
      this.proposalsRepository.findLineItemsForOwner(ownerId, id),
      this.proposalsRepository.findMilestonesForOwner(ownerId, id),
    ]);
    return this.toDetail(ownerId, { proposal, lines, milestones });
  }

  async list(ownerId: string, query: ListProposalsQuery): Promise<Page<ProposalListRow>> {
    const { sort, limit, cursor } = query;
    const after = cursor === undefined ? undefined : decodeCursor(cursor, sort, null);
    const rows = await this.proposalsRepository.listForOwner(ownerId, {
      status: query.status,
      clientId: query.clientId,
      q: query.q,
      sort,
      limit,
      after: after === undefined ? undefined : { id: after.id },
    });
    const page = toPage(rows, limit, (last) => encodeCursor(sort, { id: last.id }));

    const names = await this.clientsService.getDisplayNamesForOwner(
      ownerId,
      page.data.map((row) => row.clientId),
    );
    return {
      data: page.data.map((row) => ({ ...row, clientName: names.get(row.clientId) ?? "" })),
      nextCursor: page.nextCursor,
    };
  }

  async activity(
    ownerId: string,
    id: string,
    query: ActivityQuery,
  ): Promise<Page<ActivityEventRow>> {
    const proposal = await this.proposalsRepository.findByIdForOwner(ownerId, id);
    if (!proposal) throw proposalNotFound();
    return this.activityRecorder.listForSubjectForOwner(ownerId, "proposal", id, query);
  }

  async update(ownerId: string, id: string, body: UpdateProposalRequest): Promise<ProposalDetail> {
    const saved = await this.db.transaction(async (tx) => {
      const current = await this.proposalsRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw proposalNotFound();
      assertTransition(current.status, "edit");

      if (body.clientId !== undefined && body.clientId !== current.clientId) {
        await this.clientsService.requireActiveForOwner(ownerId, body.clientId, tx);
      }

      const [storedLines, storedMilestones] = await Promise.all([
        this.proposalsRepository.findLineItemsForOwner(ownerId, id, tx),
        this.proposalsRepository.findMilestonesForOwner(ownerId, id, tx),
      ]);
      const { lineAmounts, totals } = price({
        lines: body.lineItems ?? storedLines,
        milestones: body.milestones ?? storedMilestones,
        newMilestones: body.milestones,
        discount: body.discount ?? current.discount,
        taxRateBps: body.taxRateBps ?? current.taxRateBps,
      });

      const lines = body.lineItems
        ? await this.proposalsRepository.replaceLineItems(
            tx,
            ownerId,
            id,
            toLineRows(body.lineItems, lineAmounts),
          )
        : storedLines;
      const milestones = body.milestones
        ? await this.proposalsRepository.replaceMilestones(
            tx,
            ownerId,
            id,
            toMilestoneRows(body.milestones),
          )
        : storedMilestones;

      const proposal = await this.proposalsRepository.updateDraftForOwner(tx, ownerId, id, {
        ...toDraftPatch(body),
        ...storedTotals(totals),
      });
      if (!proposal) throw proposalNotFound();
      await this.record(tx, proposal, "proposal.updated");
      return { proposal, lines: lines ?? [], milestones: milestones ?? [] };
    });
    return this.toDetail(ownerId, saved);
  }

  async delete(ownerId: string, id: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const current = await this.proposalsRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw proposalNotFound();
      assertTransition(current.status, "delete");
      if (current.revision > 0) {
        throw new AppException(ProposalsErrors.PROPOSAL_INVALID_STATE, {
          detail: "A proposal that was sent before can't be deleted.",
        });
      }
      await this.activityRecorder.deleteForSubjectForOwner(tx, ownerId, "proposal", id);
      await this.proposalsRepository.deleteDraftForOwner(tx, ownerId, id);
    });
    this.logger.log(`Proposal ${id} of owner ${ownerId} deleted`);
  }

  async send(ownerId: string, id: string): Promise<ProposalDetail> {
    const saved = await this.db.transaction(async (tx) => {
      const current = await this.proposalsRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw proposalNotFound();
      assertTransition(current.status, "send");

      const [lines, milestones] = await Promise.all([
        this.proposalsRepository.findLineItemsForOwner(ownerId, id, tx),
        this.proposalsRepository.findMilestonesForOwner(ownerId, id, tx),
      ]);
      const timezone = await this.usersService.getTimezone(ownerId);
      const now = this.clock.now();
      const problems = this.problemsFor(current, lines, milestones, todayIn(timezone, now));
      if (problems.length > 0) {
        throw new AppException(ProposalsErrors.PROPOSAL_NOT_SENDABLE, {
          extensions: { problems },
        });
      }

      const client = await this.clientsService.requireActiveForOwner(ownerId, current.clientId, tx);
      const sender = await this.usersService.getSenderProfile(ownerId);
      const link = this.publicLinks.issue();

      const proposal = await this.proposalsRepository.transitionForOwner(
        tx,
        ownerId,
        id,
        allowedFrom("send"),
        {
          status: "sent",
          revision: current.revision + 1,
          sentAt: now,
          expiresAt: current.validUntilOn ? expiresAtFor(current.validUntilOn, timezone) : null,
          clientSnapshot: toClientSnapshot(client),
          senderSnapshot: toSenderSnapshot(sender),
          publicTokenHash: link.hash,
          publicTokenCiphertext: link.ciphertext,
          publicTokenRevokedAt: null,
          viewedAt: null,
        },
      );
      if (!proposal) throw proposalNotFound();
      await this.record(tx, proposal, "proposal.sent");
      await this.events.add(tx, proposalSent, {
        key: id,
        payload: { proposalId: id, ownerId, revision: proposal.revision },
      });
      return { proposal, lines, milestones };
    });
    this.logger.log("Proposal sent", {
      ownerId,
      proposalId: id,
      revision: saved.proposal.revision,
    });
    return this.toDetail(ownerId, saved);
  }

  async revise(ownerId: string, id: string): Promise<ProposalDetail> {
    const saved = await this.db.transaction(async (tx) => {
      const current = await this.proposalsRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw proposalNotFound();
      const [lines, milestones] = await Promise.all([
        this.proposalsRepository.findLineItemsForOwner(ownerId, id, tx),
        this.proposalsRepository.findMilestonesForOwner(ownerId, id, tx),
      ]);
      if (current.status === "draft")
        return { proposal: current, lines, milestones, revised: false };
      assertTransition(current.status, "revise");

      // The hash stays so the old link answers 410 rather than 404.
      const proposal = await this.proposalsRepository.transitionForOwner(
        tx,
        ownerId,
        id,
        allowedFrom("revise"),
        {
          status: "draft",
          publicTokenRevokedAt: this.clock.now(),
          viewedAt: null,
          declinedAt: null,
          declineReason: null,
          expiredAt: null,
          expiresAt: null,
        },
      );
      if (!proposal) throw proposalNotFound();
      await this.record(tx, proposal, "proposal.revised");
      return { proposal, lines, milestones, revised: true };
    });
    const { revised, ...content } = saved;
    if (revised) {
      this.logger.log("Proposal revised", {
        ownerId,
        proposalId: id,
        revision: content.proposal.revision,
      });
    }
    return this.toDetail(ownerId, content);
  }

  async viewPublic(token: string): Promise<ProposalContent> {
    const hash = this.hashOf(token);
    const now = this.clock.now();
    const found = await this.proposalsRepository.findByTokenHash(hash);
    if (!found) throw proposalNotFound();
    if (!isPublicLinkActive(found, now))
      throw new AppException(PlatformErrors.PUBLIC_LINK_INACTIVE);

    let proposal = found;
    if (found.status === "sent" && found.viewedAt === null) {
      proposal = await this.db.transaction(async (tx) => {
        const viewed = await this.proposalsRepository.markViewed(tx, found.id, now);
        if (!viewed) return found;
        await this.record(tx, viewed, "proposal.viewed", "client");
        return viewed;
      });
    }
    return this.withChildren(proposal);
  }

  async acceptPublic(
    token: string,
    body: AcceptProposalRequest,
    evidence: AcceptanceEvidence,
  ): Promise<ProposalContent> {
    const now = this.clock.now();
    return this.actPublic(token, now, {
      action: "accept",
      repeatOf: "accepted",
      patch: {
        status: "accepted",
        acceptedAt: now,
        acceptedByName: body.name,
        acceptedIp: evidence.ip,
        acceptedUserAgent: evidence.userAgent,
      },
      topic: proposalAccepted,
    });
  }

  async declinePublic(token: string, body: DeclineProposalRequest): Promise<ProposalContent> {
    const now = this.clock.now();
    return this.actPublic(token, now, {
      action: "decline",
      repeatOf: "declined",
      patch: { status: "declined", declinedAt: now, declineReason: body.reason || null },
      topic: proposalDeclined,
    });
  }

  async getAcceptedSnapshot(
    ownerId: string,
    id: string,
    tx: DbExecutor = this.db,
  ): Promise<AcceptedProposal> {
    const proposal = await this.proposalsRepository.findByIdForOwner(ownerId, id, tx);
    if (!proposal) throw proposalNotFound();
    if (proposal.status !== "accepted") {
      throw new AppException(ProposalsErrors.PROPOSAL_INVALID_STATE, {
        detail: "The proposal hasn't been accepted.",
      });
    }
    const [lines, milestones] = await Promise.all([
      this.proposalsRepository.findLineItemsForOwner(ownerId, id, tx),
      this.proposalsRepository.findMilestonesForOwner(ownerId, id, tx),
    ]);
    return toAcceptedProposal(proposal, lines, milestones);
  }

  private async actPublic(
    token: string,
    now: Date,
    { action, repeatOf, patch, topic }: PublicAction,
  ): Promise<ProposalContent> {
    const hash = this.hashOf(token);
    const { proposal, changed } = await this.db.transaction(async (tx) => {
      const updated = await this.proposalsRepository.transitionByTokenHash(
        tx,
        hash,
        allowedFrom(action),
        now,
        patch,
      );
      if (updated) {
        await this.record(tx, updated, `proposal.${repeatOf}`, "client");
        await this.events.add(tx, topic, {
          key: updated.id,
          payload: {
            proposalId: updated.id,
            ownerId: updated.ownerId,
            revision: updated.revision,
          },
        });
        return { proposal: updated, changed: true };
      }

      const current = await this.proposalsRepository.findByTokenHash(hash, tx);
      if (!current) throw proposalNotFound();
      if (current.status === repeatOf) return { proposal: current, changed: false };
      if (!isPublicLinkActive(current, now)) {
        throw new AppException(PlatformErrors.PUBLIC_LINK_INACTIVE);
      }
      assertTransition(current.status, action);
      throw proposalNotFound();
    });
    if (changed) {
      this.logger.log(`Proposal ${repeatOf}`, {
        ownerId: proposal.ownerId,
        proposalId: proposal.id,
        revision: proposal.revision,
      });
    }
    return this.withChildren(proposal);
  }

  private hashOf(token: string): string {
    if (!isWellFormedToken(token)) throw proposalNotFound();
    return this.publicLinks.hashToken(token);
  }

  private async withChildren(proposal: ProposalRow): Promise<ProposalContent> {
    const [lines, milestones] = await Promise.all([
      this.proposalsRepository.findLineItemsForOwner(proposal.ownerId, proposal.id),
      this.proposalsRepository.findMilestonesForOwner(proposal.ownerId, proposal.id),
    ]);
    return { proposal, lines, milestones };
  }

  private async record(
    tx: DbExecutor,
    proposal: ProposalRow,
    action: string,
    actor: ActivityActor = "owner",
  ): Promise<void> {
    await this.activityRecorder.record(tx, {
      ownerId: proposal.ownerId,
      subjectType: "proposal",
      subjectId: proposal.id,
      action,
      actor,
      data: { revision: proposal.revision },
    });
  }

  private problemsFor(
    proposal: ProposalRow,
    lines: readonly ProposalLineItemRow[],
    milestones: readonly ProposalMilestoneRow[],
    today: string,
  ) {
    return problemsOf({
      lines,
      milestones,
      billingType: proposal.billingType,
      discount: proposal.discount,
      subtotal: proposal.subtotal,
      validUntilOn: proposal.validUntilOn,
      today,
    });
  }

  private publicUrlOf(proposal: ProposalRow): string | null {
    if (
      !LINKED_STATUSES.has(proposal.status) ||
      proposal.publicTokenRevokedAt !== null ||
      proposal.publicTokenCiphertext === null
    ) {
      return null;
    }
    const token = this.publicLinks.reveal(proposal.publicTokenCiphertext);
    if (token === null) {
      this.logger.error("Public link could not be revealed", { proposalId: proposal.id });
      return null;
    }
    return this.publicLinks.urlFor("proposals", token);
  }

  private async toDetail(ownerId: string, content: ProposalContent): Promise<ProposalDetail> {
    const today = todayIn(await this.usersService.getTimezone(ownerId), this.clock.now());
    const { proposal, lines, milestones } = content;
    return {
      proposal,
      lines,
      milestones,
      problems: this.problemsFor(proposal, lines, milestones, today),
      publicUrl: this.publicUrlOf(proposal),
    };
  }
}
