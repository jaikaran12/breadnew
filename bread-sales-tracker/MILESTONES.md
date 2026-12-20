# Milestones — versions you can go back to

Each line is a finished, tested version that is safe to put back online. Newer versions only add to the
database (new tables and columns), so an older version keeps working on today's data and simply ignores
what it does not know; bills made in between are kept.

| Date | Version (commit code) | What it has |
|---|---|---|
| 15 Nov 2026 | `2f48d829d7dae8bab876db95738e1f45c18fb57a` | Bills with shop discounts, expired returns taken off the bill (net amount), Tally bulk-upload Excel, shop pincode and GSTIN, Tally export. **Before route planning.** |
| 15 Nov 2026 | `f69259870f2bf4424b273496dd09bac64e34b7d3` | Everything above, plus route planning: shop locations on a map, routes for each driver, today's route step by step with Google Maps directions on the phone, a GPS check of every bill and “no bill” against the allowed distance, and the Route check page. |
| 20 Dec 2026 | `e876ee8e261082b34b4c523c2dc43f101049c8e6` | Everything above, plus: Tally narration left blank, the bills CSV ends with Voucher Type / Top CR/DR / Bottom CR/DR, and the shop import also fills in locations. **Before production and stock tracking (kitchen app).** |
| 20 Dec 2026 | `1a603cd2efadb3b949e7f5bd0071201b6720fc0a` | Everything above, plus production and stock tracking: the **Bread Kitchen** app for chefs (production, give to drivers, take back, damaged, repackaged; works offline), each driver's stock after billing (**My stock** in the driver app), and the **Production & stock** and **Kitchen staff** pages on the website. Only the owner can change or delete stock entries. |

## How to put a milestone back online

1. GitHub → **Actions** → **Bread Sales** → **Run workflow** (on the right).
2. Paste the milestone's **full commit code** from the table into **“To go back to an earlier version”**.
3. **Run workflow.** About 2 minutes later that version is online (website, driver app and server). The
   Android app needs nothing: it opens the website. No new app is published for a rollback.

To return to the newest version: run the workflow again with the box empty (or push a new change).

Going back to the version from before route planning keeps the routes, shop locations and visits in the
database (that version just does not show them); they are back when you return to a newer version. One
limit: that older version cannot **restore a backup** once routes or visits exist (it stops with an error
and changes nothing), so restore backups from the newest version.

Going back to the version from before production and stock tracking (`e876ee8…`) works the same way: chefs and
stock entries stay in the database and are back when you return to a newer version. While the older version
is online there is no kitchen app (the Bread Kitchen app opens the owner's login page instead, so chefs should
note their entries on paper and add them after you return), drivers do not see **My stock**, and that version
cannot **restore a backup** once stock entries exist.

## Only if the data must go back too (rare)

Every deploy writes a **database restore point** at the top of its run summary (“Database restore point
before this deploy: …”) — the database just before that version changed it. In `bread-sales-tracker/server`
with `CLOUDFLARE_API_TOKEN` set: `npx wrangler d1 time-travel restore bread-sales --bookmark=<restore point>`.
Cloudflare keeps restore points for several days only, and going back removes everything recorded after that
moment (bills included) — download a backup first (website → Settings → Download backup now).
