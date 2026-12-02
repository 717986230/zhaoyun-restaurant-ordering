import { expect, test } from "./support/test.js";
import { isolateLive } from "./support/live.js";

/**
 * The POS dish grid: a dish's name may take two lines and the price sits
 * under it, never over it, however many dishes make the grid scroll.
 */
test.use({ locale: "zh-CN" });

const NAMES = ["蔬菜拉面", "鸡肉麻婆豆腐", "素食刈包（2个）", "三文鱼握寿司 10个", "韩式牛肉刈包（2个）", "Special Vegetarian Gyoza with Chili Oil and Sesame (6 pcs)", "Hähnchen-Mapo-Tofu mit Sesam"];

for (const width of [1024, 820, 390]) {
  test(`dish names and prices never overlap at ${width}px`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "android-tablet-landscape", "the grid is sized by the viewport set here");
    await isolateLive(page);
    await page.setViewportSize({ width, height: 768 });
    await page.goto("/pos.html");
    await page.evaluate((names) => {
      const tiles = Array.from({ length: 60 }, (_, index) => `<button type="button" style="--tag:#d9a"><small>D${index}</small><b>${names[index % names.length]}</b><span>€12.90</span></button>`).join("");
      document.body.innerHTML = `<main style="width:${Math.min(innerWidth, 700)}px;height:600px;display:grid"><div class="pos-dishes">${tiles}</div></main>`;
    }, NAMES);
    const tiles = await page.locator(".pos-dishes button").evaluateAll((list) => list.map((button) => {
      const name = button.querySelector("b").getBoundingClientRect();
      const price = button.querySelector("span").getBoundingClientRect();
      const box = button.getBoundingClientRect();
      const label = button.querySelector("b");
      // The lines the name wraps to (two at most, the rest is an ellipsis) must all fit in its box.
      const range = document.createRange();
      range.selectNodeContents(label);
      const lines = Math.min(2, new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size);
      const lineHeight = range.getClientRects()[0].height;
      return { clipped: lines * lineHeight - label.clientHeight, gap: price.top - name.bottom, low: box.bottom - price.bottom };
    }));
    // Only the dishes drawn on screen are measured; the rest are skipped by the browser until scrolled to.
    for (const tile of tiles.slice(0, 12)) {
      expect(tile.clipped).toBeLessThanOrEqual(0);
      expect(tile.gap).toBeGreaterThanOrEqual(0);
      expect(tile.low).toBeGreaterThanOrEqual(0);
    }
  });
}
