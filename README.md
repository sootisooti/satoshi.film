# SATOSHi — The Film 🎬

*เราทุกคนถูกขังอยู่ในระบบที่ออกแบบมาเพื่อให้แพ้ — ความจริงรอการตรวจสอบจากทุกคน*
*We are all trapped in a system designed for us to lose — truth waits to be verified.*

This repository contains the source code for the official interactive website of the **SATOSHi** feature film project.

🏆 **Official Selection — Bitcoin FilmFest 2026, Warsaw** — the official teaser screened in the "Changing minds with fiction" block (June 2026). Now raising support for the full feature.

🌐 **Live Site:** <https://sootisooti.github.io/satoshi.film/>

---

## ⬛️ Overview — เกี่ยวกับโปรเจกต์

**SATOSHI (ซาโตชิ)** คือภาพยนตร์ที่เล่าเรื่องครอบครัวสี่รุ่นที่ถูกขังในระบบเงิน fiat และการเดินทางของคนธรรมดาคนหนึ่งที่พยายามพาครอบครัวออกจากวงจรหนี้ด้วย Bitcoin — พิสูจน์ให้รุ่นถัดไปเห็นว่า *future* มีจริง

เว็บไซต์นี้คือ **interactive platform** สำหรับแนะนำโปรเจกต์หนัง, เก็บข้อมูลชุมชน (community research), และรับการสนับสนุนผ่าน Bitcoin Lightning — ออกแบบในสไตล์ **Cypherpunk × Thai Auteur × Satoshi Internet Art** เขียนด้วยโค้ดแบบไร้เฟรมเวิร์ก (zero-dependencies) เพื่อสะท้อนจริยธรรมของ "Don't Trust, Verify"

---

## 🟩 Features — ฟีเจอร์หลัก

### 🎬 Narrative & Content
- **Hero Section** — introduce the film with universal bilingual copy + BFF'26 festival laurel
- **Timeline** — Truth / Past / Present / Future (ความจริง / อดีต / ปัจจุบัน / อนาคต)
- **Halving Timeline** — interactive timeline with user memory fields
- **Cypherpunk Directory** — **80 bundle cards across 14 chapters** — from **The Forethinkers Root** (Austrian economics, 1871) through **Thailand Bitcoiners**
- **Verify Terminal Modal** — interactive AI-powered terminal wired to Anthropic API (`claude-sonnet-4-20250514`)

### 📮 Community Features
- **Forum Section** — weekly-curated bitcointalk.org threads via GitHub Actions + Claude API
  - Archive system with week picker for browsing past curations
  - Editorial voice only (paraphrase — never reproduce forum posts)
- **Community Verify** — user story collection
- **Lightning Support tiers** — Bitcoin Lightning donations
- **Newsletter subscribe** — coming soon

### 🎨 Design & Interaction
- **Bilingual Simultaneous Display** — Thai + English shown together (not toggle)
- **Fonts:** Space Mono + Noto Serif Thai + Sarabun
- **Palette:** `#080806` dark / `#F7931A` Bitcoin orange / `#00FF41` terminal green / `#8BA8C4` cool blue / `#F7F3E8` cream
- **Custom Cursor + Scroll Reveal** + Block Height Counter
- **Easter eggs** — Hal Finney hover, Friedcat modal, World C silence

---

## 🟧 Routes

| Route | Purpose | Status |
|-------|---------|--------|
| `index.html` | Main entry | ✅ Live |
| `dialogue.html` | Screenplay writing feature (บทภาพยนตร์) | ✅ Live |
| `photobook.html` | Poster display page — key-art posters (หนังสือภาพ) | ✅ Live |
| `forum.html` | Standalone forum page — fed by `forum-daily.json` (ชุมชน) | ✅ Live |
| `seedmining/` | SEED — quote miner + freedom vocabulary (was `verifier.html`, old URL redirects) | ✅ Live |
| `support.html` | Feature funding — Lightning tiers + 2.1 BTC on-chain + investor contact | ✅ Live |
| `press.html` | Press kit — logline, synopsis, teaser, key art, festival credit | ✅ Live |

---

## ⚙️ Automation — การทำงานอัตโนมัติ

### `@claude` Mentions
Trigger Claude Code on any issue or PR comment — follows `CLAUDE.md` rules for safe, targeted edits.

Workflow: .github/workflows/claude.yml
Rules:    CLAUDE.md (authoritative source of truth)


