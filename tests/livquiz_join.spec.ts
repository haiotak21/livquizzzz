import { test, expect } from '@playwright/test';
import { chromium, type Page, type Browser } from 'playwright';

// ─── Configuration ────────────────────────────────────────────────────────────
const QUIZ_URL = process.env.QUIZ_URL ?? "https://livquiz.com/join/454802";
const NUM_PLAYERS = 3; // Hardcoded to always run 3 bots
const NICKNAME_PREFIX = process.env.NICKNAME_PREFIX ?? "Bot";
const LOBBY_WAIT_TIMEOUT = Number(process.env.LOBBY_WAIT_MIN ?? 15) * 60 * 1_000;
const QUESTION_TIMEOUT = Number(process.env.QUESTION_WAIT_MIN ?? 10) * 60 * 1_000;
const LOBBY_HEARTBEAT_MS = 5_000;
const TARGET_ATTEMPTED = 21;
const TARGET_SCORE = 210;
const TARGET_ACCURACY = 100;

const ANSWERS: Record<number, string[]> = {
  1: ["Melong", "Bafang"],
  2: ["Mathematics"],
  3: ["Block-Mort"],
  4: ["Soccer"],
  5: ["Teacher"],
  6: ["Poisson braisé"],
  7: ["Night Owl"],
  8: ["French classical music"],
  9: ["1963"],
  10: ["All above"],
  11: ["Elsa"],
  12: ["La répétition est la mère de la science"],
  13: ["University of Waterloo"],
  14: ["Postnationalist African Cinema"],
  15: ["Alain"],
  16: ["Red wine"],
  17: ["India"],
  18: ["École normale supérieure de Yaoundé"],
  19: ["Canada"],
  20: ["Queens University"],
  21: ["Karolina - Awilo Longomba"],
};

async function joinGame(page: Page, nickname: string, avatarIdx: number) {
  await page.goto(QUIZ_URL, { waitUntil: "networkidle" });
  const avatars = page.locator('[class*="avatar"], img[alt*="avatar"], .avatar-option, [data-testid*="avatar"]');
  const count = await avatars.count();
  if (count > 0) {
    await avatars.nth(Math.min(avatarIdx, count - 1)).click();
  } else {
    const img = page.locator("img").filter({ hasNot: page.locator("header img") }).first();
    if (await img.count()) await img.click();
  }
  const input = page.getByPlaceholder("Enter your nickname");
  await input.waitFor({ state: "visible", timeout: 15_000 });
  await input.fill(nickname);
  await page.waitForFunction(() => {
    const join = Array.from(document.querySelectorAll("button")).find(b => /join game/i.test(b.textContent ?? ""));
    return join && !(join as HTMLButtonElement).disabled;
  }, { timeout: 10_000 });
  await page.getByRole("button", { name: /join game/i }).click();
  await page.waitForFunction(() => {
    const t = document.body.innerText;
    return (
      t.includes("Waiting for instructor") ||
      t.includes("LOBBY OPEN") ||
      t.includes("player has joined") ||
      t.includes("players has joined")
    );
  }, { timeout: 30_000 });
}

async function waitForGameStart(page: Page) {
  const deadline = Date.now() + LOBBY_WAIT_TIMEOUT;
  let tick = 0;
  while (Date.now() < deadline) {
    const started = await page.evaluate(() => {
      const t = document.body.innerText;
      const waiting = t.includes("Waiting for instructor") || t.includes("LOBBY OPEN");
      const live = t.includes("Submit Answer") || t.includes("CHECKBOX") || t.includes("MULTIPLE CHOICE") || t.includes("Get Ready") || /\b\d+\s*\/\s*21\b/.test(t);
      return !waiting || live;
    });
    if (started) return;
    tick++;
    await page.waitForTimeout(LOBBY_HEARTBEAT_MS);
  }
  throw new Error(`Lobby timeout after ${LOBBY_WAIT_TIMEOUT / 60_000} min`);
}

