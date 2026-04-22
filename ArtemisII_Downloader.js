// NASA Artemis II Photo Downloader — iOS Scriptable
//
// FIRST RUN: Downloads every NASA Artemis II photo at the highest resolution
//            available. Then create an "Artemis II" album in the Photos app
//            and move the new photos into it.
//
// LATER RUNS: Only downloads photos that are new since the last run.
//
// TRACKING: A file "artemis2_photo_tracking.json" is saved to your Scriptable
//           iCloud folder. Do not delete it or everything re-downloads.

// ---- Config -----------------------------------------------------------------

var CFG = {
  searchQuery:     "Artemis II",
  trackingFile:    "artemis2_photo_tracking.json",
  apiBase:         "https://images-api.nasa.gov",
  pageSize:        100,
  apiTimeout:      20,
  imgTimeout:      180,
  saveEvery:       10,
  // Tried left-to-right; stops at first match found in the asset manifest.
  qualityOrder:    ["orig", "large", "medium", ".tif", ".jpg", ".jpeg", ".png"]
};

// ---- Tracking ---------------------------------------------------------------

var fm = FileManager.iCloud();
var TPATH = fm.joinPath(fm.documentsDirectory(), CFG.trackingFile);

function loadTracking() {
  try {
    if (fm.fileExists(TPATH)) {
      fm.downloadFileFromiCloud(TPATH);
      return JSON.parse(fm.readString(TPATH));
    }
  } catch (e) {}
  return { downloaded: {}, lastRun: null };
}

function saveTracking(t) {
  try {
    fm.writeString(TPATH, JSON.stringify(t, null, 2));
  } catch (e) {
    console.error("Could not save tracking: " + e);
  }
}

// ---- NASA API ---------------------------------------------------------------

async function apiGet(url) {
  var req = new Request(url);
  req.timeoutInterval = CFG.apiTimeout;
  return req.loadJSON();
}

async function fetchAllPhotos() {
  var photos = [];
  var page = 1;
  var total = null;

  while (true) {
    var url = CFG.apiBase + "/search" +
      "?q=" + encodeURIComponent(CFG.searchQuery) +
      "&media_type=image" +
      "&page=" + page +
      "&page_size=" + CFG.pageSize;

    var resp = await apiGet(url);
    var col = resp && resp.collection ? resp.collection : null;
    var items = col && col.items ? col.items : [];

    if (total === null) {
      total = col && col.metadata && col.metadata.total_hits ? col.metadata.total_hits : 0;
    }
    if (items.length === 0) break;

    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var d = item.data && item.data.length > 0 ? item.data[0] : null;
      if (!d || !d.nasa_id) continue;

      var previewUrl = null;
      if (item.links) {
        for (var j = 0; j < item.links.length; j++) {
          if (item.links[j].rel === "preview") {
            previewUrl = item.links[j].href;
            break;
          }
        }
      }

      photos.push({
        id:         d.nasa_id,
        title:      d.title || d.nasa_id,
        date:       d.date_created || "",
        previewUrl: previewUrl
      });
    }

    if (items.length < CFG.pageSize || photos.length >= total) break;
    page++;
  }

  return photos;
}

async function bestImageUrl(nasaId, fallback) {
  try {
    var resp = await apiGet(CFG.apiBase + "/asset/" + nasaId);
    var items = resp && resp.collection && resp.collection.items ? resp.collection.items : [];

    for (var p = 0; p < CFG.qualityOrder.length; p++) {
      var pattern = CFG.qualityOrder[p];
      for (var i = 0; i < items.length; i++) {
        if (items[i].href && items[i].href.toLowerCase().indexOf(pattern.toLowerCase()) !== -1) {
          return items[i].href;
        }
      }
    }

    // Nothing matched a known pattern — use first available href
    if (items.length > 0 && items[0].href) return items[0].href;
  } catch (e) {
    console.log("Asset lookup failed for " + nasaId + ": " + e);
  }

  // Last resort: thumbnail preview from the search result
  return fallback;
}

// ---- Download & Save --------------------------------------------------------

async function downloadAndSave(url) {
  var req = new Request(url);
  req.timeoutInterval = CFG.imgTimeout;
  var data = await req.load();
  var image = Image.fromData(data);
  if (!image) throw new Error("Could not decode image from: " + url);
  Photos.save(image);
}

// ---- Alert helpers ----------------------------------------------------------

