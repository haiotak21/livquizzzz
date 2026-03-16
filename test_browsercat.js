// save as test_browsercat.js
const { chromium } = require("playwright");

(async () => {
  try {
    const browser = await chromium.connect("wss://api.browsercat.com/connect", {
      headers: { "Api-Key": process.env.BROWSERCAT_API_KEY },
    });
    console.log("Connected!");
    await browser.close();
  } catch (e) {
    console.error("Connection failed:", e.message);
  }
})();
