require('dotenv').config();
const { chromium } = require('playwright');



// ⬇️ Import all sub-scripts (exported as functions).

const DIVIDER = '────────────────────────────────────────────────────────────────────────────────';

const runBurnEnergy = require('./burn-energy.js');
const runFashionMagazine = require('./fashion-magazine.js');
const runSlotsEvent = require('./slots-event.js');
const runFurnitureScript = require('./furniture.js');
const runDailyTasks = require('./daily-tasks.js');
const runBoyfriendKiss = require('./bfk.js');
const runGuildShow = require('./guild-show.js');
const runPetTraining = require('./pet-train.js');
const runBridesmaids = require('./bridesmaids.js');
const runParties = require('./parties.js');
const runApartment = require('./apartment.js');
const runTeleport = require('./teleport-activation.js');
const runGifts = require('./gifts-activation.js');
const runDuelFP = require('./duel-fp.js');
const runClaimRewards = require('./claim-BPrewards.js');
const runGuildAttack = require('./guild-attack.js');
const runBattlePassChests = require('./battlepass-chests.js');
const runStatsAndAchievements = require('./stats-and-achievements.js');
const runAccountInfo = require('./account-info.js');
const runTeleportLive = require('./tele-live.js');
const runMemoryLive = require('./memory-live.js');
const runMemoryActivation = require('./memory-activation.js');
const runOutfitBuyer = require('./outfit-buyer.js');
const runMapsEvent = require('./maps-event.js');
const runDailyWheel = require('./daily-wheel.js');
const runBlocksEvent = require('./blocks-event.js');
const runPublisher = require('./publisher.js');
const runCalendarEvent = require('./calendar-event.js');
const runOutfitFollower = require('./outfit-follower.js'); //reverting back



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
  { name: 'Daily Wheel', fn: runDailyWheel, alwaysRun: true },
  { name: 'Calendar Event', fn: runCalendarEvent, alwaysRun: true },
  { name: 'Burn Energy', fn: runBurnEnergy, alwaysRun: true, skipWhenExtra: true },
  { name: 'Claim Duel Rewards', fn: runClaimRewards, alwaysRun: true },
  { name: 'Daily Tasks', fn: runDailyTasks, alwaysRun: true },
  { name: 'Boyfriend Kiss', fn: runBoyfriendKiss, alwaysRun: true },
  { name: 'Guild Attack', fn: runGuildAttack, alwaysRun: true },
  { name: 'Guild Show', fn: runGuildShow, alwaysRun: true },
  { name: 'Apartment Income', fn: runApartment, alwaysRun: true },
  { name: 'Slots Event', fn: runSlotsEvent, alwaysRun: true },
  { name: 'Maps Event', fn: runMapsEvent, alwaysRun: true },
  { name: 'Teleport Activation', fn: runTeleport, alwaysRun: true },
  { name: 'Teleport Live', fn: runTeleportLive, alwaysRun: true },
  { name: 'Memory Live', fn: runMemoryLive, alwaysRun: true },
  { name: 'Memory Flashback', fn: runMemoryActivation, alwaysRun: false },
  { name: 'Blocks Event', fn: runBlocksEvent, alwaysRun: true },
  { name: 'Furniture Script', fn: runFurnitureScript, alwaysRun: true },
  { name: 'Stats and Achievements', fn: runStatsAndAchievements, alwaysRun: true },

  /*{ name: 'Fashion Magazine', fn: runFashionMagazine, envKey: 'LP_FASHION_MAGAZINE_URL' },
  { name: 'Maps Event', fn: runMapsEvent, envKey: 'LP_MAPS_URL' },
  { name: 'Slots Event', fn: runSlotsEvent, envKey: 'LP_SLOTS_URL' },
  { name: 'Parties', fn: runParties, alwaysRun: false },
  { name: 'Pet Training', fn: runPetTraining, alwaysRun: false },
  { name: 'Bridesmaids Tasks', fn: runBridesmaids, alwaysRun: false },
  { name: 'Gifts Flashback', fn: runGifts, alwaysRun: false },
  { name: 'Battle Pass Chests', fn: runBattlePassChests, alwaysRun: false }, //opens chests
  { name: 'New Account', fn: runNewAccount, alwaysRun: false }, */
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
// 🎁 DAILY REWARD COLLECTION
// ================================================================

async function collectDailyReward(page) {

  console.log(DIVIDER);
  console.log("🎁 Starting daily reward collection...");
  console.log("📡 Endpoint: /ajax/daily_rewards.php");
  console.log("🔁 Will attempt dates 1 → 7");

  for (let date = 1; date <= 7; date++) {

    try {

      console.log(`➡️ Sending daily reward request for date = ${date}...`);

      const response = await page.evaluate(async (date) => {

        const res = await fetch(
          'https://v3.g.ladypopular.com/ajax/daily_rewards.php',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'X-Requested-With': 'XMLHttpRequest'
            },
            body: new URLSearchParams({
              type: 'collectSevenDayReward',
              date: date
            }),
            credentials: 'same-origin'
          }
        );

        return await res.json();

      }, date);

      console.log(
        `📦 Date ${date} → status=${response.status}` +
        (response.message ? ` | message="${response.message}"` : '')
      );

      if (response.status === 1) {

        console.log(
          `🎉 Daily reward successfully collected for date ${date}.`
        );

        console.log(
          "⛔ Future dates will be locked. Stopping further requests."
        );

        break;
      }

      await page.waitForTimeout(500);

    } catch (err) {

      console.log(
        `❌ Daily reward request failed for date ${date}: ${err.message}`
      );

    }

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
