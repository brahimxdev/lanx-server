import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { paymentsConfig, type PaymentsConfig } from "@/config/index.js";
import {
  BachsRequestRefusedError,
  PaymentsGateway,
  type ProviderLink,
} from "@/core/bachs/index.js";
import type { Database } from "@/core/database/database.types.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { type CountryCode, isCountryCode } from "@/core/reference/countries.js";
import { Clock } from "@/core/time/index.js";
import { type SenderProfile, UsersService } from "@/modules/users/users.service.js";
import { capabilitiesToRequest, needsInternationalPayouts } from "./domain/capabilities.js";
import { canCollect } from "./domain/payment-methods.js";
import { PaymentAccountsRepository } from "./payment-accounts.repository.js";
import { PaymentsErrors } from "./payments.errors.js";
import type { StartOnboardingRequest } from "./payments.schemas.js";
import type { PaymentAccountRow } from "./payments.tables.js";

@Injectable()
export class PaymentAccountsService {
  private readonly logger = new Logger(PaymentAccountsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly paymentAccountsRepository: PaymentAccountsRepository,
    private readonly usersService: UsersService,
    private readonly gateway: PaymentsGateway,
    private readonly clock: Clock,
    @Inject(paymentsConfig.KEY) private readonly config: PaymentsConfig,
  ) {}

  get(ownerId: string): Promise<PaymentAccountRow | null> {
    return this.paymentAccountsRepository.findForOwner(ownerId);
  }

  async startOnboarding(ownerId: string, input: StartOnboardingRequest): Promise<ProviderLink> {
    const existing = await this.paymentAccountsRepository.findForOwner(ownerId);
    const accountId =
      existing?.providerAccountId ?? (await this.createAccount(ownerId, existing, input));

    return this.requestLink(ownerId, "This payment account can't be onboarded.", () =>
      // Never "update": Bachs refuses it when nothing is owed, and it opens the same page.
      this.gateway.createAccountLink(accountId, {
        type: "onboarding",
        returnUrl: `${this.config.settingsUrl}?onboarding=return`,
        refreshUrl: `${this.config.settingsUrl}?onboarding=refresh`,
      }),
    );
  }

  /** Takes the Bachs account id, as webhooks do. Null when no owner has it. */
  async sync(accountId: string): Promise<PaymentAccountRow | null> {
    if (!(await this.paymentAccountsRepository.findByProviderAccountId(accountId))) return null;

    const readStartedAt = this.clock.now();
    const { capabilities, requirementsDue } = await this.gateway.getAccount(accountId);
    const synced = await this.paymentAccountsRepository.applySync(this.db, accountId, {
      capabilities,
      requirementsDue,
      collectionReady: canCollect(capabilities),
      readStartedAt,
    });
    return synced ?? this.paymentAccountsRepository.findByProviderAccountId(accountId);
  }

  async refresh(ownerId: string): Promise<PaymentAccountRow> {
    const synced = await this.sync(await this.requireAccountId(ownerId));
    if (!synced) throw notFound();
    return synced;
  }

  async createDashboardLink(ownerId: string): Promise<{ url: string }> {
    const accountId = await this.requireAccountId(ownerId);
    return this.requestLink(ownerId, "Finish setting up your payment account first.", () =>
      this.gateway.createLoginLink(accountId),
    );
  }

  private async createAccount(
    ownerId: string,
    existing: PaymentAccountRow | null,
    input: StartOnboardingRequest,
  ): Promise<string> {
    const sender = await this.usersService.getSenderProfile(ownerId);
    const row = existing ?? (await this.insertAccount(ownerId, sender, input));
    if (row.providerAccountId) return row.providerAccountId;

    const country = row.country as CountryCode;
    try {
      const { id } = await this.gateway.createAccount(
        {
          contactEmail: sender.email,
          displayName: sender.businessName,
          country,
          entityType: row.entityType,
          capabilities: capabilitiesToRequest(country),
          internationalPayouts: needsInternationalPayouts(country),
        },
        `account-${row.id}`,
      );
      const stored = await this.paymentAccountsRepository.setProviderAccountIdForOwner(
        this.db,
        ownerId,
        id,
      );
      if (stored) this.logger.log("Payment account created", { ownerId, paymentAccountId: row.id });
    } catch (error) {
      if (!(error instanceof BachsRequestRefusedError)) throw error;
      this.logger.error("Bachs refused to create the account", {
        ownerId,
        errorCode: error.errorCode,
      });
      // Kept, the row would pin the owner to the country and entity type Bachs refused.
      await this.paymentAccountsRepository.deleteUncreatedForOwner(this.db, ownerId, row.id);
      const winner = await this.paymentAccountsRepository.findForOwner(ownerId);
      if (winner?.providerAccountId) return winner.providerAccountId;
      throw new AppException(PaymentsErrors.PAYMENT_ACCOUNT_REFUSED, { cause: error });
    }

    const current = await this.paymentAccountsRepository.findForOwner(ownerId);
    if (!current?.providerAccountId) throw new AppException(PlatformErrors.SERVICE_UNAVAILABLE);
    return current.providerAccountId;
  }

  private async insertAccount(
    ownerId: string,
    sender: SenderProfile,
    input: StartOnboardingRequest,
  ): Promise<PaymentAccountRow> {
    const country = input.country ?? sender.address.country;
    const { entityType } = input;
    if (!country || !isCountryCode(country) || !entityType) {
      throw new AppException(PlatformErrors.VALIDATION_FAILED, {
        extensions: {
          errors: [
            ...(!country || !isCountryCode(country) ? [required("country")] : []),
            ...(!entityType ? [required("entityType")] : []),
          ],
        },
      });
    }
    const row =
      (await this.paymentAccountsRepository.insert(this.db, { ownerId, country, entityType })) ??
      (await this.paymentAccountsRepository.findForOwner(ownerId));
    if (!row) throw new AppException(PlatformErrors.SERVICE_UNAVAILABLE);
    return row;
  }

  private async requireAccountId(ownerId: string): Promise<string> {
    const account = await this.paymentAccountsRepository.findForOwner(ownerId);
    if (!account?.providerAccountId) throw notFound();
    return account.providerAccountId;
  }

  private async requestLink<T>(
    ownerId: string,
    refusedDetail: string,
    request: () => Promise<T>,
  ): Promise<T> {
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof BachsRequestRefusedError)) throw error;
      this.logger.warn("Bachs refused an account link", { ownerId, errorCode: error.errorCode });
      throw new AppException(PlatformErrors.CONFLICT, { detail: refusedDetail, cause: error });
    }
  }
}

const required = (path: string) => ({ path, message: "Required" });

const notFound = () =>
  new AppException(PlatformErrors.NOT_FOUND, { detail: "Payment account not found." });
