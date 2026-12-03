require('dotenv').config();
const { chromium } = require('playwright');



// ⬇️ Import all sub-scripts (exported as functions).

const DIVIDER = '────────────────────────────────────────────────────────────────────────────────';

const runBurnEnergy = require('./burn-energy.js');
const runSlotsEvent = require('./slots-event.js');
const runPetTraining = require('./pet-train.js');
const runTeleport = require('./teleport-activation.js');
const runGifts = require('./gifts-activation.js');
const runBattlePassChests = require('./battlepass-chests.js');
const runAccountInfo = require('./account-info.js');
const runTeleportLive = require('./tele-live.js');
const runMemoryLive = require('./memory-live.js');
const runMemoryActivation = require('./memory-activation.js');
const runOutfitBuyer = require('./outfit-buyer.js');
const runMapsEvent = require('./maps-event.js');
const runBlocksEvent = require('./blocks-event.js');
const runPublisher = require('./publisher.js');
const runCalendarEvent = require('./calendar-event.js');
const runOutfitFollower = require('./outfit-follower.js'); //reverting back
const runSmallTasks = require('./small-tasks.js');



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

  { name: 'Publisher', fn: runPublisher, alwaysRun: true },
  { name: 'Outfit Buyer', fn: runOutfitBuyer, alwaysRun: true },
  { name: 'Outfit Follower', fn: runOutfitFollower, alwaysRun: true },
  { name: 'Calendar Event', fn: runCalendarEvent, alwaysRun: true },
  { name: 'Burn Energy', fn: runBurnEnergy, alwaysRun: true, skipWhenExtra: true },
  { name: 'Slots Event', fn: runSlotsEvent, alwaysRun: true },
  { name: 'Maps Event', fn: runMapsEvent, alwaysRun: true },
  { name: 'Teleport Activation', fn: runTeleport, alwaysRun: true },
  { name: 'Teleport Live', fn: runTeleportLive, alwaysRun: true },
  { name: 'Memory Live', fn: runMemoryLive, alwaysRun: true },
  { name: 'Memory Flashback', fn: runMemoryActivation, alwaysRun: false },
  { name: 'Blocks Event', fn: runBlocksEvent, alwaysRun: true },
  { name: 'Small Tasks', fn: runSmallTasks, alwaysRun: true },

  
  /*{ name: 'Pet Training', fn: runPetTraining, alwaysRun: false },
  { name: 'Gifts Flashback', fn: runGifts, alwaysRun: false },
  { name: 'Battle Pass Chests', fn: runBattlePassChests, alwaysRun: false }, //opens chests */
  { name: 'Account Info', fn: runAccountInfo, alwaysRun: true, skipWhenExtra: true },

];



// ================================================================
// 🔐 LOGIN FUNCTION
// ================================================================

async function login(page, account) {

  console.log(`🔐 Logging into ${account.name}...`);

  let loginSuccess = false;

  for (let attempt = 1; attempt <= 2; attempt++) {

    try {

      console.log(`🔐 [${account.name}] Attempt ${attempt}: Opening Lady Popular login page...`);

      await page.goto('https://ladypopular.com', {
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

  // one request from inside the page, with a 60 s limit
  async function send(body) {

    return await page.evaluate(async (body) => {

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);

      try {

        const res = await fetch(
          'https://v3.g.ladypopular.com/ajax/daily_rewards.php',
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

    }, body);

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
    'https://v3.g.ladypopular.com/logout.php',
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
      // 🎁 DAILY REWARD
      // ----------------------------------------------------------

      await collectDailyReward(page);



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
