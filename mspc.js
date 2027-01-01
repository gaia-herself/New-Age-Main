require('dotenv').config();
const { chromium } = require('playwright');



// ⬇️ Import all sub-scripts (exported as functions).

const DIVIDER = '────────────────────────────────────────────────────────────────────────────────';

const runBurnEnergy = require('./burn-energy.js');
const runSlotsEvent = require('./slots-event.js');
const runPetTraining = require('./pet-train.js');
const runTeleportEvent = require('./teleport-event.js');   // one file for live + flashback
const runGifts = require('./gifts-activation.js');
const runBattlePassChests = require('./battlepass-chests.js');
const runAccountInfo = require('./account-info.js');
const runMemoryEvent = require('./memory-event.js');   // CHANGED: one file for live + flashback (replaces memory-live.js and memory-activation.js)
const runOutfitBuyer = require('./outfit-buyer.js');
const runMapsEvent = require('./maps-event.js');
const runBlocksEvent = require('./blocks-event.js');
const runPublisher = require('./publisher.js');
const runCalendarEvent = require('./calendar-event.js');
const runOutfitFollower = require('./outfit-follower.js'); //reverting back
const runSmallTasks = require('./small-tasks.js');
const runOneTask = require('./one-task.js'); // NEW
const runEventProgress = require('./event-progress.js');
const runLG = require('./LG.js');
const runSolitaire = require('./solitaire-activation.js');
const runFMagEvent = require('./fmag-event.js');   // NEW
const runDiceEvent = require('./dice-event.js');   // NEW



// ================================================================
// 🌐 SERVER SETTINGS
// ================================================================
//
// Each account in LP_ACCOUNTS may have a "site", e.g.
//   "site": "https://ladypopular.bg"
// Login opens that site. No site = https://ladypopular.com (as before).
// After login the game address is read from the page and stored in
// process.env.LP_BASE (e.g. https://v3.g.ladypopular.bg) for this account.
// Other scripts can use process.env.LP_BASE instead of the fixed .com address.
// Accepted game addresses (CHANGED):
//   https://v3.g.<site>   most servers
//   https://v3g.<site>    Russia (no dot after v3)
//   https://v4.g.<site>   Arabic (any version number is accepted)
//   https://g.<site>      Poland, Hebrew (no version at all)

const DEFAULT_SITE = 'https://ladypopular.com';
const DEFAULT_BASE = 'https://v3.g.ladypopular.com';

function gameBase() {
  return process.env.LP_BASE || DEFAULT_BASE;
}

// NEW (skip INT): true for the International account (no site, or ladypopular.com)
function isInternational(account) {
  return /^https?:\/\/(www\.)?ladypopular\.com\/?$/i.test(account.site || DEFAULT_SITE);
}



// ================================================================
// 🧩 PHASE SETTINGS
// ================================================================
//
// Phase 1 = the COMMON list below (runs on every run).
// Phase 2 = the EXTRA list in extra-tasks.js (runs only when the
//           workflow was started with run_extra = true).
//
// Ticket reserve:
//   Phase 1 uses whatever the workflow gives (95).
//   Phase 2 uses 0, so all tickets are spent.
//
// skipWhenExtra:
//   A common-list entry marked skipWhenExtra: true is SKIPPED when
//   Phase 2 is active (RUN_EXTRA = true), because the same script
//   runs in Phase 2 anyway. Burn Energy uses this so Phase 1 does
//   not use up the blue energy before Phase 2 can spend tickets.
//   When Phase 2 is not active, the entry runs normally.

const RUN_EXTRA =
  String(process.env.RUN_EXTRA || 'false').toLowerCase() === 'true';

// NEW: quick check mode. Only Outfit Buyer and Outfit Follower run,
// then the follower sends the live doll picture to the board (Check tab).
const QUICK_CHECK =
  String(process.env.QUICK_CHECK || 'false').toLowerCase() === 'true';

const COMMON_TICKET_RESERVE = process.env.TICKET_RESERVE;
const EXTRA_TICKET_RESERVE = '0';

