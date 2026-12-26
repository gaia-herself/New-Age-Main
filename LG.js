// ================================================================
// 📸 LG.js : Ladygram LIKES ONLY, International account only
// ================================================================
// 1) takes posts from the discovery feed and likes each one not liked yet
// 2) only when that like is NEW, opens her profile and likes 5 more posts not liked yet
// 3) the same lady with another newly liked feed post gets 5 more
// NEW: runs many requests at once (PARALLEL).
// Stops at 500 feed posts or 3 minutes, whichever comes first (or if the feed runs out).
// No comments, no follows, no unfollows.
// ================================================================

module.exports = async function runLG(page) {

  // ---------- SETTINGS (edit only here) ----------
  const PARALLEL = 8;                // NEW: likes / profile reads running at once. 1 = one at a time.
  const MAX_RUN_SECONDS = 180;       // stop the whole run after this many seconds. 0 = no time limit.
  const MAX_POSTS = 500;             // feed posts to look at per run
  const PROFILE_LIKES_PER_VISIT = 5; // new likes on her profile each visit. 0 = off.
  const FEED_BATCH = 5;              // posts per feed request
  const PROFILE_PAGE_SIZE = 20;      // profile posts read per request

  // ---------- PEOPLE TO NEVER TOUCH ----------
  const SKIP_IDS = [816, 2838, 3921, 355, 10737, 6767, 6765, 102, 906];   // Ladygram ids
  const SKIP_LADIES = ['pl:472989', 'pl:231'];                            // 'server:ladyId'

  // ---------- DO NOT EDIT BELOW THIS LINE ----------

  const DEFAULT_BASE = 'https://v3.g.ladypopular.com';
  const BASE = process.env.LP_BASE || DEFAULT_BASE;
  const GRAM_URL = 'https://ladygram.v3.g.ladypopular.com/graphql';
  const MAIN_LADY_ID = String(process.env.MAIN_LADY_ID || '8884227');

  // GitHub hides square brackets in logs, so swap them for round ones
  const safe = s => String(s).replace(/\[/g, '(').replace(/\]/g, ')');
  const log = s => console.log(safe(s));

  if (BASE !== DEFAULT_BASE) { log('📸 Ladygram: not the International server. Skipping.'); return; }

  const stats = { scanned: 0, liked: 0, profileLiked: 0, alreadyLiked: 0 };
  const skipSet = new Set(SKIP_IDS.map(Number));
  const skipLadySet = new Set(SKIP_LADIES.map(String));
  const likedIds = new Set();    // never send two likes for one post (a second like removes it)
  const visited = new Set();     // ladies whose profile was opened
  const doneLadies = new Set();  // nothing left to like on her profile
  const resumePage = new Map();  // where to carry on if she appears again
  const ladyQueue = new Map();   // NEW: one visit at a time per lady
  const tasks = [];              // NEW: work running in the background
  let profileFails = 0;          // profile read errors in a row
  let followingNow = null;
  let followersNow = null;
  let stoppedBy = '';
  let timedOut = false;
  const t0 = Date.now();

  // NEW: true when nothing more should be sent (time is up, or something went wrong)
  const stop = () => {
    if (stoppedBy) return true;
    if (MAX_RUN_SECONDS > 0 && Date.now() - t0 >= MAX_RUN_SECONDS * 1000) { timedOut = true; return true; }
    return false;
  };

  // NEW: lets at most PARALLEL requests run at the same time
  let active = 0;
  const waiting = [];
  async function limit(fn) {
    while (active >= PARALLEL) await new Promise(r => waiting.push(r));
    active++;
    try { return await fn(); }
    finally { active--; const next = waiting.shift(); if (next) next(); }
  }

  try {

    await page.goto(`${BASE}/guild.php`, { waitUntil: 'domcontentloaded', timeout: 60000 });

    const ladyId = await page.evaluate(() => (typeof LADY_ID !== 'undefined' ? String(LADY_ID) : null));
    if (ladyId !== MAIN_LADY_ID) { log(`📸 Ladygram: not the International main account (Lady ID ${ladyId}). Skipping.`); return; }

    // ---------- token ----------
    const tokenText = await page.evaluate(async () => {
      const r = await fetch('/api/graphql/index.php', {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ operationName: 'LadygramSessionCheck', query: 'query LadygramSessionCheck { User { LadygramToken } }' })
      });
      return await r.text();
    });
    let token = null;
    try { token = JSON.parse(tokenText).data.User.LadygramToken; } catch (e) { token = null; }
    if (!token) throw new Error('Could not get the Ladygram token.');
    const payload = JSON.parse(Buffer.from(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    const myId = Number(payload.user_id);
    if (!myId) throw new Error('Could not read your Ladygram id from the token.');

    // one request, 60 s limit
    async function gql(op, query, variables) {
      const text = await page.evaluate(async ({ url, token, op, query, variables }) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 60000);
        try {
          const r = await fetch(url, {
            method: 'POST', credentials: 'include', signal: ctrl.signal,
            headers: {
              accept: 'application/graphql-response+json,application/json;q=0.9',
              'content-type': 'application/json',
              authorization: 'Bearer ' + token
            },
            body: JSON.stringify({ operationName: op, variables, extensions: { clientLibrary: { name: '@apollo/client', version: '4.0.5' } }, query })
          });
          return await r.text();
        } finally { clearTimeout(timer); }
      }, { url: GRAM_URL, token, op, query, variables });
      let j;
      try { j = JSON.parse(text); } catch (e) { throw new Error(op + ': unreadable reply: ' + String(text).slice(0, 150)); }
      if (j.errors) throw new Error(op + ': ' + JSON.stringify(j.errors).slice(0, 250));
      return j.data;
    }

    // ---------- queries ----------
    const Q_PROFILE = 'query GetProfile($id: Int!) { userById(id: $id) { id countFollowing countFollowers } }';
    const Q_FEED = 'query GetDiscoveryFeed($count: Int, $cacheIndex: Int) { me { id feedDiscovery(count: $count, cacheIndex: $cacheIndex) { id type content { ... on Post { id user { id game_id lady_id lady_name lady_level isFollowedByMe isBlocked } contents { type body } myReactions { id type } } } } } }';
    const Q_PROFILE_POSTS = 'query GetProfilePosts($id: Int!, $page: Int!, $first: Int!) { userById(id: $id) { id posts(page: $page, first: $first) { data { id myReactions { id type } contents(types: [1, 2]) { id type body } } } } }';
    const Q_LIKE = 'mutation LikePost($id: Int!) { likePost(id: $id) { reactions_count myReactions { id type } } }';

    // one safe like. Returns true only if a NEW like was made.
    async function likeOnce(postId) {
      const key = String(postId);
      if (likedIds.has(key)) return false;
      likedIds.add(key);   // NEW: claimed before sending, so nothing else can send it too
      return limit(async () => {
        if (stop()) return false;
        try {
          const ld = await gql('LikePost', Q_LIKE, { id: Number(postId) });
          const ok = ld.likePost && ld.likePost.myReactions && ld.likePost.myReactions.length > 0;
          if (!ok) throw new Error('Like on post ' + postId + ' did not register. Stopping so nothing gets toggled.');
          return true;
        } catch (e) {
          if (String(e.message).includes('Already Liked')) { stats.alreadyLiked++; return false; }
          stoppedBy = stoppedBy || e.message;
          return false;
        }
      });
    }

    // like up to 5 posts on her profile that are not liked yet, going back page by page
    async function likeProfile(u) {
      const lady = String(u.id);
      if (PROFILE_LIKES_PER_VISIT <= 0 || profileFails >= 3 || doneLadies.has(lady)) return;
      let pageNo = resumePage.get(lady) || 1;
      let got = 0;
      const seenHere = new Set();

      while (!stop()) {
        let posts;
        try {
          posts = await limit(async () => {
            if (stop()) return null;
            const d = await gql('GetProfilePosts', Q_PROFILE_POSTS, { id: Number(u.id), page: pageNo, first: PROFILE_PAGE_SIZE });
            return (d.userById && d.userById.posts && d.userById.posts.data) || [];
          });
          if (posts === null) return;
          visited.add(lady);
          profileFails = 0;
        } catch (e) {
          profileFails++;
          log(`⚠️ Ladygram: could not read page ${pageNo} of ${u.lady_name} (${String(e.message).slice(0, 160)})`);
          if (profileFails === 3) log('⚠️ Ladygram: 3 profile errors in a row. Profile visits are off for the rest of this run.');
          return;
        }

        const fresh = posts.filter(p => p && p.id && !seenHere.has(String(p.id)));
        if (!fresh.length) { doneLadies.add(lady); return; }   // no more posts
        fresh.forEach(p => seenHere.add(String(p.id)));

        // NEW: the unliked ones on this page are liked together
        const picks = fresh
          .filter(p => Array.isArray(p.myReactions) && p.myReactions.length === 0 && !likedIds.has(String(p.id)))
          .slice(0, PROFILE_LIKES_PER_VISIT - got);
        const results = await Promise.all(picks.map(p => likeOnce(p.id)));
        const made = results.filter(Boolean).length;
        got += made;
        stats.profileLiked += made;
        if (got >= PROFILE_LIKES_PER_VISIT) { resumePage.set(lady, pageNo); return; }
        pageNo++;
      }
    }

    const me = await gql('GetProfile', Q_PROFILE, { id: myId });
    followingNow = Number(me.userById.countFollowing);
    followersNow = Number(me.userById.countFollowers);

    // ---------- FEED: LIKE THE POST, THEN HER PROFILE ----------
    const seen = new Set();
    let cacheIndex = 1, emptyBatches = 0;

    while (stats.scanned < MAX_POSTS && !stop()) {
      const d = await gql('GetDiscoveryFeed', Q_FEED, { count: FEED_BATCH, cacheIndex });
      const items = (d.me && d.me.feedDiscovery) || [];
      if (!items.length) break;

      let fresh = 0;
      for (const it of items) {
        if (stats.scanned >= MAX_POSTS || stop()) break;
        const c = it && it.content;
        if (!c || !c.id || !Array.isArray(c.myReactions) || !c.user) continue;   // not a post
        if (seen.has(c.id)) continue;
        seen.add(c.id); fresh++; stats.scanned++;
        if (c.myReactions.length > 0) { likedIds.add(String(c.id)); continue; }

        const u = c.user;
        if (Number(u.id) === myId || u.isBlocked) continue;
        if (skipSet.has(Number(u.id)) || skipLadySet.has(`${u.game_id}:${u.lady_id}`)) continue;

        // NEW: runs in the background while the feed carries on
        tasks.push((async () => {
          if (!await likeOnce(c.id)) return;
          stats.liked++;
          const lady = String(u.id);
          const turn = (ladyQueue.get(lady) || Promise.resolve()).then(() => likeProfile(u));
          ladyQueue.set(lady, turn);
          await turn;
        })().catch(e => { stoppedBy = stoppedBy || e.message; }));
      }

      emptyBatches = fresh === 0 ? emptyBatches + 1 : 0;
      if (emptyBatches >= 3) break;
      cacheIndex++;
    }

  } catch (e) {
    stoppedBy = stoppedBy || e.message;
  }

  await Promise.all(tasks);   // NEW: wait for the background work to finish

  // ---------- SUMMARY ----------
  const secs = Math.round((Date.now() - t0) / 1000);
  log(`📸 Ladygram summary (${secs}s) | likes ${stats.liked + stats.profileLiked} (feed ${stats.liked}, profiles ${stats.profileLiked}) | ladies visited ${visited.size} | feed posts ${stats.scanned}/${MAX_POSTS} | following now ${followingNow === null ? '?' : followingNow} | followers ${followersNow === null ? '?' : followersNow}`);
  if (timedOut) log(`⏱️ Ladygram stopped by the time limit (${MAX_RUN_SECONDS}s). The next run carries on.`);
  if (stoppedBy) log(`❌ Ladygram stopped: ${stoppedBy}`);
};
