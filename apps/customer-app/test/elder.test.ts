import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const hiddenInElder = (css: string) => {
  const found: string[] = [];
  for (const block of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/display:\s*none/.test(block[2]!)) found.push(...block[1]!.split(",").map((selector) => selector.trim()).filter((selector) => selector.startsWith('html[data-elder="true"]')));
  }
  return found;
};

describe("large-text mode", () => {
  it("never hides what a guest needs: sold-out and few-left tags, the cart steppers' size, the forgotten-password line, the notes field", () => {
    const hidden = hiddenInElder(read("../../../src/styles.css") + read("../src/booking/booking.css")).join("\n");
    expect(hidden).not.toContain(".row-tags");
    expect(hidden).not.toContain(".photo-credit");
    expect(hidden).not.toContain(".bk-privacy");
    expect(hidden).not.toContain("bookingNotes");
  });
  it("makes the cart's plus and minus a full touch target", () => {
    const css = read("../../../src/styles.css");
    expect(css).toMatch(/html\[data-elder="true"\] \.qty button \{\s*width: 48px;\s*height: 48px;/);
  });
  it("leaves the top-bar capsule at its normal width, so the restaurant's name keeps its column at 375px (the capsule already has a 44px touch area)", () => {
    const css = read("../../../src/styles.css");
    expect(css).not.toMatch(/html\[data-elder="true"\] \.(flag|icon-btn)[^{]*\{[^}]*(width|height)/);
  });
});
