
/**
 * LivQuiz Automated Players — BrowserCat / Playwright
 * ─────────────────────────────────────────────────────────────────────────────
 * Runs 2–100 concurrent bot players, each in its own BrowserCat browser session.
 * Every bot joins the same quiz, waits for the instructor to start, answers all
 * 21 questions using the verified answer map, captures the "Session complete!"
 * modal, and reports pass/fail based on score and accuracy.
 *
 * Usage (environment variables):
 *   BROWSERCAT_API_KEY=xxx           Required — your BrowserCat API key
 *   QUIZ_URL=https://livquiz.com/join/849381   Optional — defaults to this URL
 *   NUM_PLAYERS=5                    Optional — number of bots (default 5, max 100)
 *   NICKNAME_PREFIX=Bot              Optional — bots named Bot1, Bot2 … (default "Bot")
 *   LOBBY_WAIT_MIN=15                Optional — lobby timeout in minutes (default 15)
 *   QUESTION_WAIT_MIN=10             Optional — per-question timeout in minutes (default 10)
 *
 * Run:
 *   npx ts-node livquiz_join.spec.ts
 *
 * Pass criteria per player:
 *   ✅ PASS  — Questions attempted = 21/21  AND  Score = 210  AND  Accuracy = 100%
 *   ❌ FAIL  — any metric is below target
 */

import { chromium, Page, Browser } from "playwright";

// ─── Configuration ────────────────────────────────────────────────────────────

const QUIZ_URL           = process.env.QUIZ_URL ?? "https://livquiz.com/join/430843";
const NUM_PLAYERS        = 5
const NICKNAME_PREFIX    = process.env.NICKNAME_PREFIX ?? "Bot";
const LOBBY_WAIT_TIMEOUT = Number(process.env.LOBBY_WAIT_MIN  ?? 15) * 60 * 1_000;
const QUESTION_TIMEOUT   = Number(process.env.QUESTION_WAIT_MIN ?? 10) * 60 * 1_000;
const LOBBY_HEARTBEAT_MS = 5_000;

// Pass thresholds
const TARGET_ATTEMPTED = 21;
const TARGET_SCORE     = 210; // 21 questions × 10 pts
const TARGET_ACCURACY  = 100; // percent

// ─── Answer Map ───────────────────────────────────────────────────────────────
// Keys   = question number (1-based, matching the "N/21" counter on screen).
// Values = answer label(s) to click — case-insensitive substring match.
//          MULTIPLE CHOICE → one entry  |  CHECKBOX → multiple entries

const ANSWERS: Record<number, string[]> = {
  1:  ["Melong", "Bafang"],                          // CHECKBOX
  2:  ["Mathematics"],
  3:  ["Block-Mort"],
  4:  ["Soccer"],
  5:  ["Teacher"],
  6:  ["Poisson braisé"],
  7:  ["Night Owl"],
  8:  ["French classical music"],
  9:  ["1963"],
  10: ["All above"],
  11: ["Elsa"],
  12: ["La répétition est la mère de la science"],
  13: ["University of Waterloo"],
  14: ["Postnationalist African Cinema"],
  15: ["Alain"],
  16: ["Karolina - Awilo Longomba"],
  17: ["Red wine"],
  18: ["India"],
  19: ["École normale supérieure de Yaoundé"],
  20: ["Canada"],
  21: ["Queens University"],
};

// ─── Result type ──────────────────────────────────────────────────────────────

interface PlayerResult {
  nickname:   string;
  attempted:  number | null;   // questions attempted (target: 21)
  score:      number | null;   // total score        (target: 210)
  accuracy:   number | null;   // accuracy %         (target: 100)
  pass:       boolean;
  error:      string | null;   // set if the bot crashed
  screenshotPath: string;
}

// ─── Entry point ──────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n🤖 Starting ${NUM_PLAYERS} player(s) against ${QUIZ_URL}`);
  console.log(`   Nickname prefix: "${NICKNAME_PREFIX}"  |  Pass target: 21/21 questions, 210 pts, 100% accuracy\n`);

  // Launch all players concurrently, staggered to avoid BrowserCat 503 rate limits
  const STAGGER_MS = 1_000;
  const tasks = Array.from({ length: NUM_PLAYERS }, (_, i) => {
    const nickname = `${NICKNAME_PREFIX}${i + 1}`.slice(0, 20);
    const avatarIdx = i % 12; // cycle through available avatars
    return new Promise<PlayerResult>(resolve =>
      setTimeout(() => runPlayer(nickname, avatarIdx, i).then(resolve), i * STAGGER_MS)
    );
  });

  const results: PlayerResult[] = await Promise.all(tasks);

  printSummary(results);
}