function setTicketReserve(value) {

  if (value === undefined) {
    delete process.env.TICKET_RESERVE;
  } else {
    process.env.TICKET_RESERVE = String(value);
  }

}



// ================================================================
// 📋 COMMON SCRIPT LIST (Phase 1)
// ================================================================

const scripts = [

  { name: 'One Task', fn: runOneTask, alwaysRun: true }, // NEW
  { name: 'Publisher', fn: runPublisher, alwaysRun: true },
  { name: 'Outfit Buyer', fn: runOutfitBuyer, alwaysRun: true },
  { name: 'Outfit Follower', fn: runOutfitFollower, alwaysRun: true },
  { name: 'Calendar Event', fn: runCalendarEvent, alwaysRun: true },
  { name: 'Burn Energy', fn: runBurnEnergy, alwaysRun: true, skipWhenExtra: true },
  { name: 'Slots Event', fn: runSlotsEvent, alwaysRun: true },
  { name: 'Maps Event', fn: runMapsEvent, alwaysRun: true },
  { name: 'Teleport', fn: runTeleportEvent, alwaysRun: true },   // one entry for live + flashback
  { name: 'Memory', fn: runMemoryEvent, alwaysRun: true },   // CHANGED: one entry for live + flashback (replaces 'Memory Live' and 'Memory Flashback')
  { name: 'Blocks Event', fn: runBlocksEvent, alwaysRun: true },
  { name: 'Solitaire', fn: runSolitaire, alwaysRun: true },
  { name: 'FMag Event', fn: runFMagEvent, alwaysRun: true },   // NEW
  { name: 'Dice Event', fn: runDiceEvent, alwaysRun: true },   // NEW
  { name: 'Small Tasks', fn: runSmallTasks, alwaysRun: true },

  
  /*{ name: 'Pet Training', fn: runPetTraining, alwaysRun: false },
  { name: 'Gifts Flashback', fn: runGifts, alwaysRun: false },
  { name: 'Battle Pass Chests', fn: runBattlePassChests, alwaysRun: false }, //opens chests */
  { name: 'Event Progress', fn: runEventProgress, alwaysRun: true },
  { name: 'Account Info', fn: runAccountInfo, alwaysRun: true, skipWhenExtra: true },
  { name: 'Ladygram', fn: runLG, alwaysRun: true },

];

// NEW: the short list used in quick check mode
const quickScripts = [
  { name: 'Outfit Buyer', fn: runOutfitBuyer, alwaysRun: true },
  { name: 'Outfit Follower', fn: runOutfitFollower, alwaysRun: true }
];



// ================================================================
// 🔐 LOGIN FUNCTION
// ================================================================

async function login(page, account) {

  console.log(`🔐 Logging into ${account.name}...`);

  const site = account.site || DEFAULT_SITE;

  let loginSuccess = false;

  for (let attempt = 1; attempt <= 2; attempt++) {

    try {

      console.log(`🔐 [${account.name}] Attempt ${attempt}: Opening Lady Popular login page (${site})...`);

      await page.goto(site, {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
      });



      console.log("🔎 Waiting for Sign In button...");

      await page.waitForSelector('#login-btn', { timeout: 30000 });

      await page.waitForTimeout(5000);

      await page.click('#login-btn');



      console.log(`🔐 [${account.name}] Entering credentials...`);

      await page.waitForSelector('#login-username-field', { timeout: 10000 });

      await page.fill('#login-username-field', account.username);

      await page.fill(
        '#loginForm3 > div > label:nth-child(2) > input[type=password]',
        account.password
      );

      await page.waitForTimeout(5000);

      await page.click('#loginSubmit');



      await page.waitForSelector('#header', { timeout: 15000 });

      console.log(`🎉 [${account.name}] Login successful.`);

      loginSuccess = true;

      break;

    } catch (error) {

      console.log(
        `❌ [${account.name}] Login attempt ${attempt} failed: ${error.message}`
      );

      await page.screenshot({
        path: `${account.name.replace(/\s+/g, '_')}-login-error-${attempt}.png`,
        fullPage: true
      });



      if (attempt === 5) {

        console.log(
          `🚫 [${account.name}] Max login attempts reached. Aborting this account.`
        );

        throw error;

      }

    }

  }

  return loginSuccess;
}