### Weekly Forum Curation
- **Schedule:** Every Monday 09:00 Bangkok time (02:00 UTC)
- **Action:** Scrape bitcointalk.org boards (1, 6, 73, 75) → Claude Code curates 21 threads via the `/curate-forum` skill → validate → writes `forum-daily.json` + archive snapshot → opens a PR for owner review
- **Auth:** `CLAUDE_CODE_OAUTH_TOKEN` (Claude subscription, made with `claude setup-token`) — no Anthropic API key
- **Stages:** `scripts/fetch-candidates.mjs` → `/curate-forum` → `scripts/publish-digest.mjs`
- **Validation:** a digest is rejected unless every thread exists in the scraped pool, none is inside its rerun cooldown, there are no duplicates, and Thai fields hold no look-alike glyphs
- **Run it by hand:** `/curate-forum` in Claude Code (locally — bitcointalk is unreachable from Claude Code on the web)
- **Archive:** Each week's snapshot saved as `/forum-archive/YYYY-W##.json`
- **Manifest:** `/forum-archive/index.json` listing available weeks

### Global Error Overlay
All pages include a visible error overlay that surfaces JavaScript errors at the top of the page — enabling mobile-first debugging without DevTools.

---

## 🟪 Tech Stack

- **Single HTML file per route** — no framework, no build step
- **Vanilla JavaScript** inside `<script>` tags
- **CSS** inside `<style>` tags
- **Fonts:** Google Fonts CDN (only external dependency)
- **Hosting:** GitHub Pages (free, serves static files)
- **Weekly curation:** Claude Code GitHub Action, authenticated with a Claude subscription token

---

## 🔨 Local Setup — การรันบนเครื่อง

เนื่องจากเป็นไฟล์ HTML ธรรมดา คุณสามารถรันได้ทันทีโดยไม่ต้องติดตั้งอะไรเพิ่ม:

```bash
# 1. Clone repository
git clone https://github.com/sootisooti/satoshi.film.git
cd satoshi.film

# 2. Open in browser
open index.html          # macOS
xdg-open index.html      # Linux
start index.html         # Windows

หรือใช้ local server:

python3 -m http.server 8000
# then visit http://localhost:8000
```

---

## 📝 Contributing — การมีส่วนร่วม

This project follows a **mobile-first workflow** — most development happens from iPhone/iPad via GitHub web + `@claude` automation.

### For code contributions:

1. Read `CLAUDE.md` first — it encodes all project constraints
2. Open an issue describing what you want to change
3. Comment `@claude` with instructions for targeted edits
4. Review the generated PR before merging

### For content contributions (community verify / forum curation):

- Merge the weekly forum-curation PRs (review on mobile via **Files changed**)
- Submit community stories via the forum section UI
- All contributions honor the "Editorial voice only, paraphrase always" copyright boundary

---

## 🎯 Editorial Principles — หลักการ

- **Anonymous by design** — the protagonist represents anyone 
  trapped in the system, not a specific identity
- **Universal over niche** — accessible to a 25-45 year-old 
  audience who feels economically squeezed, regardless of 
  crypto knowledge
- **Our own voice** — we summarize and curate in our own 
  editorial voice; we link back to original sources


---

## 🟡 Support the Film — สนับสนุนหนัง

⚡ **Lightning Address:** [`satoshifilm@walletofsatoshi.com`](lightning:satoshifilm@walletofsatoshi.com)

Tap or click the address above to open your Lightning wallet directly (works with Wallet of Satoshi, Phoenix, Breez, Blue Wallet, Zeus, Alby, and any LNURL-compatible wallet).

**No Lightning wallet yet?** [Install Wallet of Satoshi](https://www.walletofsatoshi.com) — the simplest way to send Lightning payments.

**More ways to support:** the [support page](https://sootisooti.github.io/satoshi.film/support.html) lists the full funding tiers (SEED → GENESIS) and a 2.1 BTC on-chain address for larger contributions.

Bitcoin co-production inquiries are also accepted on the live site.

### Current supporters:

- 🏛️ **Bitcoin Learning Center Chiang Mai** (first community supporter)

---

## 📜 License
Source code: MIT License
Film content, story, and world bibles: All rights reserved © 2026 SATOSHi Film

Built on iPad with Claude Code. Deployed on GitHub Pages. Funded by sats.