// ─── Single player runner ──────────────────────────────────────────────────────

async function runPlayer(
  nickname: string,
  avatarIdx: number,
  playerIndex: number
): Promise<PlayerResult> {
  const result: PlayerResult = {
    nickname,
    attempted:  null,
    score:      null,
    accuracy:   null,
    pass:       false,
    error:      null,
    screenshotPath: `results/${nickname}_session_complete.png`,
  };

  let browser: Browser | undefined;

  try {
    browser = await chromium.launch({ headless: false });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page    = await context.newPage();

    log(nickname, "🌐 Joining…");
    await joinGame(page, nickname, avatarIdx);

    log(nickname, "⏳ Waiting for game to start…");
    await waitForGameStart(page, nickname);

    log(nickname, "🎮 Playing…");
    await playAllQuestions(page, nickname);

    // ── Capture "Session complete!" modal ────────────────────────────────────
    log(nickname, "📸 Capturing results…");
    const scraped = await captureSessionComplete(page, nickname);
    result.attempted = scraped.attempted;
    result.score     = scraped.score;
    result.accuracy  = scraped.accuracy;

    result.pass =
      result.attempted === TARGET_ATTEMPTED &&
      result.score     === TARGET_SCORE     &&
      result.accuracy  === TARGET_ACCURACY;

    log(nickname, result.pass ? "✅ PASS" : "❌ FAIL");

    await context.close();
  } catch (err: unknown) {
    result.error = err instanceof Error ? err.message : String(err);
    log(nickname, `💥 ERROR: ${result.error}`);
  } finally {
    await browser?.close();
  }

  return result;
}

// ─── Join the game ────────────────────────────────────────────────────────────

async function joinGame(page: Page, nickname: string, avatarIdx: number): Promise<void> {
  await page.goto(QUIZ_URL, { waitUntil: "domcontentloaded", timeout: 60_000 });

  // Pick avatar
  const avatars = page.locator(
    '[class*="avatar"], img[alt*="avatar"], .avatar-option, [data-testid*="avatar"]'
  );
  const count = await avatars.count();
  if (count > 0) {
    await avatars.nth(Math.min(avatarIdx, count - 1)).click();
  } else {
    const img = page.locator("img").filter({ hasNot: page.locator("header img") }).first();
    if (await img.count()) await img.click();
  }

  // Enter nickname
  const input = page.getByPlaceholder("Enter your nickname");
  await input.waitFor({ state: "visible", timeout: 30_000 });
  await input.fill(nickname);

  // Wait for Join Game to be enabled
  await page.waitForFunction(() => {
    const join = Array.from(document.querySelectorAll("button"))
      .find(b => /join game/i.test(b.textContent ?? ""));
    return join && !(join as HTMLButtonElement).disabled;
  }, { timeout: 30_000 });

  await page.getByRole("button", { name: /join game/i }).click({ noWaitAfter: true, timeout: 60_000 });

  // Confirm lobby
  await page.waitForFunction(() => {
    const t = document.body.innerText;
    return (
      t.includes("Waiting for instructor") ||
      t.includes("LOBBY OPEN") ||
      t.includes("player has joined") ||
      t.includes("players has joined")
    );
  }, { timeout: 60_000 });

  log(nickname, "✅ In lobby");
}

// ─── Wait in lobby ────────────────────────────────────────────────────────────

