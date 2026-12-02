import { describe, expect, it } from "vitest";
import { serverErrorText } from "../src/server-errors";

describe("reservation refusals in the staff's language", () => {
  it("translates the table clash and the blocked status change", () => {
    expect(serverErrorText("That table is booked at that time", "zh")).toContain("已被别的预约占用");
    expect(serverErrorText("That table is booked at that time", "de")).toContain("vergeben");
    expect(serverErrorText("A completed booking cannot become confirmed", "zh")).toContain("已完成");
    expect(serverErrorText("A cancelled booking cannot become completed", "en")).toContain("not possible");
  });
});
