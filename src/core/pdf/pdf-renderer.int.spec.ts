import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Request } from "playwright-core";
import type { PdfConfig } from "@/config/index.js";
import { html, PdfRenderer, PdfRendererUnavailableError, PdfRenderTimeoutError } from "./index.js";

const CHROMIUM_PATH = process.env.PDF_CHROMIUM_PATH ?? "/usr/bin/chromium";
const SRC = join(import.meta.dirname, "../..");
const STALL_URL = "https://stall.test/";
const STALLED_HTML = `<img src="${STALL_URL}never.png"><p>Waiting</p>`;

const configWith = (overrides: Partial<PdfConfig> = {}): PdfConfig => ({
  chromiumPath: CHROMIUM_PATH,
  maxConcurrentRenders: 2,
  browserMaxRenders: 200,
  renderTimeoutMs: 30_000,
  ...overrides,
});

const largeHtml = (paragraphs: number) =>
  `<main>${"<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>".repeat(paragraphs)}</main>`;

const isPdf = (buffer: Buffer) => buffer.subarray(0, 5).toString("latin1") === "%PDF-";

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.includes(".spec.") ? [path] : [];
  });

interface Probe {
  launches: number;
  browsers: Browser[];
  contexts: BrowserContext[];
  open: number;
  peak: number;
  requests: { url: string; outcome: "failed" | "finished" | "pending" }[];
}

const watchChromium = (): Probe => {
  const probe: Probe = { launches: 0, browsers: [], contexts: [], open: 0, peak: 0, requests: [] };
  const launch = chromium.launch.bind(chromium);

  vi.spyOn(chromium, "launch").mockImplementation(async (options) => {
    probe.launches++;
    const browser = await launch(options);
    probe.browsers.push(browser);
    const newContext = browser.newContext.bind(browser);
    vi.spyOn(browser, "newContext").mockImplementation(async (contextOptions) => {
      const context = await newContext(contextOptions);
      probe.contexts.push(context);
      probe.open++;
      probe.peak = Math.max(probe.peak, probe.open);
      context.on("close", () => probe.open--);
      const route = context.route.bind(context);
      vi.spyOn(context, "route").mockImplementation((url, handler) =>
        route(url, (intercepted, request) =>
          request.url().startsWith(STALL_URL) ? undefined : handler(intercepted, request),
        ),
      );
      const entries = new Map<Request, Probe["requests"][number]>();
      context.on("request", (request) => {
        const entry = { url: request.url(), outcome: "pending" as const };
        entries.set(request, entry);
        probe.requests.push(entry);
      });
      context.on("requestfailed", (request) => {
        const entry = entries.get(request);
        if (entry) entry.outcome = "failed";
      });
      context.on("requestfinished", (request) => {
        const entry = entries.get(request);
        if (entry) entry.outcome = "finished";
      });
      return context;
    });
    return browser;
  });

  return probe;
};

