import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("apps/customer-app/src/booking/booking.css", "utf8");
const rule = (selector: string) => {
  const match = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.#]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
};

describe("booking page tap targets", () => {
  it("keeps the stepper, presets, language switch and calendar days at 44px or more", () => {
    expect(rule(".bk-party-btn")).toMatch(/height:\s*44px/);
    expect(rule(".bk-party-presets button")).toMatch(/height:\s*44px/);
    expect(rule(".bk-cal-day")).toMatch(/min-height:\s*44px/);
    expect(css).toMatch(/\.bk-languages button \{[^}]*min-height:\s*44px/);
  });
});
