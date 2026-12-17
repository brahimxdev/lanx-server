import { Processor } from "@nestjs/bullmq";
import { type JobHandlers, QueueProcessor } from "@/core/queues/index.js";
import { Clock } from "@/core/time/index.js";
import { ContractPdfService, ContractPdfTooLargeError } from "./contract-pdf.service.js";
import {
  contractsMaintenanceQueue,
  type ContractsMaintenanceQueue,
  contractsQueue,
  type ContractsQueue,
} from "./contracts.queue.js";

@Processor(contractsQueue.name, { concurrency: 1 })
export class ContractsProcessor extends QueueProcessor<ContractsQueue> {
  protected readonly definition = contractsQueue;

  protected readonly handlers: JobHandlers<ContractsQueue> = {
    "render-signed-pdf": ({ contractId }, { signal }) =>
      this.contractPdfService.renderSignedPdf(contractId, signal),
  };

  constructor(private readonly contractPdfService: ContractPdfService) {
    super();
  }

  protected override isPermanent(error: unknown): boolean {
    return error instanceof ContractPdfTooLargeError;
  }
}

@Processor(contractsMaintenanceQueue.name, { concurrency: 1 })
export class ContractsMaintenanceProcessor extends QueueProcessor<ContractsMaintenanceQueue> {
  protected readonly definition = contractsMaintenanceQueue;

  protected readonly handlers: JobHandlers<ContractsMaintenanceQueue> = {
    "reconcile-pdf": () => this.contractPdfService.reconcile(this.clock.now()),
  };

  constructor(
    private readonly contractPdfService: ContractPdfService,
    private readonly clock: Clock,
  ) {
    super();
  }
}
