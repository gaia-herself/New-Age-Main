// ================================================================
// 📸 LG.js : Ladygram (like, comment, follow, profile visits), International account only
// ================================================================
// Same logic as the console snippet, rewritten for the repos (Playwright).
// Runs on every normal run (every 30 minutes). Only the International main account does anything.
// NEW rule: when the number of ladies you follow reaches FOLLOW_CAP (2000), UNFOLLOW_RANDOM_AT_CAP (500)
// random ladies from your following list are unfollowed, then the run carries on.
// ================================================================

module.exports = async function runLG(page) {

  // ╔══════════════════════════════════════════════════════════════╗
  // ║  ALL SETTINGS ARE IN THIS ONE BLOCK. EDIT ONLY HERE.         ║
  // ╚══════════════════════════════════════════════════════════════╝

  // ---------- 1) MAIN SWITCHES ----------
  const LIKE     = true;   // Like posts you haven't liked yet. Never unlikes anything.
  const COMMENT  = true;   // Comment on posts just liked. Needs LIKE = true.
  const FOLLOW   = true;   // Follow authors you don't follow yet. After each NEW follow, her older posts are liked too.
  const UNFOLLOW = false;  // Unfollow ladies by the rules in section 4. Can't be on together with FOLLOW.

  // ---------- 2) LIMITS AND SPEED ----------
  const MAX_POSTS   = 200;   // Feed posts to LOOK at per run.
  const MAX_LIKES   = 200;   // Stop liking FEED posts after this many (profile likes are not counted).
  const MAX_FOLLOWS = 200;   // Stop following after this many per run.
  const FOLLOW_CAP  = 2000;  // When you follow this many ladies, the random clean-up below happens.
  const UNFOLLOW_RANDOM_AT_CAP = 500; // NEW: how many random ladies to unfollow when FOLLOW_CAP is reached. 0 = off.
  const FEED_BATCH  = 5;     // Posts per feed request.
  const PROFILE_POSTS_PER_LADY = 20; // After a new follow, like up to this many of her newest posts. 0 = off.
  const COMMENT_RETRY_MS = 60000;    // After a comment rate-limit refusal, comments pause this long.

  // ---------- 3) FOLLOW RULES ----------
  const MIN_FOLLOW_LEVEL = 0;  // Never follow ladies below this level. 0 = rule off.

  // ---------- 4) UNFOLLOW RULES (only when UNFOLLOW = true) ----------
  const UNFOLLOW_SERVERS = [];     // e.g. ['pl','bg']. Empty = all servers.
  const UNFOLLOW_BELOW_LEVEL = 0;  // 0 = off
  const UNFOLLOW_ABOVE_LEVEL = 0;  // 0 = off
  // Server tags: int bg hu gr ro cz sk hr de it es ru br tr pl lfr (il, ar, lt assumed)

  // ---------- 5) PEOPLE TO NEVER TOUCH ----------
  const SKIP_IDS = [816, 2838, 3921, 355, 10737, 6767, 6765, 102, 906];   // Ladygram ids
  const SKIP_LADIES = ['pl:472989', 'pl:231'];                            // 'server:ladyId'

  // ---------- 6) COMMENT LIST ----------
  const COMMENTS = [
    'so pretty', '✨ love this', 'gorgeous!!', 'such a lovely look 💕💕', 'Love the style', 'beautiful 🌸✨',
    'amazing style!', '😍 wow', 'looking good!!', 'love this one 💖', 'nice pic', 'lovely 🌷',
    'such a nice vibe...', 'you look great ✨💕', 'Great pic!', '💫 perfect', 'Very nice',
    'such a good look 👌', 'wonderful!!', 'looks amazing 😍😍', 'love it', 'fab ✨', 'so good!!',
    'love the vibe 💗', 'nice, love it', 'okay wow', '💖 so good, love it',
    '😍😍', '👏👏', '💖💖', '✨✨', '🌸🌸', '💕💕', '🌟🌟', '💗💗', '🙌🙌', '🤩🤩',
    '💫💫', '🌷🌷', '😍💖', '✨💖', '💫✨', '🌸✨', '👏✨', '💕✨', '😍✨', '🌟💫',
    '💖💕', '🌷💖', '🌹✨', '👌💖', '🙌✨', '🤍✨', '💜✨', '👑✨', '💞💫', '🤩✨',
    '💕💕💕', '✨✨✨', '😍😍😍', '👏👏👏', '💖💖💖', '🌸🌸🌸', '🌟🌟🌟', '💫💫💫',
    '✨💖✨', '💖✨💖', '😍💕😍', '🌸💖🌸', '🌟✨🌟', '💕✨💕', '👏💖👏', '🌷✨🌷',
    '💫💖💫', '🙌💕🙌', '🤩✨🤩', '🌹💖🌹',
    '💖💖✨✨', '✨💫✨💫', '😍💕😍💕', '🌸✨🌸✨', '👏👏✨✨', '🌟💖🌟💖', '💕💫💕💫', '🌷🌸🌷🌸',
    '✨🌟💫', '💖🌸✨', '😍👏💖', '🌟🌷💕', '💫🌸💗', '✨😍✨', '👌✨💖',
  ];

  // ╔══════════════════════════════════════════════════════════════╗
  // ║  DO NOT EDIT BELOW THIS LINE                                 ║
  // ╚══════════════════════════════════════════════════════════════╝

  const DEFAULT_BASE = 'https://v3.g.ladypopular.com';
  const BASE = process.env.LP_BASE || DEFAULT_BASE;
  const GRAM_URL = 'https://ladygram.v3.g.ladypopular.com/graphql';
  const MAIN_LADY_ID = String(process.env.MAIN_LADY_ID || '8884227');

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // GitHub hides square brackets in logs, so swap them for round ones
  const safe = s => String(s).replace(/\[/g, '(').replace(/\]/g, ')');
  const log = (...a) => console.log(...a.map(x => (typeof x === 'string' ? safe(x) : x)));

  // ---- only the International main account runs this ----
  if (BASE !== DEFAULT_BASE) { log('📸 Ladygram: not the International server. Skipping.'); return; }
  if (FOLLOW && UNFOLLOW) { log('❌ Ladygram: FOLLOW and UNFOLLOW are both on. Nothing done.'); return; }
  if (!LIKE && !FOLLOW && !UNFOLLOW) { log('ℹ️ Ladygram: everything is switched off.'); return; }

  const stats = { scanned: 0, liked: 0, commented: 0, followed: 0, unfollowed: 0, keptUnfollow: 0, purged: 0, purges: 0,
    skippedLiked: 0, skippedList: 0, skippedBlocked: 0, skippedLowLevel: 0, commentRefused: 0, commentSkippedWaiting: 0,
    profileVisits: 0, profileLiked: 0, profileCommented: 0, profileAlreadyLiked: 0 };
  const skipSet = new Set(SKIP_IDS.map(Number));
  const skipLadySet = new Set(SKIP_LADIES.map(String));
  const unfollowServerSet = new Set(UNFOLLOW_SERVERS.map(s => String(s).toLowerCase()));
  let commentBlockedUntil = 0;
  let lastComment = -1;
  let profileVisitsOff = false;
  const t0 = Date.now();

  try {

    await page.goto(`${BASE}/guild.php`, { waitUntil: 'domcontentloaded', timeout: 60000 });

    const ladyId = await page.evaluate(() => (typeof LADY_ID !== 'undefined' ? String(LADY_ID) : null));
    if (ladyId !== MAIN_LADY_ID) { log(`📸 Ladygram: this is not the International main account (Lady ID ${ladyId}). Skipping.`); return; }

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

    // one request at a time, 60 s limit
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
    const Q_PROFILE = 'query GetProfile($id: Int!) { userById(id: $id) { id countFollowing } }';
    const Q_FOLLOWING = 'query GetFollowing($id: Int!, $first: Int!, $page: Int!) { userById(id: $id) { id following(first: $first, page: $page) { paginatorInfo { hasMorePages } data { id lady_name lady_level game_id } } } }';
    const Q_FEED = 'query GetDiscoveryFeed($count: Int, $cacheIndex: Int) { me { id feedDiscovery(count: $count, cacheIndex: $cacheIndex) { id type content { ... on Post { id user { id game_id lady_id lady_name lady_level isFollowedByMe isBlocked } contents { type body } myReactions { id type } } } } } }';
    const Q_PROFILE_POSTS = 'query GetProfilePosts($id: Int!, $page: Int!, $first: Int!) { userById(id: $id) { id posts(page: $page, first: $first) { data { id myReactions { id type } contents(types: [1, 2]) { id type body } } } } }';
    const Q_LIKE = 'mutation LikePost($id: Int!) { likePost(id: $id) { reactions_count myReactions { id type } } }';
    const Q_COMMENT = 'mutation CommentPost($id: Int!, $text: String) { commentPost(id: $id, text: $text) { id body } }';
    const Q_FOLLOW = 'mutation FollowUser($id: Int!) { followUser(id: $id) { id } }';
    const Q_UNFOLLOW = 'mutation UnFollowUser($id: Int!) { unFollowUser(id: $id) { id } }';

    const getFollowingCount = async () => {
      const d = await gql('GetProfile', Q_PROFILE, { id: myId });
      return Number(d.userById.countFollowing);
    };

    async function readFollowingList() {
      const list = [];
      for (let p = 1; p <= 300; p++) {
        const d = await gql('GetFollowing', Q_FOLLOWING, { id: myId, first: 15, page: p });
        const f = d.userById.following;
        f.data.forEach(u => list.push(u));
        if (!f.paginatorInfo.hasMorePages) break;
        await sleep(200);
      }
      return list;
    }

    async function unfollowOne(u) {
      const d = await gql('UnFollowUser', Q_UNFOLLOW, { id: Number(u.id) });
      if (!d.unFollowUser || Number(d.unFollowUser.id) !== Number(u.id)) throw new Error('Unfollow reply was not as expected for ' + u.lady_name);
    }

    // NEW: at FOLLOW_CAP, unfollow UNFOLLOW_RANDOM_AT_CAP random ladies from your following list
    async function randomPurge() {
      const list = await readFollowingList();
      const n = Math.min(UNFOLLOW_RANDOM_AT_CAP, list.length);
      for (let i = list.length - 1; i > 0; i--) {            // shuffle
        const j = Math.floor(Math.random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
      log(`🧹 You follow ${list.length} ladies (limit ${FOLLOW_CAP}). Unfollowing ${n} at random to make room.`);
      let done = 0;
      for (const u of list.slice(0, n)) {
        await unfollowOne(u);
        done++; stats.purged++; stats.unfollowed++;
      }
      stats.purges++;
      const now = await getFollowingCount();
      log(`🧹 Random clean-up done: ${done} unfollowed. You follow ${now} now.`);
      return now;
    }

    // shared comment step. Returns true if a comment was posted.
    async function tryComment(postId, info) {
      if (!COMMENT) return false;
      if (Date.now() < commentBlockedUntil) { stats.commentSkippedWaiting++; return false; }
      if (commentBlockedUntil > 0) {
        log(`⏱️ ${Math.round(COMMENT_RETRY_MS / 1000)}s have passed. Trying a comment again on post ${postId}.`);
        commentBlockedUntil = 0;
      }
      let k;
      do { k = Math.floor(Math.random() * COMMENTS.length); } while (COMMENTS.length > 1 && k === lastComment);
      lastComment = k;
      try {
        const cd = await gql('CommentPost', Q_COMMENT, { id: Number(postId), text: COMMENTS[k] });
        if (!cd.commentPost || !cd.commentPost.id) throw new Error('Comment on post ' + postId + ' did not go through.');
        stats.commented++;
        log(`💬 Commented "${COMMENTS[k]}" on post ${postId} (${info.owner}, ${info.server}, level ${info.level})`);
        return true;
      } catch (e) {
        if (String(e.message).includes('rate_limit')) {
          commentBlockedUntil = Date.now() + COMMENT_RETRY_MS;
          stats.commentRefused++;
          log(`⚠️ The game refused a comment (rate limit). Comments paused for ${Math.round(COMMENT_RETRY_MS / 1000)}s. Likes and follows continue.`);
          return false;
        }
        throw e;
      }
    }

    // right after a new follow: like (and comment on) her newest posts that you haven't liked yet
    async function visitProfilePosts(u, info) {
      if (!LIKE || profileVisitsOff || PROFILE_POSTS_PER_LADY <= 0) return;
      let posts;
      try {
        const d = await gql('GetProfilePosts', Q_PROFILE_POSTS, { id: Number(u.id), page: 1, first: PROFILE_POSTS_PER_LADY });
        posts = (d.userById && d.userById.posts && d.userById.posts.data) || [];
      } catch (e) {
        profileVisitsOff = true;
        log(`⚠️ Could not read ${u.lady_name}'s posts (${String(e.message).slice(0, 160)}). Profile visits are off for the rest of this run.`);
        return;
      }
      posts = posts.slice(0, PROFILE_POSTS_PER_LADY);
      stats.profileVisits++;
      log(`👀 Visiting ${u.lady_name}'s profile: ${posts.length} post(s) read`);
      for (const p of posts) {
        if (!p || !p.id || !Array.isArray(p.myReactions)) continue;   // unknown like state: never touch it
        if (p.myReactions.length > 0) { stats.profileAlreadyLiked++; continue; }
        const ld = await gql('LikePost', Q_LIKE, { id: Number(p.id) });
        const ok = ld.likePost && ld.likePost.myReactions && ld.likePost.myReactions.length > 0;
        if (!ok) throw new Error('Like on profile post ' + p.id + ' did not register. Stopping so nothing gets toggled.');
        stats.profileLiked++;
        log(`   ❤️ Liked older post ${p.id} by ${u.lady_name}`);
        if (await tryComment(p.id, info)) stats.profileCommented++;
      }
    }

    let followingCount = await getFollowingCount();
    log(`📸 Ladygram id ${myId} | following ${followingCount}`);

    // ---------- UNFOLLOW (by server / level rules) ----------
    if (UNFOLLOW) {
      const list = await readFollowingList();
      const levelRuleOn = UNFOLLOW_BELOW_LEVEL > 0 || UNFOLLOW_ABOVE_LEVEL > 0;
      const matches = u => {
        if (unfollowServerSet.size > 0 && !unfollowServerSet.has(String(u.game_id || '').toLowerCase())) return false;
        if (levelRuleOn) {
          const lvl = Number(u.lady_level);
          const below = UNFOLLOW_BELOW_LEVEL > 0 && lvl < UNFOLLOW_BELOW_LEVEL;
          const above = UNFOLLOW_ABOVE_LEVEL > 0 && lvl > UNFOLLOW_ABOVE_LEVEL;
          if (!(below || above)) return false;
        }
        return true;
      };
      const toUnfollow = list.filter(matches);
      stats.keptUnfollow = list.length - toUnfollow.length;
      log(`🧹 You follow ${list.length}. ${toUnfollow.length} match the unfollow rules, ${stats.keptUnfollow} are kept.`);
      for (const u of toUnfollow) {
        await unfollowOne(u);
        stats.unfollowed++; followingCount--;
        log(`➖ Unfollowed ${u.lady_name} (${u.game_id}, level ${u.lady_level}) (${stats.unfollowed}/${toUnfollow.length})`);
      }
    }

    // ---------- FEED: LIKE (+ COMMENT), FOLLOW (+ profile visit) ----------
    if (LIKE || FOLLOW) {
      const seen = new Set();
      const followedNow = new Set();
      let cacheIndex = 1, emptyBatches = 0, finished = false;

      while (!finished && stats.scanned < MAX_POSTS) {
        const d = await gql('GetDiscoveryFeed', Q_FEED, { count: FEED_BATCH, cacheIndex });
        const items = (d.me && d.me.feedDiscovery) || [];
        if (!items.length) { log('ℹ️ The feed returned nothing more.'); break; }

        let fresh = 0;
        for (const it of items) {
          const c = it && it.content;
          if (!c || !c.id || !Array.isArray(c.myReactions) || !c.user) continue;   // not a post
          if (seen.has(c.id)) continue;
          seen.add(c.id); fresh++; stats.scanned++;

          const u = c.user;
          const mine = Number(u.id) === myId;
          const who = `${u.lady_name} (${u.game_id})`;
          const info = { owner: u.lady_name, server: u.game_id, level: u.lady_level, ladyId: u.lady_id };

          if (skipSet.has(Number(u.id)) || skipLadySet.has(`${u.game_id}:${u.lady_id}`)) {
            stats.skippedList++;
            if (stats.scanned >= MAX_POSTS) break;
            continue;
          }
          if (u.isBlocked) {
            stats.skippedBlocked++;
            if (stats.scanned >= MAX_POSTS) break;
            continue;
          }

          // like
          if (LIKE && !mine && stats.liked < MAX_LIKES) {
            if (c.myReactions.length > 0) {
              stats.skippedLiked++;
            } else {
              const ld = await gql('LikePost', Q_LIKE, { id: Number(c.id) });
              const ok = ld.likePost && ld.likePost.myReactions && ld.likePost.myReactions.length > 0;
              if (!ok) throw new Error('Like on post ' + c.id + ' did not register. Stopping so nothing gets toggled.');
              stats.liked++;
              log(`❤️ Liked post ${c.id} by ${who} (${stats.liked}/${MAX_LIKES})`);
              await tryComment(c.id, info);
            }
          }

          // follow (+ NEW random clean-up when the cap is reached), then visit her profile
          if (FOLLOW && !mine && !u.isFollowedByMe && !followedNow.has(u.id) && stats.followed < MAX_FOLLOWS) {
            if (Number(u.lady_level) < MIN_FOLLOW_LEVEL) {
              stats.skippedLowLevel++;
            } else {
              if (followingCount >= FOLLOW_CAP && UNFOLLOW_RANDOM_AT_CAP > 0) {
                followingCount = await randomPurge();
              }
              if (followingCount >= FOLLOW_CAP) {
                log('⏹️ Still at the follow limit after the clean-up. Not following more this run.');
              } else {
                const fd = await gql('FollowUser', Q_FOLLOW, { id: Number(u.id) });
                if (!fd.followUser || Number(fd.followUser.id) !== Number(u.id)) throw new Error('Follow reply was not as expected for ' + u.lady_name);
                followedNow.add(u.id);
                stats.followed++;
                followingCount++;
                log(`➕ Followed ${who}, level ${u.lady_level} (${stats.followed}/${MAX_FOLLOWS}, following ${followingCount})`);
                await visitProfilePosts(u, info);
              }
            }
          }

          const likesDone = !LIKE || stats.liked >= MAX_LIKES;
          const followsDone = !FOLLOW || stats.followed >= MAX_FOLLOWS;
          if (likesDone && followsDone) { finished = true; break; }
          if (stats.scanned >= MAX_POSTS) break;
        }

        emptyBatches = fresh === 0 ? emptyBatches + 1 : 0;
        if (emptyBatches >= 3) { log('ℹ️ The feed keeps repeating posts already seen. Stopping.'); break; }
        cacheIndex++;
      }
    }

  } catch (e) {
    log('❌ Ladygram stopped: ' + e.message);
  }

  const secs = Math.round((Date.now() - t0) / 1000);
  log(`📸 Ladygram summary | ${secs}s | looked at ${stats.scanned} | liked ${stats.liked} | commented ${stats.commented} | followed ${stats.followed} | unfollowed ${stats.unfollowed}`);
  log(`   already liked ${stats.skippedLiked} | skip list ${stats.skippedList} | blocked ${stats.skippedBlocked} | not followed (level) ${stats.skippedLowLevel}`);
  log(`   profile visits ${stats.profileVisits} | older posts liked ${stats.profileLiked} (commented ${stats.profileCommented}) | already liked ${stats.profileAlreadyLiked}`);
  log(`   random clean-ups ${stats.purges} (${stats.purged} unfollowed) | comments refused ${stats.commentRefused} | left without comment while paused ${stats.commentSkippedWaiting}`);
};