async function waitForGameStart(page: Page, nickname: string): Promise<void> {
  const deadline = Date.now() + LOBBY_WAIT_TIMEOUT;
  let tick = 0;

  while (Date.now() < deadline) {
    const started = await page.evaluate(() => {
      const t = document.body.innerText;
      const waiting = t.includes("Waiting for instructor") || t.includes("LOBBY OPEN");
      const live    = t.includes("Submit Answer") ||
                      t.includes("CHECKBOX") ||
                      t.includes("MULTIPLE CHOICE") ||
                      t.includes("Get Ready") ||
                      /\b\d+\s*\/\s*21\b/.test(t);
      return !waiting || live;
    });

    if (started) { log(nickname, "🎉 Game started!"); return; }

    tick++;
    if (tick % 6 === 0) log(nickname, `⏳ Still waiting… (${Math.round(tick * LOBBY_HEARTBEAT_MS / 60_000)} min)`);
    await page.waitForTimeout(LOBBY_HEARTBEAT_MS);
  }

  throw new Error(`Lobby timeout after ${LOBBY_WAIT_TIMEOUT / 60_000} min`);
}

// ─── Play all questions ────────────────────────────────────────────────────────

async function playAllQuestions(page: Page, nickname: string): Promise<void> {
  let prevQ = 0;

  while (true) {
    const alive = await waitForQuestion(page, prevQ);
    if (!alive) { log(nickname, "🏁 Quiz ended"); break; }

    // Read question number
    const qNum = await page.evaluate(() => {
      const el = document.querySelector(
        '[class*="counter"], [class*="question-number"], [class*="progress-label"]'
      );
      if (el) {
        const m = el.textContent?.match(/(\d+)\s*\/\s*\d+/);
        if (m) return parseInt(m[1], 10);
      }
      const m = document.body.innerText.match(/\b(\d+)\s*\/\s*21\b/);
      return m ? parseInt(m[1], 10) : 0;
    });

    if (qNum === 0 || qNum === prevQ) { await page.waitForTimeout(500); continue; }

    prevQ = qNum;
    log(nickname, `📝 Q${qNum}/21`);

    await selectAnswers(page, qNum, nickname);

    const submitBtn = page.getByRole("button", { name: /submit answer/i });
    await submitBtn.waitFor({ state: "visible", timeout: 30_000 });
    await submitBtn.click();
    log(nickname, `  ✅ Q${qNum} submitted`);

    if (qNum >= 21) { log(nickname, "🏆 All 21 answered!"); break; }
  }
}

// ─── Select answers ────────────────────────────────────────────────────────────

async function selectAnswers(page: Page, qNum: number, nickname: string): Promise<void> {
  const labels = ANSWERS[qNum];

  if (!labels || labels.every(l => !l.trim())) {
    log(nickname, `  ⚠️  No answer for Q${qNum} — clicking first option`);
    const first = page
      .locator("button, [role='checkbox'], [role='radio']")
      .filter({ hasNotText: /submit|join|next|skip/i })
      .first();
    if (await first.count()) await first.click();
    return;
  }

  for (const label of labels) {
    if (!label.trim()) continue;
    const btn = page.getByRole("button").filter({ hasText: new RegExp(label.trim(), "i") });
    if (await btn.count() > 0) {
      await btn.first().click();
    } else {
      const any = page
        .locator("*")
        .filter({ hasText: new RegExp(`^\\s*${label.trim()}\\s*$`, "i") })
        .first();
      if (await any.count() > 0) {
        await any.click();
      } else {
        log(nickname, `  ⚠️  Option "${label}" not found on Q${qNum}`);
      }
    }
    if (labels.length > 1) await page.waitForTimeout(350);
  }
}

// ─── Two-phase event-driven question wait ────────────────────────────────────

