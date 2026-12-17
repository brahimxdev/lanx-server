import { buffer } from "node:stream/consumers";
import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { ActivityRecorder } from "@/core/activity/index.js";
import type { Database } from "@/core/database/database.types.js";
import { PdfRenderer } from "@/core/pdf/index.js";
import { InjectProducer, type QueueProducer } from "@/core/queues/index.js";
import type { CurrencyCode } from "@/core/reference/index.js";
import { getPurpose } from "@/core/storage/index.js";
import { FilesService } from "@/modules/files/files.service.js";
import { SystemFilesService } from "@/modules/files/system-files.service.js";
import { UsersService } from "@/modules/users/users.service.js";
import { ContractMailService, signedPdfFileName } from "./contract-mail.service.js";
import { contractsQueue, type ContractsQueue } from "./contracts.queue.js";
import { ContractsRepository } from "./contracts.repository.js";
import type { ContractRow, ContractSignatureRow } from "./contracts.tables.js";
import { SIGNER_PARTIES } from "./domain/signature.js";
import { type ContractPdfView, renderContractPdf } from "./templates/contract.pdf.js";

export const RECONCILE_PDF_AFTER_MS = 15 * 60_000;
export const RECONCILE_PDF_BATCH = 100;

export class ContractPdfTooLargeError extends Error {
  constructor(contractId: string, sizeBytes: number, maxBytes: number) {
    super(
      `Signed PDF of contract ${contractId} is ${sizeBytes} bytes, over the ${maxBytes}-byte cap`,
    );
    this.name = "ContractPdfTooLargeError";
  }
}

// Worker only: needs SystemFilesService and PdfRenderer, which the api doesn't load.
@Injectable()
export class ContractPdfService {
  private readonly logger = new Logger(ContractPdfService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly contractsRepository: ContractsRepository,
    private readonly filesService: FilesService,
    private readonly systemFiles: SystemFilesService,
    private readonly usersService: UsersService,
    private readonly activityRecorder: ActivityRecorder,
    private readonly pdfRenderer: PdfRenderer,
    private readonly contractMail: ContractMailService,
    @InjectProducer(contractsQueue) private readonly producer: QueueProducer<ContractsQueue>,
  ) {}

  async renderSignedPdf(contractId: string, signal?: AbortSignal): Promise<void> {
    const contract = await this.contractsRepository.findByIdForSystem(contractId);
    if (!contract || contract.status !== "signed") {
      this.logger.log("Contract gone or not signed, nothing to render", { contractId });
      return;
    }
    if (contract.signedPdfFileId !== null) {
      await this.contractMail.sendSigned(contract, contract.signedPdfFileId);
      return;
    }

    const { id, ownerId } = contract;
    const signatures = await this.contractsRepository.findSignatures(id, contract.revision);
    const view = this.viewOf(contract, signatures, {
      timeZone: await this.usersService.getTimezone(ownerId),
      logoDataUri: await this.logoOf(contract),
    });

    const body = await this.pdfRenderer.render(renderContractPdf(view), signal ? { signal } : {});
    const { maxBytes } = getPurpose("contract_pdf");
    if (body.length > maxBytes) throw new ContractPdfTooLargeError(id, body.length, maxBytes);

    const { fileId } = await this.systemFiles.storeSystemFile({
      ownerId,
      purpose: "contract_pdf",
      body,
      contentType: "application/pdf",
      fileName: signedPdfFileName(contract.number),
    });

    const attached = await this.db.transaction(async (tx) => {
      const updated = await this.contractsRepository.setSignedPdfIfAbsent(tx, id, fileId);
      if (!updated) return false;
      await this.filesService.claim(tx, {
        ownerId,
        fileId,
        purpose: "contract_pdf",
        ref: { type: "contract", id },
      });
      await this.activityRecorder.record(tx, {
        ownerId,
        subjectType: "contract",
        subjectId: id,
        action: "contract.pdf_generated",
        actor: "system",
        data: { revision: updated.revision },
      });
      return true;
    });

    if (!attached) {
      await this.db.transaction((tx) => this.filesService.release(tx, { ownerId, fileId }));
      this.logger.log("Signed PDF already attached by another run, released ours", {
        ownerId,
        contractId: id,
        fileId,
      });
      const winner = await this.contractsRepository.findByIdForSystem(id);
      if (winner?.status === "signed" && winner.signedPdfFileId !== null) {
        await this.contractMail.sendSigned(winner, winner.signedPdfFileId);
      }
      return;
    }
    this.logger.log("Signed PDF attached", { ownerId, contractId: id, fileId });
    await this.contractMail.sendSigned(contract, fileId);
  }

  async reconcile(now: Date): Promise<void> {
    const pending = await this.contractsRepository.findSignedWithoutPdf(
      new Date(now.getTime() - RECONCILE_PDF_AFTER_MS),
      RECONCILE_PDF_BATCH,
    );
    if (pending.length === 0) return;

    await this.producer.enqueueBulk(
      pending.map(({ id }) => ({
        name: "render-signed-pdf" as const,
        data: { contractId: id },
        options: { idempotencyKey: id },
      })),
    );
    this.logger.log("Re-enqueued signed PDFs", { count: pending.length });
  }

  private async logoOf(contract: ContractRow): Promise<string | null> {
    const logoFileId = contract.senderSnapshot?.logoFileId;
    if (!logoFileId) return null;
    try {
      const file = await this.filesService.getFile(contract.ownerId, logoFileId);
      const bytes = await buffer(await this.systemFiles.openReadStream(logoFileId));
      const contentType = file.contentType ?? file.declaredContentType;
      return `data:${contentType};base64,${bytes.toString("base64")}`;
    } catch (err) {
      this.logger.warn("Logo left out of the signed PDF", {
        contractId: contract.id,
        logoFileId,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  private viewOf(
    contract: ContractRow,
    signatures: readonly ContractSignatureRow[],
    extra: Pick<ContractPdfView, "timeZone" | "logoDataUri">,
  ): ContractPdfView {
    const { id, clientSnapshot, senderSnapshot, contentHash } = contract;
    if (!clientSnapshot || !senderSnapshot || !contentHash) {
      throw new Error(`Signed contract ${id} is missing its snapshots or content hash`);
    }
    return {
      number: contract.number,
      revision: contract.revision,
      title: contract.title,
      scope: contract.scope,
      terms: contract.terms,
      currency: contract.currency as CurrencyCode,
      taxRateBps: contract.taxRateBps,
      totalAmount: contract.totalAmount,
      milestones: contract.milestoneSchedule,
      contentHash,
      client: clientSnapshot,
      sender: senderSnapshot,
      signatures: [...signatures]
        .sort((a, b) => SIGNER_PARTIES.indexOf(a.party) - SIGNER_PARTIES.indexOf(b.party))
        .map((s) => ({
          party: s.party,
          name: s.signerName,
          email: s.signerEmail,
          signedAt: s.signedAt,
          ip: s.ip,
          userAgent: s.userAgent,
          consentVersion: s.consentVersion,
        })),
      ...extra,
    };
  }
}
