// NASA Artemis II Photo Downloader
// iOS Scriptable Script
//
// HOW TO USE:
//   1. Copy this file into the Scriptable app on your iPhone/iPad.
//   2. Run it — on the first run it downloads every available NASA
//      Artemis II photo at the highest resolution NASA publishes.
//   3. Every subsequent run fetches only photos that are new since
//      the last run; already-downloaded photos are never re-fetched.
//
// ALBUM:
//   Photos are saved to your Camera Roll.
//   • First run: open the Photos app, tap the + button in the Albums
//     tab, name the album "Artemis II", then add all the recently
//     saved photos to it.
//   • Subsequent runs: new photos land in Recents — add them to the
//     same album the same way.
//
// TRACKING:
//   A JSON file named "artemis2_photo_tracking.json" is stored in
//   your Scriptable iCloud folder to remember what has been downloaded.
//   Do not delete it or you will re-download everything.

"use strict";

// ─── Configuration ────────────────────────────────────────────────────────────

const CFG = {
  // NASA Images and Video Library search term
  searchQuery:      "Artemis II",

  // iCloud file used to persist download history
  trackingFileName: "artemis2_photo_tracking.json",

  // NASA public API (no key required)
  apiBase:          "https://images-api.nasa.gov",

  // Results per API page (max allowed is 100)
  pageSize:         100,

  // Network timeouts
  apiTimeout:       20,   // seconds — for metadata / asset-list calls
  imgTimeout:       180,  // seconds — originals can be very large files

  // Save tracking progress every N completions so a crash loses little
  checkpointEvery:  10,

  // Image-quality preference order (tried left-to-right against href)
  // Only falls through to the next pattern when no asset matches.
  qualityPatterns:  ["~orig.", "~large.", "~medium.", ".tif", ".jpg", ".jpeg", ".png", ".gif"],
};

// ─── Tracking ─────────────────────────────────────────────────────────────────

const fm    = FileManager.iCloud();
const TPATH = fm.joinPath(fm.documentsDirectory(), CFG.trackingFileName);

function loadTracking() {
  try {
    if (fm.fileExists(TPATH)) {
      fm.downloadFileFromiCloud(TPATH);
      return JSON.parse(fm.readString(TPATH));
    }
  } catch (_) {}
  return { downloaded: {}, lastRun: null, totalSeen: 0 };
}

function saveTracking(t) {
  try {
    fm.writeString(TPATH, JSON.stringify(t, null, 2));
  } catch (e) {
    console.error("Tracking save failed: " + e);
  }
}

// ─── NASA Image Library API ───────────────────────────────────────────────────

async function apiGet(url, timeout) {
  const req = new Request(url);
  req.timeoutInterval = timeout ?? CFG.apiTimeout;
  return req.loadJSON();
}

// Returns every photo entry NASA has for the search query.
async function collectAllPhotos() {
  const photos  = [];
  let page      = 1;
  let ceiling   = null;

  while (true) {
    const url = `${CFG.apiBase}/search`
      + `?q=${encodeURIComponent(CFG.searchQuery)}`
      + `&media_type=image`
      + `&page=${page}`
      + `&page_size=${CFG.pageSize}`;

    const resp  = await apiGet(url);
    const col   = resp?.collection;
    const items = col?.items ?? [];

    if (ceiling === null) {
      ceiling = col?.metadata?.total_hits ?? 0;
    }
    if (!items.length) break;

    for (const item of items) {
      const d = item.data?.[0];
      if (!d?.nasa_id) continue;

      // Thumbnail/preview link — used only as a last resort fallback
      const preview = item.links?.find(l => l.rel === "preview");

      photos.push({
        id:         d.nasa_id,
        title:      d.title ?? d.nasa_id,
        date:       d.date_created ?? "",
        previewUrl: preview?.href ?? null,
      });
    }

    if (items.length < CFG.pageSize || photos.length >= ceiling) break;
    page++;
  }

  return photos;
}

// Fetches the asset manifest for a NASA ID and returns the URL of the
// highest-resolution image available. Only falls back to the thumbnail
// preview when the asset manifest cannot be fetched or contains no images.
async function bestImageUrl(nasaId, previewFallback) {
  try {
    const resp  = await apiGet(`${CFG.apiBase}/asset/${nasaId}`);
    const items = resp?.collection?.items ?? [];

    for (const pattern of CFG.qualityPatterns) {
      const hit = items.find(i =>
        i.href?.toLowerCase().includes(pattern.toLowerCase())
      );
      if (hit) return hit.href;
    }

    // Asset manifest had items but none matched any known image pattern —
    // still prefer any href over the tiny thumbnail preview.
    if (items.length > 0 && items[0].href) return items[0].href;
  } catch (e) {
    console.log(`Asset lookup failed for ${nasaId}: ${e}`);
  }

  // Last resort: the small JPEG preview embedded in the search result.
  return previewFallback;
}

// ─── Download & Save ──────────────────────────────────────────────────────────

async function downloadAndSave(url) {
  const req = new Request(url);
  req.timeoutInterval = CFG.imgTimeout;
  const data  = await req.load();
  const image = Image.fromData(data);
  if (!image) throw new Error("Image.fromData returned null — bad data from " + url);
  Photos.save(image);
}