// ================================================================
// 🎁 DAILY REWARD COLLECTION  (CHANGED: only today's reward)
// ================================================================
//
// Reads the Daily Rewards popup once. The day that can be collected is
// marked "today" by the game. Only that day is requested, once, with no
// retry. "collected" and "locked" days are never requested.
// This function never stops the account: problems are only logged.

async function collectDailyReward(page) {

  console.log(DIVIDER);
  console.log("🎁 Starting daily reward collection...");

  const url = gameBase() + '/ajax/daily_rewards.php';

  // one request from inside the page, with a 60 s limit
  async function send(body) {

    return await page.evaluate(async ({ body, url }) => {

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);

      try {

        const res = await fetch(
          url,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
              'X-Requested-With': 'XMLHttpRequest'
            },
            body: new URLSearchParams(body).toString(),
            credentials: 'same-origin',
            signal: ctrl.signal
          }
        );

        return await res.json();

      } finally {
        clearTimeout(timer);
      }

    }, { body, url });

  }

  try {

    // ---- 1) read the popup
    const popup = await send({ type: 'dailyRewards' });

    if (!popup || popup.status !== 1 || typeof popup.popup !== 'string') {

      console.log(`⚠️ Could not read the daily rewards popup (status ${popup && popup.status}). Nothing collected.`);

    } else {

      const days = await page.evaluate((html) => {

        const doc = new DOMParser().parseFromString(html, 'text/html');

        return [...doc.querySelectorAll('.seven-day-box[data-day]')].map(box => ({
          day: Number(box.getAttribute('data-day')),
          ready: box.classList.contains('today') &&
                 !box.classList.contains('collected') &&
                 !box.classList.contains('locked'),
          collected: box.classList.contains('collected')
        }));

      }, popup.popup);

      const today = days.find(d => d.ready && Number.isInteger(d.day));

      if (days.length === 0) {

        console.log('⚠️ No daily reward boxes found in the popup. Nothing collected.');

      } else if (!today) {

        const done = days.filter(d => d.collected).map(d => d.day).join(', ') || 'none';

        console.log(`ℹ️ No daily reward available right now. Collected days: ${done} | can_collect_any: ${popup.can_collect_any}`);

      } else {

        // ---- 2) collect only that day
        console.log(`➡️ Day ${today.day} is ready. Collecting it...`);

        const res = await send({ type: 'collectSevenDayReward', date: String(today.day) });

        if (res && res.status === 1) {

          const won = ((res.rewards && res.rewards.regular) || [])
            .map(r => `${r.amount} ${r.type_name}`)
            .join(', ');

          console.log(`🎉 Daily reward collected for day ${today.day}: ${won || 'nothing listed'}`);

        } else {

          console.log(
            `⚠️ Day ${today.day} was not collected (status ${res && res.status}` +
            `${res && res.message ? ', ' + res.message : ''}).`
          );

        }

      }

    }

  } catch (err) {

    console.log(`❌ Daily reward failed: ${err.message}`);

  }

  console.log("🎁 Daily reward collection block finished.");
  console.log(DIVIDER);

}



// ================================================================
// 🇬🇧 SWITCH THE GAME TO ENGLISH (NEW)
// ================================================================
//
// One request: type=changeLanguage&lang=en on this account's server.
// Reply {"status":1} means done. Already English = nothing changes.
// This function never stops the account: problems are only logged.

async function setEnglish(page) {   // NEW

  try {

    const res = await page.evaluate(async (url) => {

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);

      try {

        const r = await fetch(url, {
          method: 'POST',
          headers: {
            'Accept': 'application/json, text/javascript, */*; q=0.01',
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: 'type=changeLanguage&lang=en',
          credentials: 'same-origin',
          signal: ctrl.signal
        });

        const text = await r.text();
        try { return JSON.parse(text); } catch (e) { return { status: null, http: r.status }; }

      } finally {
        clearTimeout(timer);
      }

    }, gameBase() + '/ajax/services.php');

    if (res && res.status === 1) {
      console.log('🇬🇧 Game language set to English.');
    } else {
      console.log(`⚠️ Could not set the language to English (status ${res && res.status}${res && res.http ? ', HTTP ' + res.http : ''}). Carrying on.`);
    }

  } catch (err) {

    console.log(`⚠️ Language change failed: ${err.message}. Carrying on.`);

  }

}



