/**
 * Shared helpers for the forum curation pipeline.
 *
 * The pipeline is three stages, and only the middle one needs a model:
 *
 *   1. fetch-candidates.mjs  scrape bitcointalk, apply the rerun cooldown
 *                           -> forum-candidates.json          (no credentials)
 *   2. /curate-forum        Claude Code turns candidates into a digest
 *                           -> forum-next.json
 *   3. publish-digest.mjs    validate, rotate the archive, publish
 *                           -> forum-daily.json + forum-archive/
 *
 * Stages 1 and 3 are deterministic on purpose: every rule that can be checked
 * by code is checked by code, so stage 2 only has to do the editorial work.
 */

import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

export const repoRoot = resolve(__dirname, "..", "..");
export const archiveDir = resolve(repoRoot, "forum-archive");
export const manifestPath = resolve(archiveDir, "index.json");

export const DAILY_FILE = resolve(repoRoot, "forum-daily.json");
export const CANDIDATES_FILE = resolve(repoRoot, "forum-candidates.json");
export const NEXT_FILE = resolve(repoRoot, "forum-next.json");

export const TOPIC_TARGET = 21;

/** Threads featured this recently never reach the model at all. */
export const COOLDOWN_HARD_WEEKS = 4;
/** Older weeks the model is asked to avoid, and may override twice with a reason. */
export const COOLDOWN_SOFT_WEEKS = 8;

export function log(tag, msg) {
  console.log(`[${tag} ${new Date().toISOString()}] ${msg}`);
}

export async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf-8"));
  } catch {
    return null;
  }
}

/**
 * ISO week (YYYY-W##). Weeks start Monday; week 1 holds the first Thursday.
 */
export function getISOWeek(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

/**
 * Threads featured in recent digests.
 *
 * Hard exclusion covers forum-daily.json plus the last COOLDOWN_HARD_WEEKS
 * archive weeks. Only the older tail becomes a soft avoid-list.
 *
 * Archive weeks used to be soft-only and the model routinely ignored the
 * limit: 2026-W23 and 2026-W24 shipped eight identical threads. A thread the
 * reader saw last month is a rerun no matter how good the reason.
 */
export async function loadRecentlyFeatured() {
  const hardIds = new Set();

  const daily = await readJson(DAILY_FILE);
  for (const t of daily?.topics || []) {
    if (t.bitcointalk_topic_id) hardIds.add(String(t.bitcointalk_topic_id));
  }

  const manifest = await readJson(manifestPath);
  const archiveWeeks = (manifest?.weeks || [])
    .map((w) => w.iso_week)
    .sort()
    .reverse();
  const hardWeeks = archiveWeeks.slice(0, COOLDOWN_HARD_WEEKS);
  const softWeeks = archiveWeeks.slice(COOLDOWN_HARD_WEEKS, COOLDOWN_SOFT_WEEKS);

  for (const wk of hardWeeks) {
    const data = await readJson(resolve(archiveDir, `${wk}.json`));
    for (const t of data?.topics || []) {
      const id = String(t.bitcointalk_topic_id || "");
      if (id) hardIds.add(id);
    }
  }

  const soft = new Map(); // topic_id -> { title, weeks }
  for (const wk of softWeeks) {
    const data = await readJson(resolve(archiveDir, `${wk}.json`));
    for (const t of data?.topics || []) {
      const id = String(t.bitcointalk_topic_id || "");
      if (!id || hardIds.has(id)) continue;
      const entry = soft.get(id) || { title: t.title_en || "", weeks: [] };
      entry.weeks.push(wk);
      soft.set(id, entry);
    }
  }

  return { hardIds, soft, hardWeeks, softWeeks, previousWeek: daily?.iso_week || null };
}
