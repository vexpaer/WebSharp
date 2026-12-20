import { chromium } from "playwright";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import sharp from "sharp";
import { mkdirSync } from "node:fs";
const browser = await chromium.launch({ channel: "chromium" });
const panels = [];
mkdirSync("dist/qa", { recursive: true });
try {
  for (const [i, name] of ["agent", "word", "ppt", "video"].entries()) {
    const p = await browser.newPage();
    p.on("pageerror", (e) => console.error(name, e.message));
    p.on("console", (m) => {
      if (m.type() === "error") console.log(name, m.text().slice(0, 200));
    });
    for (const mobile of [false, true]) {
      await p.setViewportSize(
        mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      );
      await p.goto(
        pathToFileURL(resolve("dist/examples/" + name + ".html")).href,
      );
      await p.waitForTimeout(760);
      console.log(
        name,
        mobile,
        await p
          .locator("body")
          .innerText()
          .then((t) => t.slice(0, 65)),
        await p.evaluate(() => [
          document.body.scrollWidth,
          document.body.scrollHeight,
        ]),
      );
      const img = await p.screenshot({
        path: "dist/qa/" + name + (mobile ? "-mobile" : "") + ".png",
      });
      panels.push({
        input: await sharp(img)
          .resize(mobile ? 195 : 720)
          .png()
          .toBuffer(),
        top: Math.floor(i / 2) * 455,
        left: (i % 2) * 925 + (mobile ? 725 : 0),
      });
    }
    await p.close();
  }
  await sharp({
    create: { width: 1850, height: 910, channels: 3, background: "#bbb" },
  })
    .composite(panels)
    .png()
    .toFile("dist/qa/overview.png");
} finally {
  await browser.close();
}