// ================================================================
// 🧩 RUN A LIST OF SCRIPTS
// ================================================================
//
// Same loop as before. It receives the list to run (common list
// or extra list). An entry with skipWhenExtra: true is skipped
// when Phase 2 is active.

async function runAllScripts(page, list) {

  for (const script of list) {

    const shouldRun =
      script.alwaysRun ||
      (
        process.env[script.envKey] &&
        process.env[script.envKey] !== 'OFF'
      );



    if (!shouldRun) {

      console.log(
        `⏭️ ${script.name} skipped (not active or URL = OFF)`
      );

      continue;

    }



    if (script.skipWhenExtra && RUN_EXTRA) {

      console.log(
        `⏭️ ${script.name} skipped (extra phase is active, it runs there)`
      );

      continue;

    }



    console.log(`\n🚀 Starting: ${script.name}`);

    try {

      await script.fn(page);

      console.log(
        `✅ ${script.name} finished successfully.`
      );

      console.log(DIVIDER);

    } catch (err) {

      console.log(
        `❌ ${script.name} failed: ${err.message}`
      );

      await page.screenshot({
        path: `${script.name.replace(/\s+/g, '_')}-error.png`,
        fullPage: true
      });

      console.log(DIVIDER);

    }

  }

}



// ================================================================
// 🌙 EXTRA PHASE (Phase 2)
// ================================================================
//
// Runs in the SAME logged-in session, right after the common
// list. extra-tasks.js is only loaded here, so a problem in that
// file can never break the common run.

async function runExtraPhase(page) {

  console.log(DIVIDER);
  console.log("🌙 Phase 2: extra tasks (ticket reserve 0)");
  console.log(DIVIDER);

  let extraScripts;

  try {

    extraScripts = require('./extra-tasks.js');

  } catch (err) {

    console.log(`❌ Could not load extra-tasks.js: ${err.message}`);
    console.log(DIVIDER);

    return;

  }

  setTicketReserve(EXTRA_TICKET_RESERVE);

  try {

    await runAllScripts(page, extraScripts);

  } finally {

    // Put the normal reserve back (matters when there are several
    // accounts in one run).
    setTicketReserve(COMMON_TICKET_RESERVE);

  }

  console.log("🌙 Phase 2 finished.");
  console.log(DIVIDER);

}



// ================================================================
// 🚪 LOGOUT FUNCTION
// ================================================================

async function logout(page, account) {

  console.log(`🚪 Logging out from ${account.name}...`);

  await page.goto(
    gameBase() + '/logout.php',
    {
      waitUntil: 'domcontentloaded',
      timeout: 60000
    }
  );

  // Confirm that LP has returned us to the login page.
  await page.waitForSelector('#login-btn', {
    timeout: 15000
  });

  console.log(`✅ [${account.name}] Logout confirmed.`);

}



// ================================================================
// 🚀 MAIN
// ================================================================

