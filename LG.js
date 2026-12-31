// ================================================================
// 📸 LG.js : Ladygram
// ================================================================
// TASKS (ALL servers), from the "Mini Controller" tab (env TASKS_CONFIG):
//   - block the listed Unique IDs (already blocked ones are skipped)
//   - delete every review on this account
//   - International only takes part in these when D1 "Include INT" is ticked
//   - "Likes on" (D2) switches the likes below on or off. Block and reviews work either way.
//   - "Old posts to like" (F2): how many of her older posts to like. 0 = none. Empty = 5.
// LIKES (International main account only):
// 1) takes posts from the discovery feed and likes each one not liked yet
// 2) only when that like is NEW, opens her profile and likes F2 more posts not liked yet
// 3) the same lady with another newly liked feed post gets F2 more
// Runs many requests at once (PARALLEL).
// Likes stop at 500 feed posts or 3 minutes, whichever comes first (or if the feed runs out).
// COMMENTS (NEW, only when the likes run), only for ladies whose feed post was just liked:
//   - up to 3 post comments and 2 profile comments per run, all to different ladies
//   - level 61+ first, any level gets what is left at the end
//   - no profile comment if ours is among her 10 newest, or was written in the last 24 hours
//   - the first failure of a kind stops that kind for the run. Likes carry on.
// No follows, no unfollows.
// ================================================================

