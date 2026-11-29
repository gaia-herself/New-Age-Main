// ================================================================
// 🎡 DAILY WHEEL - free spins only (requests only, no clicking)
// ================================================================
//
// Reads the Daily Rewards popup. Spins only when the Spin button is
// visible AND the ad button is hidden. Sends one spin at a time and
// stops as soon as the game says no free spin is left.
// The ad spin is never used. Diamonds must never drop.
// ================================================================

module.exports = async function runDailyWheel(page) {

  const URL = 'https://v3.g.ladypopular.com/ajax/daily_rewards.php';
  const MAX_SPINS = 20;   // safety stop only

  // one request at a time, 60 s timeout, no retries
  async function post(type) {

    return await page.evaluate(async ({ url, type }) => {

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);

      try {

        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest'
          },
          credentials: 'same-origin',
          signal: ctrl.signal,
          body: new URLSearchParams({ type })
        });

        return await res.json();

      } finally {
        clearTimeout(timer);
      }

    }, { url: URL, type });

  }

  // ---- 1) read the popup (needs a game page, so open one first)
  await page.goto('https://v3.g.ladypopular.com/guild.php', {
    waitUntil: 'domcontentloaded',
    timeout: 60000
  });

  const pop = await post('dailyRewards');

  if (!pop || pop.status !== 1 || typeof pop.popup !== 'string') {
    console.log(`🎡 Daily wheel: could not read the popup (status ${pop && pop.status}). Nothing done.`);
    return;
  }

  const state = await page.evaluate((html) => {

    const doc = new DOMParser().parseFromString(html, 'text/html');
    const ad = doc.querySelector('.watch-ad');
    const spin = doc.querySelector('#claimReward');
    const badge = doc.querySelector('#spins-left');

    return {
      hasSpinBtn: !!spin,
      spinShowing: !!spin && !spin.classList.contains('hidden'),
      adShowing: !!ad && !ad.classList.contains('hidden'),
      badge: badge ? badge.textContent.trim() : '?'
    };

  }, pop.popup);

  if (!state.spinShowing || state.adShowing) {
    console.log('🎡 Daily wheel: no free spins left today (only the ad spin). Nothing done.');
    return;
  }

  console.log(`🎡 Daily wheel: free spin available (extra spins badge: ${state.badge}).`);

  // ---- 2) spin, one at a time
  let n = 0;
  let diamondsStart = null;

  while (n < MAX_SPINS) {

    const res = await post('dailyRewardsClaim');

    n++;

    if (!res || res.status !== 1) {
      console.log(`⏹️ Spin ${n} refused (status ${res && res.status}). Stopping.`);
      return;
    }

    const rw = res.reward || {};
    const pr = res.progress || {};
    const credits = Number(res.lady_stats && res.lady_stats.credits);

    if (Number.isFinite(credits)) {

      if (diamondsStart === null) diamondsStart = credits;

      if (credits < diamondsStart) {
        throw new Error(`DIAMONDS WENT DOWN (${diamondsStart} -> ${credits}) after a wheel spin. Stopping.`);
      }

    }

    console.log(`🎡 Spin ${n}: won ${rw.amount} ${rw.type} | free spins left: ${pr.free_spins}`);

    if (pr.has_free_spin !== true) {
      console.log('✅ Daily wheel: all free spins used (the ad spin is never used).');
      return;
    }

  }

  console.log(`⚠️ Daily wheel: hit the safety limit of ${MAX_SPINS} spins. Stopping.`);

};