async function playAllQuestions(page: Page, nickname: string) {
  let prevQ = 0;
  while (true) {
    const alive = await waitForQuestion(page, prevQ);
    if (!alive) break;
    const qNum = await page.evaluate(() => {
      const el = document.querySelector('[class*="counter"], [class*="question-number"], [class*="progress-label"]');
      if (el) {
        const m = el.textContent?.match(/(\d+)\s*\/\s*\d+/);
        if (m) return parseInt(m[1], 10);
      }
      const m = document.body.innerText.match(/\b(\d+)\s*\/\s*21\b/);
      return m ? parseInt(m[1], 10) : 0;
    });
    if (qNum === 0 || qNum === prevQ) { await page.waitForTimeout(500); continue; }
    prevQ = qNum;
    await selectAnswers(page, qNum, nickname);
    const submitBtn = page.getByRole("button", { name: /submit answer/i });
    await submitBtn.waitFor({ state: "visible", timeout: 10_000 });
    await submitBtn.click();
    if (qNum >= 21) break;
  }
}

async function selectAnswers(page: Page, qNum: number, nickname: string) {
  const labels = ANSWERS[qNum];
  if (!labels || labels.every(l => !l.trim())) {
    const first = page.locator("button, [role='checkbox'], [role='radio']").filter({ hasNotText: /submit|join|next|skip/i }).first();
    if (await first.count()) await first.click();
    return;
  }
  for (const label of labels) {
    if (!label.trim()) continue;
    const btn = page.getByRole("button").filter({ hasText: new RegExp(label.trim(), "i") });
    if (await btn.count() > 0) {
      await btn.first().click();
    } else {
      const any = page.locator("*").filter({ hasText: new RegExp(`^\\s*${label.trim()}\\s*$`, "i") }).first();
      if (await any.count() > 0) {
        await any.click();
      }
    }
    if (labels.length > 1) await page.waitForTimeout(350);
  }
}

async function waitForQuestion(page: Page, prevQNum: number): Promise<boolean> {
  const isOver = (t: string) =>
    t.includes("Final Leaderboard") || t.includes("Quiz ended") ||
    t.includes("Game over") || t.includes("Session complete");
  await page.waitForFunction(
    ({ prev }: { prev: number }) => {
      const t = document.body.innerText;
      if (t.includes("Final Leaderboard") || t.includes("Quiz ended") ||
          t.includes("Game over") || t.includes("Session complete")) return true;
      if (t.includes("Waiting for next question") || t.includes("Next question coming up") ||
          t.includes("Get Ready")) return true;
      if (t.includes("Submit Answer") || t.includes("CHECKBOX") ||
          t.includes("MULTIPLE CHOICE")) return true;
      const m = t.match(/\b(\d+)\s*\/\s*21\b/);
      return !!(m && parseInt(m[1], 10) > prev);
    },
    { prev: prevQNum },
    { timeout: QUESTION_TIMEOUT }
  );
  if (isOver(await page.evaluate(() => document.body.innerText))) return false;
  await page.waitForFunction(
    ({ prev }: { prev: number }) => {
      const t = document.body.innerText;
      if (t.includes("Waiting for next question") || t.includes("Next question coming up")) return false;
      if (t.includes("Final Leaderboard") || t.includes("Quiz ended") ||
          t.includes("Game over") || t.includes("Session complete")) return true;
      if (t.includes("Submit Answer") || t.includes("CHECKBOX") ||
          t.includes("MULTIPLE CHOICE")) return true;
      const m = t.match(/\b(\d+)\s*\/\s*21\b/);
      return !!(m && parseInt(m[1], 10) > prev);
    },
    { prev: prevQNum },
    { timeout: QUESTION_TIMEOUT }
  );
  return !isOver(await page.evaluate(() => document.body.innerText));
}

test.describe('LivQuiz Cloud Bots', () => {
  for (let i = 0; i < NUM_PLAYERS; i++) {
    test(`Bot ${i + 1} joins and plays`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await context.newPage();
      const nickname = `${NICKNAME_PREFIX}${i + 1}`.slice(0, 20);
      const avatarIdx = i % 12;
      await joinGame(page, nickname, avatarIdx);
      await waitForGameStart(page);
      await playAllQuestions(page, nickname);
      await context.close();
    });
  }
});