// ─── Alerts ───────────────────────────────────────────────────────────────────

async function ask(title, body, ok = "OK", cancel = null) {
  const a   = new Alert();
  a.title   = title;
  a.message = body;
  a.addAction(ok);
  if (cancel) a.addCancelAction(cancel);
  return (await a.present()) === 0;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  // Prompt for photo library permission before doing anything else.
  await Photos.requestAuthorization();

  const tracking  = loadTracking();
  const prevCount = Object.keys(tracking.downloaded).length;
  const firstRun  = prevCount === 0;

  // ── Welcome / status screen ────────────────────────────────────────────────
  const go = await ask(
    "NASA Artemis II Downloader",
    firstRun
      ? "Welcome!\n\nThis script will download every NASA Artemis II photo at the highest resolution NASA publishes.\n\nThe first run may take a while. Keep the screen awake and Scriptable open."
      : `Last run: ${tracking.lastRun ? new Date(tracking.lastRun).toLocaleDateString() : "—"}\nAlready downloaded: ${prevCount.toLocaleString()} photos\n\nChecking NASA for new photos…`,
    "Start", "Cancel"
  );
  if (!go) return;

  // ── Fetch full catalog ─────────────────────────────────────────────────────
  console.log("Fetching NASA Artemis II photo catalog…");
  let allPhotos;
  try {
    allPhotos = await collectAllPhotos();
  } catch (e) {
    await ask("Network Error", "Could not reach the NASA API. Check your internet connection and try again.\n\n" + e.message);
    return;
  }

  tracking.totalSeen = allPhotos.length;
  const queue = allPhotos.filter(p => !tracking.downloaded[p.id]);

  if (!queue.length) {
    await ask(
      "Already Up to Date",
      `All ${allPhotos.length.toLocaleString()} NASA Artemis II photos have been downloaded. Nothing new to fetch.`
    );
    return;
  }

  // ── Confirm download ───────────────────────────────────────────────────────
  const proceed = await ask(
    "Ready to Download",
    `${queue.length.toLocaleString()} new photo${queue.length === 1 ? "" : "s"} found\n`
    + `${allPhotos.length.toLocaleString()} total in the NASA catalog\n\n`
    + `Only the highest-resolution version of each photo will be downloaded.\n\n`
    + `Keep Scriptable open — downloads run in this window.`,
    "Download All", "Cancel"
  );
  if (!proceed) return;

  // ── Download loop ──────────────────────────────────────────────────────────
  let saved = 0, failed = 0;
  const t0  = Date.now();

  for (let i = 0; i < queue.length; i++) {
    const photo = queue[i];

    // Console progress (visible in Scriptable's log panel)
    if (i % 5 === 0) {
      console.log(`[${i + 1}/${queue.length}] saved=${saved} failed=${failed} — ${photo.title}`);
    }

    try {
      // Resolve the highest-resolution asset URL for this NASA ID.
      const url = await bestImageUrl(photo.id, photo.previewUrl);
      if (!url) throw new Error("No image URL resolved");

      await downloadAndSave(url);

      tracking.downloaded[photo.id] = {
        title:   photo.title,
        date:    photo.date,
        savedAt: new Date().toISOString(),
        url:     url,
      };
      saved++;
    } catch (e) {
      failed++;
      console.error(`FAIL ${photo.id}: ${e}`);
    }

    // Persist tracking periodically so a crash or time-out loses little work.
    if ((saved + failed) % CFG.checkpointEvery === 0) {
      tracking.lastRun = new Date().toISOString();
      saveTracking(tracking);
    }
  }

  // Final tracking flush
  tracking.lastRun = new Date().toISOString();
  saveTracking(tracking);

  // ── Completion notification ────────────────────────────────────────────────
  const elapsed = Math.round((Date.now() - t0) / 1000);
  const mm      = String(Math.floor(elapsed / 60)).padStart(2, "0");
  const ss      = String(elapsed % 60).padStart(2, "0");

  const note   = new Notification();
  note.title   = "Artemis II Download Complete";
  note.body    = `Saved ${saved} photo${saved === 1 ? "" : "s"} in ${mm}:${ss}`
    + (failed ? ` · ${failed} failed` : "");
  note.schedule();

  const albumTip = firstRun
    ? "\n\n— NEXT STEP —\nOpen the Photos app → Albums tab → tap + → name it \"Artemis II\" → add all recently saved photos to it."
    : "\n\nNew photos are in your Recents — add them to your existing Artemis II album.";

  await ask(
    "Download Complete",
    `Saved:  ${saved.toLocaleString()} photo${saved === 1 ? "" : "s"}\n`
    + (failed ? `Failed: ${failed.toLocaleString()}\n` : "")
    + `Time:   ${mm}:${ss}\n`
    + `Total:  ${allPhotos.length.toLocaleString()} in NASA catalog`
    + albumTip
  );
}

// Top-level error boundary — surfaces any unhandled rejection as an alert.
main().catch(async e => {
  console.error("Fatal error: " + e);
  const a   = new Alert();
  a.title   = "Script Error";
  a.message = String(e);
  a.addAction("OK");
  await a.present();
});
