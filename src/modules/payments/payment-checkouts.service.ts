import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { paymentsConfig, type PaymentsConfig } from "@/config/index.js";
import {
  BachsOutcomeUnknownError,
  BachsRequestRefusedError,
  type CheckoutInput,
  isAmountRefusal,
  type OpenedCheckout,
  PaymentsGateway,
} from "@/core/bachs/index.js";
import type { Database } from "@/core/database/database.types.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { PublicLinksService } from "@/core/public-links/index.js";
import type { CurrencyCode } from "@/core/reference/currencies.js";
import { Clock } from "@/core/time/index.js";
import { InvoicesService } from "@/modules/invoices/invoices.service.js";
import type { InvoiceRow } from "@/modules/invoices/invoices.tables.js";
import {
  checkoutBody,
  checkoutIdempotencyKey,
  checkoutReference,
  platformFeeFor,
} from "./domain/checkout-body.js";
import { nextCheckoutStep } from "./domain/checkout-reuse.js";
import { allowedFrom, targetOf } from "./domain/checkout-status.js";
import { type OnlinePaymentMethod, paymentMethodsFor } from "./domain/payment-methods.js";
import { PaymentAccountsRepository } from "./payment-accounts.repository.js";
import { PaymentCheckoutsRepository } from "./payment-checkouts.repository.js";
import { PaymentsErrors } from "./payments.errors.js";
import type { PaymentAccountRow, PaymentCheckoutRow } from "./payments.tables.js";

const FIRST_CHECK_MS = 15 * 60_000;
const IN_PROGRESS_RETRY = { "Retry-After": "5" } as const;

export interface PaymentOptions {
  invoice: InvoiceRow;
  /** Empty when the invoice can't be paid online. */
  methods: OnlinePaymentMethod[];
}

export interface OpenCheckout {
  url: string;
  expiresAt: Date;
}

interface PendingCheckout {
  checkout: PaymentCheckoutRow;
  accountId: string;
  input: CheckoutInput;
}

@Injectable()
export class PaymentCheckoutsService {
  private readonly logger = new Logger(PaymentCheckoutsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly paymentCheckoutsRepository: PaymentCheckoutsRepository,
    private readonly paymentAccountsRepository: PaymentAccountsRepository,
    private readonly invoicesService: InvoicesService,
    private readonly publicLinks: PublicLinksService,
    private readonly gateway: PaymentsGateway,
    private readonly clock: Clock,
    @Inject(paymentsConfig.KEY) private readonly config: PaymentsConfig,
  ) {}

  async options(token: string): Promise<PaymentOptions> {
    const invoice = await this.invoicesService.requirePayableByToken(token);
    const account = await this.paymentAccountsRepository.findForOwner(invoice.ownerId);
    return { invoice, methods: onlineMethods(invoice, account) };
  }

  async start(token: string): Promise<OpenCheckout> {
    const { ownerId, id: invoiceId } = await this.invoicesService.requirePayableByToken(token);
    const prepared = await this.prepare(
      ownerId,
      invoiceId,
      this.publicLinks.urlFor("invoices", token),
    );
    // Bachs is called after the transaction, so a slow answer never holds the invoice's lock.
    return "input" in prepared ? this.open(prepared) : prepared;
  }

