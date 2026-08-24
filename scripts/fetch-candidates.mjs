#!/usr/bin/env node
/**
 * Stage 1 of the weekly forum curation: gather candidate threads.
 *
 * Why HTML and not RSS:
 *   bitcointalk disabled the RSS endpoint (?action=.xml) due to load.
 *   We scrape the standard board HTML pages instead, which are stable
 *   (the forum runs SMF 1.1 with a custom theme - unchanged for years).
 *
 * Needs no credentials. Writes forum-candidates.json for /curate-forum to
 * read; the model never sees a thread that is still inside its cooldown.
 */

import { writeFile } from "node:fs/promises";
import {
  CANDIDATES_FILE,
  COOLDOWN_HARD_WEEKS,
  COOLDOWN_SOFT_WEEKS,
  TOPIC_TARGET,
  getISOWeek,
  loadRecentlyFeatured,
  log as baseLog,
} from "./lib/forum-util.mjs";

const log = (msg) => baseLog("fetch-candidates", msg);

const BOARDS = [
  { id: 1,  name: "Bitcoin Discussion" },
  { id: 6,  name: "Development & Technical Discussion" },
  { id: 73, name: "Economics" },
  { id: 75, name: "Politics & Society" },
];

const PAGES_PER_BOARD = 2; // board index pages to scrape, 40 threads each
const MAX_CANDIDATES = 120;
const MIN_POOL_AFTER_FILTER = 30; // relax the hard filter below this many candidates
const FETCH_TIMEOUT_MS = 15000;

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
  "AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/120.0.0.0 Safari/537.36";

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#039;/g, "'")
    .replace(/&nbsp;/g, " ");
}

const stripTags = (s) => s.replace(/<[^>]+>/g, "").trim();

function parseBoardHtml(html, boardName) {
  const items = [];
  const spanRegex = /<span id="msg_(\d+)">\s*<a[^>]*href="[^"]*topic=(\d+)\.0[^"]*"[^>]*>([\s\S]*?)<\/a>/g;

  let m;
  while ((m = spanRegex.exec(html)) !== null) {
    const topicId = m[2];
    const title = decodeEntities(stripTags(m[3])).replace(/\s+/g, " ").trim();

    if (!title || title.length < 5) continue;
    if (/^\s*(Sticky|MOVED:|LOCKED:)/i.test(title)) continue;

    items.push({
      title,
      url: `https://bitcointalk.org/index.php?topic=${topicId}.0`,
      topic_id: topicId,
      board: boardName,
      author: "anonymous",
    });
  }

  // Enrich with author from nearby profile link
  return items.map((it) => {
    const anchorIdx = html.indexOf(`topic=${it.topic_id}.0`);
    if (anchorIdx === -1) return it;
    const slice = html.slice(anchorIdx, anchorIdx + 800);
    const profileMatch = slice.match(/<a[^>]*href="[^"]*action=profile;u=\d+[^"]*"[^>]*>([^<]+)<\/a>/);
    if (profileMatch) {
      it.author = decodeEntities(stripTags(profileMatch[1])).trim() || "anonymous";
    }
    return it;
  });
}

async function fetchBoardPage(board, offset) {
  const url = `https://bitcointalk.org/index.php?board=${board.id}.${offset}`;
  log(`Fetching board ${board.id} (${board.name}) offset ${offset}`);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: controller.signal,
      redirect: "follow",
    });
    clearTimeout(timeout);

    if (!res.ok) {
      log(`  -> HTTP ${res.status}, skipping`);
      return [];
    }

    const html = await res.text();
    log(`  -> received ${html.length} bytes`);
    const items = parseBoardHtml(html, board.name);
    log(`  -> parsed ${items.length} threads`);
    return items;
  } catch (err) {
    clearTimeout(timeout);
    log(`  -> fetch error: ${err.message}, skipping`);
    return [];
  }
}

async function fetchBoard(board) {
  // Pages fetched sequentially per board (polite to the server);
  // boards themselves still run in parallel.
  const pages = [];
  for (let p = 0; p < PAGES_PER_BOARD; p++) {
    pages.push(await fetchBoardPage(board, p * 40));
  }
  return pages.flat();
}

function dedupeByTopicId(items) {
  const seen = new Set();
  return items.filter((it) => {
    if (seen.has(it.topic_id)) return false;
    seen.add(it.topic_id);
    return true;
  });
}

(async () => {
  try {
    log("Starting candidate collection (HTML scraping mode)");
    const boardResults = await Promise.all(BOARDS.map(fetchBoard));
    let candidates = dedupeByTopicId(boardResults.flat());
    log(`Collected ${candidates.length} unique candidates across ${BOARDS.length} boards`);

    if (candidates.length < 5) {
      log("Too few candidates (<5). Aborting - likely a parsing or fetch issue.");
      process.exit(2);
    }

    const { hardIds, soft, hardWeeks, softWeeks, previousWeek } = await loadRecentlyFeatured();
    log(`Cooldown: ${hardIds.size} topics hard-excluded (forum-daily + [${hardWeeks.join(", ")}])`);
    log(`Cooldown: ${soft.size} topics from [${softWeeks.join(", ")}] on the soft avoid-list`);

    const fresh = candidates.filter((c) => !hardIds.has(String(c.topic_id)));
    let cooldownRelaxed = false;
    if (fresh.length >= MIN_POOL_AFTER_FILTER) {
      log(`Hard filter: ${candidates.length} -> ${fresh.length} candidates`);
      candidates = fresh;
    } else {
      cooldownRelaxed = true;
      log(`Hard filter RELAXED: only ${fresh.length} fresh candidates (<${MIN_POOL_AFTER_FILTER}), keeping repeats this run`);
    }

    candidates = candidates.slice(0, MAX_CANDIDATES);

    const isoWeek = getISOWeek();
    const payload = {
      iso_week: isoWeek,
      curated_date: new Date().toISOString().slice(0, 10),
      previous_week: previousWeek,
      topic_target: TOPIC_TARGET,
      cooldown: {
        hard_weeks: COOLDOWN_HARD_WEEKS,
        soft_weeks: COOLDOWN_SOFT_WEEKS,
        hard_excluded_count: hardIds.size,
        relaxed: cooldownRelaxed,
        // Ids the digest must not contain. publish-digest.mjs enforces this.
        forbidden_topic_ids: [...hardIds].sort(),
        avoid_unless_developed: [...soft.entries()].map(([id, e]) => ({
          bitcointalk_topic_id: id,
          title_en: e.title,
          featured_weeks: e.weeks,
        })),
      },
      candidates,
    };

    await writeFile(CANDIDATES_FILE, JSON.stringify(payload, null, 2) + "\n");
    log(`ISO week ${isoWeek}: wrote ${candidates.length} candidates to forum-candidates.json`);
  } catch (err) {
    console.error("[fetch-candidates] FATAL:", err.message);
    process.exit(1);
  }
})();
