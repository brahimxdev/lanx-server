import { pdfConfig } from "./pdf.config.js";

const VARS = [
  "PDF_CHROMIUM_PATH",
  "PDF_MAX_CONCURRENT_RENDERS",
  "PDF_BROWSER_MAX_RENDERS",
  "PDF_RENDER_TIMEOUT",
] as const;

const stubEnv = (env: Partial<Record<(typeof VARS)[number], string>>) => {
  for (const key of VARS) vi.stubEnv(key, env[key]);
};

class ExitCalled extends Error {}

describe("pdfConfig", () => {
  const spies = () => ({
    exit: vi.spyOn(process, "exit").mockImplementation(() => {
      throw new ExitCalled();
    }),
    error: vi.spyOn(console, "error").mockImplementation(() => undefined),
  });
  let spy: ReturnType<typeof spies>;

  beforeEach(() => {
    spy = spies();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const expectExitNaming = (name: string) => {
    expect(() => pdfConfig()).toThrow(ExitCalled);
    expect(spy.exit).toHaveBeenCalledWith(1);
    expect(spy.error.mock.calls.flat().join("\n")).toContain(name);
  };

  it("uses the defaults", () => {
    stubEnv({});
    expect(pdfConfig()).toEqual({
      chromiumPath: "/usr/bin/chromium",
      maxConcurrentRenders: 2,
      browserMaxRenders: 200,
      renderTimeoutMs: 30_000,
    });
  });

  it("reads the variables", () => {
    stubEnv({
      PDF_CHROMIUM_PATH: "/opt/chrome/chrome",
      PDF_MAX_CONCURRENT_RENDERS: "8",
      PDF_BROWSER_MAX_RENDERS: "1",
      PDF_RENDER_TIMEOUT: "2m",
    });
    expect(pdfConfig()).toEqual({
      chromiumPath: "/opt/chrome/chrome",
      maxConcurrentRenders: 8,
      browserMaxRenders: 1,
      renderTimeoutMs: 120_000,
    });
  });

  it.each(["0", "9", "1.5", "two"])("exits when PDF_MAX_CONCURRENT_RENDERS is %s", (value) => {
    stubEnv({ PDF_MAX_CONCURRENT_RENDERS: value });
    expectExitNaming("PDF_MAX_CONCURRENT_RENDERS");
  });

  it.each(["0", "-1", "2.5"])("exits when PDF_BROWSER_MAX_RENDERS is %s", (value) => {
    stubEnv({ PDF_BROWSER_MAX_RENDERS: value });
    expectExitNaming("PDF_BROWSER_MAX_RENDERS");
  });

  it("exits when PDF_RENDER_TIMEOUT isn't a duration", () => {
    stubEnv({ PDF_RENDER_TIMEOUT: "banana" });
    expectExitNaming("PDF_RENDER_TIMEOUT");
  });

  it("exits when PDF_CHROMIUM_PATH is blank", () => {
    stubEnv({ PDF_CHROMIUM_PATH: " " });
    expectExitNaming("PDF_CHROMIUM_PATH");
  });
});
