import { chromium } from "playwright";
import { getAuthenticatedContext } from "./src/auth.mjs";

async function takeFull() {
  const browser = await chromium.launch({ headless: true });
  try {
    const { page } = await getAuthenticatedContext(browser);
    await page.goto("https://app.magis5.com.br/v2/admin/product/variations/consult.php", { waitUntil: "networkidle" });
    await page.waitForTimeout(3000);
    await page.screenshot({ path: "screenshots/final_published_dashboard.png", fullPage: true });
    console.log("Screenshot fullPage salvo com sucesso!");
  } finally {
    await browser.close();
  }
}
takeFull();
