import { createHash, generateKeyPairSync, type KeyObject, randomUUID, sign } from "node:crypto";

export const FAKE_GOOGLE_ISSUER = "https://accounts.google.com";
const GOOGLE_BASE = "https://google.fake.test";
const GITHUB_TOKEN = "https://github.com/login/oauth/access_token";
const GITHUB_USER = "https://api.github.com/user";
const KID = "fake-google-key";

export interface FakeGoogleIdentity {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
}

export interface FakeGithubAccount {
  id: number;
  login: string;
  name?: string;
  emails: { email: string; primary: boolean; verified: boolean }[];
}

interface Authorization {
  provider: "google" | "github";
  clientId: string;
  challenge: string;
  nonce: string | undefined;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const base64url = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * Google (OIDC: discovery, JWKS, RS256 ID tokens) and GitHub (OAuth 2.0: token, `/user`,
 * `/user/emails`) behind `fetch`, for `vi.stubGlobal("fetch", providers.fetch)`. The package reads
 * the global `fetch` on each call. Other URLs go to the real `fetch`.
 *
 * A test signs in by calling `login`, handing its `Location` to `approve()` (the user consenting
 * at the provider), then calling the callback with the code and state it returns. The token
 * endpoint checks the PKCE verifier against the challenge, and the ID token carries the nonce of
 * the authorization request.
 */
export class FakeOidcProviders {
  googleIdentity: FakeGoogleIdentity | undefined;
  githubAccount: FakeGithubAccount | undefined;
  /** Every endpoint of the provider answers 503. */
  down = false;
  /** Token requests seen, for assertions on PKCE. */
  readonly tokenRequests: URLSearchParams[] = [];

  private readonly authorizations = new Map<string, Authorization>();
  private readonly accessTokens = new Map<string, "github">();
  private readonly privateKey: KeyObject;
  private readonly jwk: Record<string, unknown>;
  private readonly realFetch = globalThis.fetch;

  constructor(private readonly now: () => Date) {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    this.privateKey = privateKey;
    this.jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" };
  }

  reset(): void {
    this.googleIdentity = undefined;
    this.githubAccount = undefined;
    this.down = false;
    this.tokenRequests.length = 0;
    this.authorizations.clear();
    this.accessTokens.clear();
  }

  /** The user approves at the provider: returns what the provider sends back to the callback. */
  approve(authorizationUrl: string): { code: string; state: string } {
    const url = new URL(authorizationUrl);
    const provider = url.hostname === "github.com" ? "github" : "google";
    const state = url.searchParams.get("state");
    const challenge = url.searchParams.get("code_challenge");
    const clientId = url.searchParams.get("client_id");
    if (!state || !challenge || !clientId) throw new Error("Incomplete authorization request");
    const code = `code-${randomUUID()}`;
    this.authorizations.set(code, {
      provider,
      clientId,
      challenge,
      nonce: url.searchParams.get("nonce") ?? undefined,
    });
    return { code, state };
  }

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const href = `${url.origin}${url.pathname}`;
    const known =
      href.startsWith(FAKE_GOOGLE_ISSUER) ||
      href.startsWith(GOOGLE_BASE) ||
      href === GITHUB_TOKEN ||
      href.startsWith(GITHUB_USER);
    if (!known) return this.realFetch(input, init);
    if (this.down) return json({}, 503);

    switch (href) {
      case `${FAKE_GOOGLE_ISSUER}/.well-known/openid-configuration`:
        return json({
          issuer: FAKE_GOOGLE_ISSUER,
          authorization_endpoint: `${GOOGLE_BASE}/authorize`,
          token_endpoint: `${GOOGLE_BASE}/token`,
          jwks_uri: `${GOOGLE_BASE}/jwks`,
        });
      case `${GOOGLE_BASE}/jwks`:
        return json({ keys: [this.jwk] });
      case `${GOOGLE_BASE}/token`:
        return this.token("google", init);
      case GITHUB_TOKEN:
        return this.token("github", init);
      case GITHUB_USER:
        return this.githubApi(init, (account) => ({
          id: account.id,
          login: account.login,
          name: account.name ?? null,
        }));
      case `${GITHUB_USER}/emails`:
        return this.githubApi(init, (account) => account.emails);
      default:
        return json({ error: "not_found" }, 404);
    }
  };

  private token(provider: "google" | "github", init?: RequestInit): Response {
    const body = new URLSearchParams(init?.body as URLSearchParams | string | undefined);
    this.tokenRequests.push(body);
    const code = body.get("code") ?? "";
    const authorization = this.authorizations.get(code);
    this.authorizations.delete(code);
    const verifier = body.get("code_verifier") ?? "";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    if (
      !authorization ||
      authorization.provider !== provider ||
      challenge !== authorization.challenge
    ) {
      return json({ error: "invalid_grant" }, 400);
    }

    const accessToken = `at-${randomUUID()}`;
    if (provider === "github") {
      this.accessTokens.set(accessToken, "github");
      return json({
        access_token: accessToken,
        token_type: "bearer",
        scope: "read:user,user:email",
      });
    }
    if (!this.googleIdentity) return json({ error: "access_denied" }, 400);
    return json({
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 3599,
      id_token: this.idToken(authorization),
    });
  }

  private idToken({ clientId, nonce }: Authorization): string {
    const iat = Math.floor(this.now().getTime() / 1000);
    const header = base64url({ alg: "RS256", kid: KID, typ: "JWT" });
    const payload = base64url({
      iss: FAKE_GOOGLE_ISSUER,
      aud: clientId,
      iat,
      exp: iat + 3600,
      nonce,
      ...this.googleIdentity,
    });
    const signature = sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), this.privateKey);
    return `${header}.${payload}.${signature.toString("base64url")}`;
  }

  private githubApi(
    init: RequestInit | undefined,
    answer: (account: FakeGithubAccount) => unknown,
  ): Response {
    const authorization = new Headers(init?.headers).get("authorization") ?? "";
    const token = authorization.replace(/^Bearer /, "");
    if (!this.accessTokens.has(token) || !this.githubAccount) return json({}, 401);
    return json(answer(this.githubAccount));
  }
}