async function ask(title, body, okLabel, cancelLabel) {
  var a = new Alert();
  a.title = title;
  a.message = body;
  a.addAction(okLabel || "OK");
  if (cancelLabel) a.addCancelAction(cancelLabel);
  return (await a.present()) === 0;
}

// ---- Main -------------------------------------------------------------------

async function main() {
  await Photos.requestAuthorization();

  var tracking = loadTracking();
  var prevCount = Object.keys(tracking.downloaded).length;
  var isFirst = prevCount === 0;

  var welcomeMsg = isFirst
    ? "Welcome!\n\nThis script downloads all NASA Artemis II photos at the highest resolution NASA has available.\n\nThe first run may take several minutes. Keep Scriptable open."
    : "Last run: " + (tracking.lastRun ? new Date(tracking.lastRun).toLocaleDateString() : "unknown") +
      "\nAlready downloaded: " + prevCount + " photos\n\nChecking for new photos now...";

  var go = await ask("NASA Artemis II Downloader", welcomeMsg, "Start", "Cancel");
  if (!go) return;

  // Fetch catalog
  console.log("Fetching NASA catalog...");
  var allPhotos;
  try {
    allPhotos = await fetchAllPhotos();
  } catch (e) {
    await ask("Network Error", "Could not reach the NASA API. Check your connection and try again.\n\n" + e.message);
    return;
  }

  // Filter to only new photos
  var queue = allPhotos.filter(function(p) { return !tracking.downloaded[p.id]; });

  if (queue.length === 0) {
    await ask("Up to Date", "All " + allPhotos.length + " Artemis II photos have already been downloaded. Nothing new to fetch.");
    return;
  }

  var confirmMsg = queue.length + " new photo" + (queue.length === 1 ? "" : "s") + " found\n" +
    allPhotos.length + " total in the NASA catalog\n\n" +
    "Only the highest-resolution version of each photo will be saved.\n\n" +
    "Keep Scriptable open during the download.";

  var proceed = await ask("Ready to Download", confirmMsg, "Download All", "Cancel");
  if (!proceed) return;

  // Download loop
  var saved = 0;
  var failed = 0;
  var t0 = Date.now();

  for (var i = 0; i < queue.length; i++) {
    var photo = queue[i];

    if (i % 5 === 0) {
      console.log("[" + (i + 1) + "/" + queue.length + "] saved=" + saved + " failed=" + failed + " | " + photo.title);
    }

    try {
      var url = await bestImageUrl(photo.id, photo.previewUrl);
      if (!url) throw new Error("No image URL found");

      await downloadAndSave(url);

      tracking.downloaded[photo.id] = {
        title:   photo.title,
        date:    photo.date,
        savedAt: new Date().toISOString(),
        url:     url
      };
      saved++;
    } catch (e) {
      failed++;
      console.error("FAIL " + photo.id + ": " + e);
    }

    // Checkpoint save so a crash loses minimal progress
    if ((saved + failed) % CFG.saveEvery === 0) {
      tracking.lastRun = new Date().toISOString();
      saveTracking(tracking);
    }
  }

  tracking.lastRun = new Date().toISOString();
  saveTracking(tracking);

  // Completion notification
  var elapsed = Math.round((Date.now() - t0) / 1000);
  var mm = String(Math.floor(elapsed / 60)).padStart(2, "0");
  var ss = String(elapsed % 60).padStart(2, "0");

  var note = new Notification();
  note.title = "Artemis II Download Complete";
  note.body = "Saved " + saved + " photo" + (saved === 1 ? "" : "s") + " in " + mm + ":" + ss +
    (failed > 0 ? " | " + failed + " failed" : "");
  note.schedule();

  var albumNote = isFirst
    ? "\n\nNext: open the Photos app, tap Albums > + , name it \"Artemis II\", then add the recently saved photos."
    : "\n\nNew photos are in your Recents. Add them to your Artemis II album.";

  var doneMsg = "Saved:  " + saved + " photo" + (saved === 1 ? "" : "s") + "\n" +
    (failed > 0 ? "Failed: " + failed + "\n" : "") +
    "Time:   " + mm + ":" + ss + "\n" +
    "Total:  " + allPhotos.length + " in NASA catalog" +
    albumNote;

  await ask("Download Complete", doneMsg);
}

main().catch(async function(e) {
  console.error("Fatal: " + e);
  var a = new Alert();
  a.title = "Script Error";
  a.message = String(e);
  a.addAction("OK");
  await a.present();
});