(async () => {

  // ==============================================================
  // 👥 LOAD ACCOUNTS
  // ==============================================================

  let accounts;

  try {

    accounts = JSON.parse(process.env.LP_ACCOUNTS);

  } catch (error) {

    console.log("❌ Could not read LP_ACCOUNTS.");

    console.log(
      "❌ Make sure LP_ACCOUNTS contains valid JSON."
    );

    process.exit(1);

  }



  if (!Array.isArray(accounts) || accounts.length === 0) {

    console.log("❌ LP_ACCOUNTS contains no accounts.");

    process.exit(1);

  }



  console.log(
    `👥 Loaded ${accounts.length} account(s).`
  );

  console.log(
    `🌙 Extra tasks this run: ${RUN_EXTRA ? 'YES' : 'NO'}`
  );

  console.log(`⚡ Quick check mode: ${QUICK_CHECK ? 'YES' : 'NO'}`);   // NEW



  // ==============================================================
  // 🌐 LAUNCH BROWSER
  // ==============================================================

  const browser = await chromium.launch({
    headless: true
  });

  const context = await browser.newContext();

  const page = await context.newPage();



  // ==============================================================
  // 🔁 PROCESS EACH ACCOUNT
  // ==============================================================

  for (const account of accounts) {

    console.log('\n');
    console.log(DIVIDER);

    console.log(
      `👤 Starting account: ${account.name}`
    );

    console.log(DIVIDER);



    // NEW (skip INT): a quick check never logs in to International
    if (QUICK_CHECK && isInternational(account)) {

      console.log(`⏭️ ${account.name}: quick check skips International (no login).`);

      continue;

    }



    delete process.env.LP_BASE;   // never carry one account's server into the next
    process.env.LP_ACCOUNT_NAME = account.name;   // NEW: the follower needs it for the quick check



    try {

      // ----------------------------------------------------------
      // 🔐 LOGIN
      // ----------------------------------------------------------

      // CHANGED: capture login()'s return value and stop this account
      // if login failed, so no daily reward / sub-scripts / logout run.
      const loggedIn = await login(page, account);

      if (!loggedIn) {

        console.log(
          `🚫 ${account.name}: login failed, skipping all tasks for this account.`
        );

        continue;

      }



      // ----------------------------------------------------------
      // 🌐 GAME ADDRESS
      // ----------------------------------------------------------

      let base = '';

      try { base = new URL(page.url()).origin; } catch (e) { base = ''; }

      if (!/^https:\/\/(v\d+\.?)?g\./.test(base)) {   // CHANGED: accepts v3.g., v4.g., v3g. (Russia) and g. (Poland, Hebrew)

        console.log(`🚫 ${account.name}: the game address after login does not look right (${page.url()}). Skipping all tasks for this account.`);

        continue;

      }

      process.env.LP_BASE = base;

      console.log(`🌐 Game address: ${base}`);



      if (QUICK_CHECK) {

        // ----------------------------------------------------------
        // ⚡ QUICK CHECK (NEW): language, then Outfit Buyer + Outfit Follower only.
        // The follower sends the live doll picture at its very end.
        // ----------------------------------------------------------

        await setEnglish(page);

        console.log("⚡ Quick check: Outfit Buyer and Outfit Follower only");

        await runAllScripts(page, quickScripts);

      } else {

        // ----------------------------------------------------------
        // 🎁 DAILY REWARD
        // ----------------------------------------------------------

        await collectDailyReward(page);



        // ----------------------------------------------------------
        // 🇬🇧 LANGUAGE (NEW)
        // ----------------------------------------------------------

        await setEnglish(page);   // NEW



        // ----------------------------------------------------------
        // ☀️ PHASE 1: COMMON SCRIPTS
        // ----------------------------------------------------------

        setTicketReserve(COMMON_TICKET_RESERVE);

        console.log("☀️ Phase 1: common tasks");

        await runAllScripts(page, scripts);



        // ----------------------------------------------------------
        // 🌙 PHASE 2: EXTRA SCRIPTS (only when run_extra = true)
        // ----------------------------------------------------------

        if (RUN_EXTRA) {

          await runExtraPhase(page);

        }

      }



      // ----------------------------------------------------------
      // 🚪 LOGOUT
      // ----------------------------------------------------------

      await logout(page, account);



      console.log(
        `🎉 ${account.name} completed successfully.`
      );

    } catch (err) {

      console.log(
        `❌ ${account.name} encountered an error: ${err.message}`
      );

      console.log(
        `⚠️ Moving on from ${account.name}.`
      );

    }

  }



  // ==============================================================
  // 🛑 CLOSE BROWSER
  // ==============================================================

  await browser.close();

  console.log(
    `\n🎉 All accounts processed. Browser closed.`
  );

})();