  private prepare(
    ownerId: string,
    invoiceId: string,
    invoiceUrl: string,
  ): Promise<OpenCheckout | PendingCheckout> {
    return this.db.transaction(async (tx) => {
      const invoice = await this.invoicesService.lockForPayment(tx, ownerId, invoiceId);
      const account = await this.paymentAccountsRepository.findForOwner(ownerId, tx);
      const methods = onlineMethods(invoice, account);
      if (!account?.providerAccountId || methods.length === 0) {
        throw new AppException(PaymentsErrors.PAYMENT_UNAVAILABLE);
      }

      const now = this.clock.now();
      const latest = await this.paymentCheckoutsRepository.findLatestForOwner(
        ownerId,
        invoiceId,
        tx,
      );
      const step = nextCheckoutStep(latest, invoice.amountDue, now);
      if (latest && step === "reuse") return toOpenCheckout(latest);
      if (step === "in_progress") {
        throw new AppException(PaymentsErrors.PAYMENT_CHECKOUT_IN_PROGRESS, {
          headers: IN_PROGRESS_RETRY,
        });
      }

      const claimed =
        latest && step === "take_over"
          ? await this.paymentCheckoutsRepository.claimForOwner(tx, ownerId, latest.id, now)
          : null;
      const attempt = (latest?.attempt ?? 0) + 1;
      const checkout =
        claimed ??
        (await this.paymentCheckoutsRepository.insert(tx, {
          ownerId,
          invoiceId,
          paymentAccountId: account.id,
          attempt,
          reference: checkoutReference(invoiceId, attempt),
          amount: invoice.amountDue,
          currency: invoice.currency,
          platformFee: platformFeeFor(invoice.amountDue, this.config.platformFeeBps),
          updatedAt: now,
        }));
      return {
        checkout,
        accountId: account.providerAccountId,
        input: checkoutBody({
          checkout,
          invoice,
          paymentMethodTypes: methods.map(({ providerType }) => providerType),
          invoiceUrl,
        }),
      };
    });
  }

  private async open(pending: PendingCheckout): Promise<OpenCheckout> {
    const { checkout } = pending;
    let session: OpenedCheckout;
    try {
      session = await this.createSession(pending);
    } catch (error) {
      if (!(error instanceof BachsRequestRefusedError)) throw error;
      throw await this.refuse(pending, error);
    }

    const { ownerId, invoiceId, id: checkoutId } = checkout;
    const opened = await this.paymentCheckoutsRepository.updateStatusForOwner(
      this.db,
      ownerId,
      checkoutId,
      allowedFrom("opened"),
      {
        status: targetOf("opened"),
        providerCheckoutId: session.id,
        url: session.url,
        expiresAt: session.expiresAt,
        nextCheckAt: new Date(this.clock.now().getTime() + FIRST_CHECK_MS),
      },
    );
    if (opened) {
      this.logger.log("Checkout opened", { ownerId, invoiceId, checkoutId });
      return toOpenCheckout(opened);
    }

    // A request that took this checkout over got the same session and stored it first.
    const latest = await this.paymentCheckoutsRepository.findLatestForOwner(ownerId, invoiceId);
    if (latest?.id !== checkoutId || latest.status !== "open") {
      throw new AppException(PlatformErrors.SERVICE_UNAVAILABLE);
    }
    return toOpenCheckout(latest);
  }

  private async createSession({
    checkout,
    accountId,
    input,
  }: PendingCheckout): Promise<OpenedCheckout> {
    const key = checkoutIdempotencyKey(checkout.invoiceId, checkout.attempt);
    try {
      return await this.gateway.createCheckoutSession(accountId, input, key);
    } catch (error) {
      if (!(error instanceof BachsOutcomeUnknownError)) throw error;
      return this.gateway.createCheckoutSession(accountId, input, key);
    }
  }

  private async refuse(
    { checkout, input }: PendingCheckout,
    error: BachsRequestRefusedError,
  ): Promise<AppException> {
    const { ownerId, invoiceId, id: checkoutId } = checkout;
    await this.paymentCheckoutsRepository.updateStatusForOwner(
      this.db,
      ownerId,
      checkoutId,
      allowedFrom("refused"),
      { status: targetOf("refused"), nextCheckAt: null },
    );
    if (isAmountRefusal(error, input)) {
      return new AppException(PaymentsErrors.PAYMENT_AMOUNT_UNSUPPORTED, { cause: error });
    }
    this.logger.error("Bachs refused to create a checkout", {
      ownerId,
      invoiceId,
      checkoutId,
      errorCode: error.errorCode,
    });
    return new AppException(PaymentsErrors.PAYMENT_UNAVAILABLE, { cause: error });
  }
}

const onlineMethods = (
  invoice: InvoiceRow,
  account: PaymentAccountRow | null,
): OnlinePaymentMethod[] =>
  invoice.status === "open" && account?.providerAccountId
    ? paymentMethodsFor(invoice.currency as CurrencyCode, account.capabilities)
    : [];

const toOpenCheckout = ({ id, url, expiresAt }: PaymentCheckoutRow): OpenCheckout => {
  if (url === null || expiresAt === null) throw new Error(`Checkout ${id} was never opened`);
  return { url, expiresAt };
};
