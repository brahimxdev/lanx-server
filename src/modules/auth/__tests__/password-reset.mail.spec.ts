import type { SafeHtml } from "@nestjs/mail";
import { describe, expect, it } from "vitest";
import { PasswordResetMail } from "../templates/password-reset.mail.js";

const URL_WITH_TOKEN = "https://lanx.example/reset-password?token=abc123";

const render = (url: string) => {
  const content = new PasswordResetMail().render({ url });
  return { subject: content.subject, html: String(content.html as string | SafeHtml) };
};

describe("PasswordResetMail", () => {
  it("links to the reset page, with the expiry and the password-unchanged reassurance", () => {
    const { subject, html } = render(URL_WITH_TOKEN);

    expect(subject).toBe("Reset your Lanx password");
    expect(html).toContain(`href="${URL_WITH_TOKEN}"`);
    expect(html).toContain("expires in 30 minutes");
    expect(html).toContain("your password hasn't changed");
  });

  it("escapes the URL", () => {
    const { html } = render('https://lanx.example/reset-password?token=a&b="><script>');

    expect(html).not.toContain("<script>");
    expect(html).toContain("&amp;b=");
  });
});