async function waitForQuestion(page: Page, prevQNum: number): Promise<boolean> {
  const isOver = (t: string) =>
    t.includes("Final Leaderboard") || t.includes("Quiz ended") ||
    t.includes("Game over") || t.includes("Session complete");

  // Phase 1 — any post-submit signal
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

  // Phase 2 — wait for transition card to clear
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

// ─── Capture "Session complete!" modal ────────────────────────────────────────
// Waits for the modal, screenshots it, then scrapes the three key metrics:
//   • Questions attempted  (target: 21/21)
//   • Score                (target: 210)
//   • Accuracy             (target: 100%)

async function captureSessionComplete(
  page: Page,
  nickname: string
): Promise<{ attempted: number | null; score: number | null; accuracy: number | null }> {
  // Wait for the "Session complete!" modal to appear
  await page.waitForFunction(
    () => document.body.innerText.includes("Session complete"),
    { timeout: 60_000 }
  );

  // Allow the modal content to fully render
  await page.waitForTimeout(800);

  // Screenshot the full page (modal is overlaid on it)
  const path = `results/${nickname}_session_complete.png`;
  await page.screenshot({ path, fullPage: true });
  log(nickname, `📸 Screenshot saved → ${path}`);

  // Scrape numbers from the modal text
  const raw = await page.evaluate(() => document.body.innerText);

  const attemptedMatch = raw.match(/Questions attempted[\s\S]*?(\d+)\s*\/\s*21/i);
  const scoreMatch     = raw.match(/Score[\s\S]*?Final points achieved[\s\S]*?(\d+)/i);
  const accuracyMatch  = raw.match(/Accuracy[\s\S]*?(\d+)\s*%/i);

  const attempted = attemptedMatch ? parseInt(attemptedMatch[1], 10) : null;
  const score     = scoreMatch     ? parseInt(scoreMatch[1],     10) : null;
  const accuracy  = accuracyMatch  ? parseInt(accuracyMatch[1],  10) : null;

  log(nickname, `📊 Attempted: ${attempted ?? "?"}/21  |  Score: ${score ?? "?"}  |  Accuracy: ${accuracy ?? "?"}%`);

  return { attempted, score, accuracy };
}

// ─── Final summary report ─────────────────────────────────────────────────────

function printSummary(results: PlayerResult[]) {
  const passed  = results.filter(r => r.pass);
  const failed  = results.filter(r => !r.pass);
  const errored = results.filter(r => r.error !== null);

  const LINE  = "─".repeat(72);
  const DLINE = "═".repeat(72);

  console.log(`\n${DLINE}`);
  console.log(`  LIVQUIZ SESSION RESULTS  —  ${new Date().toLocaleString()}`);
  console.log(`  Quiz: ${QUIZ_URL}`);
  console.log(`  Players: ${results.length}  |  Pass target: ${TARGET_ATTEMPTED}/21 questions, ${TARGET_SCORE} pts, ${TARGET_ACCURACY}% accuracy`);
  console.log(DLINE);

  // Header row
  console.log(
    `  ${"Nickname".padEnd(22)} ${"Attempted".padStart(9)} ${"Score".padStart(7)} ${"Accuracy".padStart(9)}  ${"Result".padStart(6)}  Notes`
  );
  console.log(LINE);

  // Per-player rows
  for (const r of results) {
    const att = r.attempted !== null ? `${r.attempted}/21` : "—";
    const sc  = r.score     !== null ? String(r.score)     : "—";
    const ac  = r.accuracy  !== null ? `${r.accuracy}%`    : "—";

    const icon   = r.error ? "💥" : r.pass ? "✅" : "❌";
    const status = r.error ? "ERROR" : r.pass ? "PASS" : "FAIL";
    const note   = r.error
      ? r.error.slice(0, 35)
      : !r.pass
      ? [
          r.attempted !== TARGET_ATTEMPTED ? `only ${r.attempted ?? 0}/21 attempted` : "",
          r.score     !== TARGET_SCORE     ? `score ${r.score ?? 0}/${TARGET_SCORE}` : "",
          r.accuracy  !== TARGET_ACCURACY  ? `accuracy ${r.accuracy ?? 0}%` : "",
        ].filter(Boolean).join(", ")
      : "Perfect score!";

    console.log(
      `  ${icon} ${r.nickname.padEnd(20)} ${att.padStart(9)} ${sc.padStart(7)} ${ac.padStart(9)}  ${status.padStart(6)}  ${note}`
    );
  }

  console.log(LINE);
  console.log(`  ✅ PASSED: ${passed.length}  |  ❌ FAILED: ${failed.length - errored.length}  |  💥 ERRORS: ${errored.length}`);
  console.log(`  Screenshots saved in: ./results/`);
  console.log(DLINE + "\n");
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Timestamped, player-prefixed log line */
function log(nickname: string, msg: string) {
  const ts = new Date().toISOString().slice(11, 19); // HH:MM:SS
  console.log(`[${ts}] [${nickname.padEnd(8)}] ${msg}`);
}

// ─── Bootstrap ────────────────────────────────────────────────────────────────

// Ensure ./results directory exists before players start writing screenshots
import { mkdirSync } from "fs";
mkdirSync("results", { recursive: true });

main().catch(err => {
  console.error("Fatal:", err);
  process.exit(1);
});