describe("PdfRenderer (real Chromium)", { timeout: 30_000 }, () => {
  let renderer: PdfRenderer;
  let probe: Probe;

  const start = (overrides: Partial<PdfConfig> = {}) => {
    renderer = new PdfRenderer(configWith(overrides));
    return renderer;
  };

  beforeAll(() => {
    if (!existsSync(CHROMIUM_PATH)) {
      throw new Error(
        `No Chromium at "${CHROMIUM_PATH}". Set PDF_CHROMIUM_PATH to a local Chrome or Chromium, e.g. ` +
          `PDF_CHROMIUM_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome".`,
      );
    }
  });

  beforeEach(() => {
    probe = watchChromium();
  });

  afterEach(async () => {
    await renderer.onApplicationShutdown();
    vi.restoreAllMocks();
  });

  it("renders HTML to a PDF buffer", async () => {
    const pdf = await start().render("<h1>Hi</h1>");

    expect(Buffer.isBuffer(pdf)).toBe(true);
    expect(isPdf(pdf)).toBe(true);
  });

  it("renders SafeHtml and Letter format", async () => {
    const name = "<b>Ada</b>";
    const pdf = await start().render(html`<h1>Hello ${name}</h1>`, { format: "Letter" });

    expect(isPdf(pdf)).toBe(true);
  });

  it("aborts every remote request, allows data: URIs and still renders", async () => {
    const pixel =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const pdf = await start().render(
      `<link rel="stylesheet" href="https://example.com/style.css">` +
        `<img src="https://example.com/x.png"><img src="${pixel}"><p>Body</p>`,
    );

    expect(isPdf(pdf)).toBe(true);
    const remote = probe.requests.filter((request) => request.url.startsWith("https://"));
    expect(remote.map((request) => request.url).sort()).toEqual([
      "https://example.com/style.css",
      "https://example.com/x.png",
    ]);
    expect(remote.every((request) => request.outcome === "failed")).toBe(true);
  });

  it("doesn't run scripts", async () => {
    const pdf = await start().render(
      `<p>Static</p><script>fetch("https://script.example/ran"); new Image().src = "https://script.example/img";</script>`,
    );

    expect(isPdf(pdf)).toBe(true);
    expect(probe.requests.some((request) => request.url.includes("script.example"))).toBe(false);
  });

  it("shares one launch between concurrent first renders", async () => {
    await Promise.all([start().render("<p>1</p>"), renderer.render("<p>2</p>")]);

    expect(probe.browsers).toHaveLength(1);
  });

  it("relaunches after browserMaxRenders renders and closes the old browser", async () => {
    start({ browserMaxRenders: 2 });

    await renderer.render("<p>1</p>");
    await renderer.render("<p>2</p>");
    expect(probe.browsers).toHaveLength(1);

    await renderer.render("<p>3</p>");
    expect(probe.browsers).toHaveLength(2);
    await vi.waitFor(() => expect(probe.browsers[0]!.isConnected()).toBe(false));
    expect(probe.browsers[1]!.isConnected()).toBe(true);
  });

  it("relaunches after the browser is killed", async () => {
    start();
    await renderer.render("<p>1</p>");
    await probe.browsers[0]!.close();

    const pdf = await renderer.render("<p>2</p>");

    expect(isPdf(pdf)).toBe(true);
    expect(probe.browsers).toHaveLength(2);
  });

  it("rejects a render over the timeout with PdfRenderTimeoutError and closes the page", async () => {
    start({ renderTimeoutMs: 1_000 });
    await renderer.render("<p>warm</p>");

    await expect(renderer.render(STALLED_HTML)).rejects.toBeInstanceOf(PdfRenderTimeoutError);
    expect(probe.contexts).toHaveLength(2);
    await vi.waitFor(() => expect(probe.open).toBe(0));
  });

  it("counts the wait for a render slot against the timeout", async () => {
    start({ maxConcurrentRenders: 1, renderTimeoutMs: 1_000 });
    await renderer.render("<p>warm</p>");

    const results = await Promise.allSettled([
      renderer.render(STALLED_HTML),
      renderer.render("<p>queued</p>"),
    ]);

    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    for (const result of results) {
      expect((result as PromiseRejectedResult).reason).toBeInstanceOf(PdfRenderTimeoutError);
    }
    expect(probe.contexts).toHaveLength(2);
  });

  it("rethrows the caller's abort reason", async () => {
    const controller = new AbortController();
    start();
    await renderer.render("<p>warm</p>");
    const rendering = renderer.render(STALLED_HTML, { signal: controller.signal });
    await vi.waitFor(() => expect(probe.contexts).toHaveLength(2));
    controller.abort(new Error("job cancelled"));

    await expect(rendering).rejects.toThrow("job cancelled");
  });

  it("keeps at most maxConcurrentRenders pages open", async () => {
    start({ maxConcurrentRenders: 2 });

    const pdfs = await Promise.all(
      Array.from({ length: 6 }, () => renderer.render(largeHtml(500))),
    );

    expect(pdfs.every(isPdf)).toBe(true);
    expect(probe.contexts).toHaveLength(6);
    expect(probe.peak).toBe(2);
  });

  it("closes the browser on shutdown", async () => {
    await start().render("<p>1</p>");

    await renderer.onApplicationShutdown();

    expect(probe.browsers[0]!.isConnected()).toBe(false);
  });

  it("fails with PdfRendererUnavailableError naming the path, and retries the launch", async () => {
    start({ chromiumPath: "/nowhere/chromium" });

    const first = renderer.render("<p>1</p>");
    await expect(first).rejects.toBeInstanceOf(PdfRendererUnavailableError);
    await expect(first).rejects.toThrow('"/nowhere/chromium"');
    await expect(renderer.render("<p>2</p>")).rejects.toBeInstanceOf(PdfRendererUnavailableError);
    expect(probe.launches).toBe(2);
  });

  it("keeps playwright-core out of the api process", () => {
    expect(readFileSync(join(SRC, "app.module.ts"), "utf8")).not.toContain("core/pdf");

    const importers = sourceFiles(SRC)
      .filter((file) =>
        /from "playwright-core"|import\("playwright-core"\)/.test(readFileSync(file, "utf8")),
      )
      .map((file) => file.slice(SRC.length + 1));
    expect(importers).toEqual(["core/pdf/pdf-renderer.ts"]);
  });
});