module.exports = async function runLG(page) {

  // ---------- SETTINGS (edit only here) ----------
  const PARALLEL = 8;                // likes / profile reads running at once. 1 = one at a time.
  const MAX_RUN_SECONDS = 180;       // stop the likes after this many seconds. 0 = no time limit.
  const MAX_POSTS = 500;             // feed posts to look at per run
  let PROFILE_LIKES_PER_VISIT = 5;   // default only, the sheet (F2) overrides it
  const FEED_BATCH = 5;              // posts per feed request
  const PROFILE_PAGE_SIZE = 20;      // profile posts read per request
  const TASK_MAX_SECONDS = 120;      // time limit for block + reviews. The rest waits for the next run.

  // ---------- COMMENT SETTINGS (NEW) ----------
  const POST_COMMENTS_PER_RUN = 3;      // 0 = none
  const PROFILE_COMMENTS_PER_RUN = 2;   // 0 = none
  const PRIORITY_LEVEL = 61;            // ladies at this level or higher go first
  const WALL_NEWEST = 10;               // skip her if our comment is among her newest this many
  const WALL_HOURS = 24;                // skip her if we wrote on her profile within these hours
  const COMMENTS = [
    '🤍🤍🤍', '💖💖💖', '✨✨✨', '😍😍😍', '🌸✨🌸', '🦋🤍🦋', '💐💖💐', '🔥😍🔥', '💕🎀💕',
    '🤍✨🤍✨', '😍😍💖💖', '✨👑✨👑', '🌷🤍🌷🤍', '🔥🔥😍😍', '🌹🌹❤️❤️', '🎀💕🎀💕',
    '🤍🤍✨🤍🤍', '🌸🌷🌺🌷🌸', '😍🔥😍🔥😍', '🌹❤️🌹❤️🌹', '🎀🌸💕🌸🎀'
  ];

  // ---------- PEOPLE TO NEVER TOUCH (for likes and comments) ----------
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

  // what the Mini Controller tab asked for
  let blockList = [];
  let deleteReviews = false;
  let includeInt = false;
  let likesOn = true;   // likes run unless the sheet clearly says off
  const rawTasks = String(process.env.TASKS_CONFIG || '').trim();
  if (rawTasks) {
    try {
      const cfg = JSON.parse(rawTasks);
      if (Array.isArray(cfg.block)) blockList = [...new Set(cfg.block.map(x => String(x).trim()).filter(Boolean))];
      deleteReviews = cfg.delete_reviews === true;
      includeInt = cfg.include_int === true;
      likesOn = cfg.likes !== false;
      if (Number.isInteger(cfg.profile_likes) && cfg.profile_likes >= 0) PROFILE_LIKES_PER_VISIT = cfg.profile_likes;
    } catch (e) {
      log(`❌ TASKS_CONFIG is not valid (${e.message}). No block or review tasks this run.`);
    }
  }
  // International is left out of the tasks unless it is ticked
  if (BASE === DEFAULT_BASE && !includeInt && (blockList.length > 0 || deleteReviews)) {
    log('⏭️ Ladygram: International is left out of block and delete reviews (Include INT is not ticked).');
    blockList = [];
    deleteReviews = false;
  }
  const hasTasks = blockList.length > 0 || deleteReviews;

  if (BASE !== DEFAULT_BASE && !hasTasks) { log('📸 Ladygram: not the International server. Skipping.'); return; }
  if (!likesOn && !hasTasks) { log('⏸️ Ladygram: likes are switched off and there is nothing else to do. Skipping.'); return; }

  let doLikes = false;
  const stats = { scanned: 0, liked: 0, profileLiked: 0, alreadyLiked: 0 };
  const skipSet = new Set(SKIP_IDS.map(Number));
  const skipLadySet = new Set(SKIP_LADIES.map(String));
  const likedIds = new Set();    // never send two likes for one post (a second like removes it)
  const visited = new Set();     // ladies whose profile was opened
  const doneLadies = new Set();  // nothing left to like on her profile
  const resumePage = new Map();  // where to carry on if she appears again
  const ladyQueue = new Map();   // one visit at a time per lady
  const tasks = [];              // work running in the background
  let profileFails = 0;          // profile read errors in a row
  let followingNow = null;
  let followersNow = null;
  let stoppedBy = '';
  let timedOut = false;
  let t0 = Date.now();           // restarted when the likes begin

  // NEW: comment bookkeeping
  const cm = { post: 0, postHigh: 0, prof: 0, profHigh: 0, skipNewest: 0, skipRecent: 0, skipUnread: 0 };
  const claimed = new Set();     // one comment of any kind per lady per run
  const others = [];             // below the priority level, for what is left at the end
  let postStopped = false;
  let profStopped = false;
  let commentChain = Promise.resolve();   // comments go one at a time
  let commentLeftovers = null;

  // true when nothing more should be sent (time is up, or something went wrong)
  const stop = () => {
    if (stoppedBy) return true;
    if (MAX_RUN_SECONDS > 0 && Date.now() - t0 >= MAX_RUN_SECONDS * 1000) { timedOut = true; return true; }
    return false;
  };

  // lets at most PARALLEL requests run at the same time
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
    const isMain = BASE === DEFAULT_BASE && ladyId === MAIN_LADY_ID;
    doLikes = isMain && likesOn;
    if (isMain && !likesOn) log('⏸️ Ladygram: likes are switched off.');
    if (!doLikes && !hasTasks) { log(`📸 Ladygram: not the International main account (Lady ID ${ladyId}). Skipping.`); return; }

    // NEW: the game's clock, used to tell how old a profile comment is
    const gameText = await page.evaluate(() => {
      if (typeof currentTime === 'undefined' || !currentTime.getFullYear) return null;
      const d = currentTime, p = n => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    });
    const gameReadAt = Date.now();
    const gameMs = s => Date.parse(String(s).replace(' ', 'T') + 'Z');
    const gameStart = gameText ? gameMs(gameText) : NaN;

    // use the Ladygram address this server's own page gives
    const gramUrl = await page.evaluate(() => window.LADYGRAM_BACKEND_URL || null) || GRAM_URL;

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
      }, { url: gramUrl, token, op, query, variables });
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
    const Q_SEARCH = 'query GetSearchLadies($ladyName: String!) { lady(lady_name: $ladyName) { id game_id lady_name lady_level } }';
    const Q_BLOCKED = 'query GetProfile($id: Int!) { userById(id: $id) { id isBlocked } }';
    const Q_BLOCK = 'mutation BlockUser($id: Int!) { blockUser(id: $id) { id } }';
    const Q_REVIEWS = 'query GetProfileReviews($id: Int!, $page: Int!, $first: Int!) { userById(id: $id) { id reviews(page: $page, first: $first) { data { id } } } }';
    const Q_DELETE_REVIEW = 'mutation ProfileDeleteUserReview($id: Int!) { deleteUserReview(id: $id) }';
    // NEW
    const Q_WALL = 'query GetProfileReviews($id: Int!, $page: Int!, $first: Int!) { userById(id: $id) { id reviews(page: $page, first: $first) { paginatorInfo { hasMorePages } data { id fromUser { id } created_at } } } }';
    const Q_COMMENT = 'mutation CommentPost($id: Int!, $text: String) { commentPost(id: $id, text: $text) { id } }';
    const Q_WALL_COMMENT = 'mutation ProfilePostUserReview($user_id: Int!, $review: String!) { postUserReview(user_id: $user_id, review: $review) { id } }';

    // ---------- BLOCK + DELETE REVIEWS (all servers) ----------
    const taskStart = Date.now();
    const taskTimeUp = () => Date.now() - taskStart >= TASK_MAX_SECONDS * 1000;

    async function runBlock() {
      const n = { done: 0, already: 0, notFound: 0, failed: 0, later: 0 };
      await Promise.all(blockList.map(uid => limit(async () => {
        if (taskTimeUp()) { n.later++; return; }
        try {
          const found = (await gql('GetSearchLadies', Q_SEARCH, { ladyName: uid })).lady || [];
          if (found.length !== 1) {
            n.notFound++;
            log(`⚠️ Block: ID ${uid} gave ${found.length} results. Not blocking.`);
            return;
          }
          const u = found[0];
          if (Number(u.id) === myId) return;
          const prof = (await gql('GetProfile', Q_BLOCKED, { id: Number(u.id) })).userById;
          if (!prof) throw new Error('profile missing');
          if (prof.isBlocked === true) { n.already++; return; }
          const res = (await gql('BlockUser', Q_BLOCK, { id: Number(u.id) })).blockUser;
          if (!res || Number(res.id) !== Number(u.id)) throw new Error('block did not register');
          n.done++;
          log(`🚫 Blocked ${u.lady_name} (${u.game_id}, level ${u.lady_level}) from ID ${uid}`);
        } catch (e) {
          n.failed++;
          log(`⚠️ Block: ID ${uid} failed: ${String(e.message).slice(0, 160)}`);
        }
      })));
      log(`🚫 Block: listed ${blockList.length} | blocked now ${n.done} | already blocked ${n.already} | not found ${n.notFound} | failed ${n.failed}` + (n.later ? ` | left for next run ${n.later}` : ''));
    }

    async function runDeleteReviews() {
      let deleted = 0, failed = 0, firstError = '';
      const tried = new Set();
      while (!taskTimeUp()) {
        // always page 1: deleted reviews drop off and older ones move up
        const d = await gql('GetProfileReviews', Q_REVIEWS, { id: myId, page: 1, first: 20 });
        const list = d.userById && d.userById.reviews && d.userById.reviews.data;
        if (!Array.isArray(list)) throw new Error('the review list is missing');
        const fresh = list.filter(r => !tried.has(r.id));
        if (!fresh.length) break;
        await Promise.all(fresh.map(r => limit(async () => {
          if (taskTimeUp()) return;
          tried.add(r.id);
          try {
            const res = await gql('ProfileDeleteUserReview', Q_DELETE_REVIEW, { id: Number(r.id) });
            if (res.deleteUserReview === true) deleted++; else failed++;
          } catch (e) {
            failed++;
            firstError = firstError || String(e.message).slice(0, 160);
          }
        })));
        if (failed >= 5 && deleted === 0) break;
      }
      log(`🧹 Reviews: deleted ${deleted} | failed ${failed}` + (taskTimeUp() ? ' | time limit, the rest next run' : ''));
      if (firstError) log(`⚠️ Reviews: first error: ${firstError}`);
    }

    if (blockList.length) {
      try { await runBlock(); } catch (e) { log(`❌ Block stopped: ${e.message}`); }
    }
    if (deleteReviews) {
      try { await runDeleteReviews(); } catch (e) { log(`❌ Reviews stopped: ${e.message}`); }
    }

    if (!doLikes) return;   // likes are for the International main only, and only when switched on
    t0 = Date.now();        // the likes get their full time limit

    // ---------- COMMENTS (NEW) ----------
    const emojiPool = [...COMMENTS].sort(() => Math.random() - 0.5);   // no repeats within a run
    const postOpen = () => !postStopped && cm.post < POST_COMMENTS_PER_RUN;
    const profOpen = () => !profStopped && cm.prof < PROFILE_COMMENTS_PER_RUN && Number.isFinite(gameStart);
    let wallFails = 0;
    if (PROFILE_COMMENTS_PER_RUN > 0 && !Number.isFinite(gameStart)) log('⚠️ Ladygram: could not read the game clock. No profile comments this run.');

    // null = fine to comment, otherwise why not
    async function wallBlock(u) {
      const now = gameStart + (Date.now() - gameReadAt);
      const windowMs = WALL_HOURS * 3600 * 1000;
      for (let pageNo = 1; pageNo <= 5; pageNo++) {
        const d = await gql('GetProfileReviews', Q_WALL, { id: Number(u.id), page: pageNo, first: 20 });
        const rv = d.userById && d.userById.reviews;
        if (!rv || !Array.isArray(rv.data)) throw new Error('her comment list is missing');
        const mine = r => r.fromUser && Number(r.fromUser.id) === myId;
        if (pageNo === 1 && rv.data.slice(0, WALL_NEWEST).some(mine)) return 'newest';
        if (rv.data.some(r => mine(r) && !(now - gameMs(r.created_at) >= windowMs))) return 'recent';
        const last = rv.data[rv.data.length - 1];
        if (!rv.paginatorInfo || !rv.paginatorInfo.hasMorePages || !last || now - gameMs(last.created_at) >= windowMs) return null;
      }
      return 'unread';   // too many comments in 24 hours to check them all
    }

    async function tryComment(u, postId) {
      const key = String(u.id);
      if (stoppedBy || claimed.has(key)) return;
      const high = Number(u.lady_level) >= PRIORITY_LEVEL;

      if (postOpen()) {
        claimed.add(key);
        const text = emojiPool.pop();
        try {
          const d = await gql('CommentPost', Q_COMMENT, { id: Number(postId), text });
          if (!d.commentPost || !d.commentPost.id) throw new Error('the game returned no comment');
          cm.post++; if (high) cm.postHigh++;
          log(`💬 Post comment to ${u.lady_name} (level ${u.lady_level}): ${text}`);
        } catch (e) {
          postStopped = true;
          log(`⚠️ Post comment failed, no more post comments this run: ${String(e.message).slice(0, 200)}`);
        }
        return;
      }

      if (!profOpen()) return;
      claimed.add(key);
      let why;
      try { why = await wallBlock(u); wallFails = 0; }
      catch (e) {
        cm.skipUnread++;
        log(`⚠️ Could not read the profile of ${u.lady_name}, skipping her: ${String(e.message).slice(0, 160)}`);
        if (++wallFails >= 3) { profStopped = true; log('⚠️ 3 profile read errors in a row. No more profile comments this run.'); }
        return;
      }
      if (why === 'newest') { cm.skipNewest++; return; }
      if (why === 'recent') { cm.skipRecent++; return; }
      if (why === 'unread') { cm.skipUnread++; return; }

      const text = emojiPool.pop();
      try {
        const d = await gql('ProfilePostUserReview', Q_WALL_COMMENT, { user_id: Number(u.id), review: text });
        if (!d.postUserReview || !d.postUserReview.id) throw new Error('the game returned no comment');
        cm.prof++; if (high) cm.profHigh++;
        log(`📝 Profile comment to ${u.lady_name} (level ${u.lady_level}): ${text}`);
      } catch (e) {
        profStopped = true;
        log(`⚠️ Profile comment failed, no more profile comments this run: ${String(e.message).slice(0, 200)}`);
      }
    }

    const offer = (u, postId) => {
      commentChain = commentChain
        .then(() => tryComment(u, postId))
        .catch(e => log(`⚠️ Comment step failed: ${String(e.message).slice(0, 160)}`));
      return commentChain;
    };

    // whatever is left goes to lower-level ladies whose posts were just liked
    commentLeftovers = async () => {
      for (const o of [...others].sort(() => Math.random() - 0.5)) {
        if (stoppedBy || (!postOpen() && !profOpen())) break;
        await offer(o.u, o.postId);
      }
    };

    // one safe like. Returns true only if a NEW like was made.
    async function likeOnce(postId) {
      const key = String(postId);
      if (likedIds.has(key)) return false;
      likedIds.add(key);   // claimed before sending, so nothing else can send it too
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

    // like her older posts that are not liked yet, going back page by page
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

        // the unliked ones on this page are liked together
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

        // runs in the background while the feed carries on
        tasks.push((async () => {
          if (!await likeOnce(c.id)) return;
          stats.liked++;
          // NEW: high levels are commented as they turn up, the rest wait for the end
          if (Number(u.lady_level) >= PRIORITY_LEVEL) offer(u, c.id);
          else others.push({ u, postId: c.id });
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

  await Promise.all(tasks);   // wait for the background work to finish

  // NEW: finish the high-level comments, then use up what is left
  await commentChain;
  if (commentLeftovers) await commentLeftovers();

  // no likes this run: no likes summary, only an error if there was one
  if (!doLikes) { if (stoppedBy) log(`❌ Ladygram stopped: ${stoppedBy}`); return; }

  // ---------- SUMMARY ----------
  const secs = Math.round((Date.now() - t0) / 1000);
  log(`📸 Ladygram summary (${secs}s) | likes ${stats.liked + stats.profileLiked} (feed ${stats.liked}, profiles ${stats.profileLiked}) | ladies visited ${visited.size} | feed posts ${stats.scanned}/${MAX_POSTS} | following now ${followingNow === null ? '?' : followingNow} | followers ${followersNow === null ? '?' : followersNow}`);
  // NEW
  log(`💬 Ladygram comments | posts ${cm.post}/${POST_COMMENTS_PER_RUN} (${PRIORITY_LEVEL}+: ${cm.postHigh}) | profiles ${cm.prof}/${PROFILE_COMMENTS_PER_RUN} (${PRIORITY_LEVEL}+: ${cm.profHigh}) | profiles skipped: ours in newest ${WALL_NEWEST} = ${cm.skipNewest}, within ${WALL_HOURS}h = ${cm.skipRecent}, could not check = ${cm.skipUnread}`);
  if (timedOut) log(`⏱️ Ladygram stopped by the time limit (${MAX_RUN_SECONDS}s). The next run carries on.`);
  if (stoppedBy) log(`❌ Ladygram stopped: ${stoppedBy}`);
};
