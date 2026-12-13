import type { SafeHtml } from "@nestjs/mail";
import { describe, expect, it } from "vitest";
import { VerifyEmailMail } from "../templates/verify-email.mail.js";

const URL_WITH_TOKEN = "https://lanx.example/verify-email?token=abc123";

const render = (name: string, url: string) => {
  const content = new VerifyEmailMail().render({ name, url });
  return { subject: content.subject, html: String(content.html as string | SafeHtml) };
};

describe("VerifyEmailMail", () => {
  it("greets by name and links to the verification page, with the expiry and an opt-out", () => {
    const { subject, html } = render("Ada", URL_WITH_TOKEN);

    expect(subject).toBe("Verify your email for Lanx");
    expect(html).toContain("Hi Ada,");
    expect(html).toContain(`href="${URL_WITH_TOKEN}"`);
    expect(html).toContain("expires in 24 hours");
    expect(html).toContain("If you didn't sign up");
  });

  it("escapes the name", () => {
    const { html } = render('<img src=x onerror="alert(1)">', URL_WITH_TOKEN);

    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("escapes the URL", () => {
    const { html } = render("Ada", 'https://lanx.example/verify-email?token=a&b="><script>');

    expect(html).not.toContain("<script>");
    expect(html).toContain("&amp;b=");
  });
});
