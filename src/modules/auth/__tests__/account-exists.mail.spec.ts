import type { SafeHtml } from "@nestjs/mail";
import { describe, expect, it } from "vitest";
import type { AuthConfig } from "@/config/index.js";
import { AccountExistsMail } from "../templates/account-exists.mail.js";

const render = (signIn: string, forgotPassword: string) => {
  const config = { frontEndUrls: { signIn, forgotPassword } } as unknown as AuthConfig;
  const content = new AccountExistsMail(config).render();
  return { subject: content.subject, html: String(content.html as string | SafeHtml) };
};

describe("AccountExistsMail", () => {
  it("links to sign-in and password reset, and carries no token", () => {
    const { subject, html } = render(
      "https://lanx.example/sign-in",
      "https://lanx.example/forgot-password",
    );

    expect(subject).toBe("Someone tried to sign up with your email");
    expect(html).toContain('href="https://lanx.example/sign-in"');
    expect(html).toContain('href="https://lanx.example/forgot-password"');
    expect(html).not.toMatch(/token=/);
  });

  it("escapes the interpolated URLs", () => {
    const { html } = render(
      'https://lanx.example/sign-in?a=1&b="><script>alert(1)</script>',
      "https://lanx.example/forgot-password",
    );

    expect(html).not.toContain("<script>");
    expect(html).toContain("&amp;b=");
    expect(html).toContain("&quot;&gt;&lt;script&gt;");
  });
});
