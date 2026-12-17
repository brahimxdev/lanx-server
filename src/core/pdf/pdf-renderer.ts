import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import type { Browser } from "playwright-core";
import { pdfConfig, type PdfConfig } from "@/config/index.js";
import type { SafeHtml } from "./html.js";
import { PdfRendererUnavailableError, PdfRenderTimeoutError } from "./pdf.errors.js";

export interface RenderPdfOptions {
  format?: "A4" | "Letter";
  signal?: AbortSignal;
}

interface BrowserSlot {
  browser: Browser;
  renders: number;
  inFlight: number;
  retired: boolean;
}

const MARGIN = { top: "18mm", bottom: "18mm", left: "16mm", right: "16mm" };

class Semaphore {
  private active = 0;
  private readonly waiters: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  acquire(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.active < this.limit) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        const index = this.waiters.indexOf(grant);
        if (index !== -1) this.waiters.splice(index, 1);
        reject(signal.reason);
      };
      this.waiters.push(grant);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  release(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.active--;
  }
}

const untilAborted = <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });

@Injectable()
export class PdfRenderer implements OnApplicationShutdown {
  private readonly logger = new Logger(PdfRenderer.name);
  private readonly slots: Semaphore;
  private readonly browsers = new Set<BrowserSlot>();
  private active: BrowserSlot | null = null;
  private launching: Promise<BrowserSlot> | null = null;

  constructor(@Inject(pdfConfig.KEY) private readonly config: PdfConfig) {
    this.slots = new Semaphore(config.maxConcurrentRenders);
  }

  async render(html: string | SafeHtml, options: RenderPdfOptions = {}): Promise<Buffer> {
    const started = performance.now();
    const timeout = AbortSignal.timeout(this.config.renderTimeoutMs);
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;

    try {
      await this.slots.acquire(signal);
      try {
        const pdf = await this.renderWithBrowser(String(html), options.format ?? "A4", signal);
        this.logger.debug("Rendered PDF", {
          bytes: pdf.length,
          ms: Math.round(performance.now() - started),
        });
        return pdf;
      } finally {
        this.slots.release();
      }
    } catch (error) {
      if (timeout.aborted && !options.signal?.aborted) {
        throw new PdfRenderTimeoutError(this.config.renderTimeoutMs, { cause: error });
      }
      throw error;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.launching?.catch(() => undefined);
    this.active = null;
    await Promise.all([...this.browsers].map((slot) => this.close(slot)));
  }

  private async renderWithBrowser(
    html: string,
    format: NonNullable<RenderPdfOptions["format"]>,
    signal: AbortSignal,
  ): Promise<Buffer> {
    const slot = await untilAborted(this.browser(), signal);
    slot.inFlight++;
    slot.renders++;
    if (slot.renders >= this.config.browserMaxRenders) this.retire(slot);

    try {
      return await this.renderPage(slot.browser, html, format, signal);
    } finally {
      slot.inFlight--;
      if (slot.retired && slot.inFlight === 0) void this.close(slot);
    }
  }

  private async renderPage(
    browser: Browser,
    html: string,
    format: NonNullable<RenderPdfOptions["format"]>,
    signal: AbortSignal,
  ): Promise<Buffer> {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const work = async () => {
      await context.route("**/*", (route) =>
        route.request().url().startsWith("data:") ? route.continue() : route.abort(),
      );
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: "load", timeout: this.config.renderTimeoutMs });
      return await page.pdf({ format, printBackground: true, margin: MARGIN });
    };

    try {
      // Raced, not awaited alone: a newPage() caught by the close never settles.
      return await untilAborted(work(), signal);
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  private browser(): Promise<BrowserSlot> {
    if (this.active) return Promise.resolve(this.active);
    this.launching ??= this.launch()
      .then((slot) => {
        if (!slot.retired) this.active = slot;
        return slot;
      })
      .finally(() => {
        this.launching = null;
      });
    return this.launching;
  }

  private async launch(): Promise<BrowserSlot> {
    const { chromium } = await import("playwright-core");
    let browser: Browser;
    try {
      browser = await chromium.launch({
        executablePath: this.config.chromiumPath,
        args: ["--disable-dev-shm-usage"],
      });
    } catch (error) {
      throw new PdfRendererUnavailableError(this.config.chromiumPath, { cause: error });
    }

    const slot: BrowserSlot = { browser, renders: 0, inFlight: 0, retired: false };
    this.browsers.add(slot);
    browser.on("disconnected", () => {
      this.logger.warn("Chromium disconnected", { renders: slot.renders });
      this.retire(slot);
    });
    this.logger.log("Launched Chromium", { version: browser.version() });
    return slot;
  }

  private retire(slot: BrowserSlot): void {
    if (slot.retired) return;
    slot.retired = true;
    if (this.active === slot) this.active = null;
    if (slot.inFlight === 0) void this.close(slot);
  }

  private async close(slot: BrowserSlot): Promise<void> {
    this.browsers.delete(slot);
    await slot.browser.close().catch((error: unknown) => {
      this.logger.warn("Closing Chromium failed", { error: String(error) });
    });
  }
}
