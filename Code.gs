/**
 * Street Tree Inventory — Apps Script backend (Code.gs)
 * © 2026 Chris Gynan. All rights reserved. Proprietary and confidential.
 * No license granted; not for redistribution, reuse, or derivative works.
 *
 * Receives POSTs from index.html, upserts one row per tree into a Google Sheet,
 * stores photos in Drive, and back-fills street addresses by reverse geocoding.
 *
 * SETUP
 *  1. Create a NEW, EMPTY Google Sheet (do not reuse the FRI sheet).
 *  2. Extensions -> Apps Script. Delete the sample code, paste this file in.
 *  3. Set NOTIFY_EMAIL below.
 *  4. Deploy -> New deployment -> type "Web app"
 *        Execute as: Me      Who has access: Anyone
 *     Authorize when asked (grants Sheet, Drive and Maps access).
 *  5. Copy the Web app URL into SCRIPT_URL in index.html.
 *  6. In the Sheet: Tree Tools -> "Seed species list (run once)".
 *
 * After editing this file later: Deploy -> Manage deployments -> edit -> New version.
 *
 * The TREES tab and its header are created automatically on the first submission.
 * TREE_ID is the primary key: re-submitting the same TREE_ID overwrites its row
 * rather than appending a duplicate, which is what makes field edits safe.
 */

const SHEET_NAME    = "TREES";
const SPECIES_SHEET = "Species";                 // shared species list everyone draws from
const USERS_SHEET    = "Users";                  // shared crew list everyone draws from
const PROJECTS_SHEET = "Projects";               // shared project list everyone draws from
const DOMAINS_SHEET  = "Custom values";          // crew-added pick-list values, shared
const INSPECT_SHEET  = "Inspections";            // one row per visit; the tree keeps its current state
const ARCHIVE_SHEET  = "Archive";                // retired trees; the working tab stays clean
const AUDIT_SHEET    = "Audit";                  // who archived what, and when
const ARCHIVE_PHOTOS = "Street Tree Photos - Archive";
const PHOTOS_INDEX  = "Photos";                  // one row per uploaded photo, with a tappable Drive link
const SUMMARY_SHEET = "Summary";
/* WHO MAY TALK TO THIS SCRIPT (v162).

   The web app is deployed "Anyone", which is what lets a crew with no Google account
   reach the Sheet. It also meant anyone holding the /exec URL could read every tree
   and write or delete any of them. Now every request carries a login token, issued
   once in exchange for a username and 4-digit PIN, and the gate at the top of doGet
   and doPost refuses anything else.

   THE SWITCH IS A SETTING, NOT A DEPLOY. Code.gs and the app cannot be updated on
   every phone at the same instant, and a phone on the old app would have every sync
   refused in the gap. So the gate stays open until the owner picks
   Tree Tools → Who can sign in → Turn login ON, once every phone is on the new app.
   Turning it off again is the same menu, instant, no redeploy. */
const SESSIONS_SHEET = "Sessions";               // one row per signed-in device
const ACCESS_LOG     = "Access log";             // sign-ins, refusals, lockouts — not every request
const AUTH_PROP      = "LOGIN_REQUIRED";         // script property; "1" = the gate is closed
const AUTH_MAX_TRIES = 5;                        // wrong PINs before the username locks
const AUTH_LOCK_MIN  = 15;                       // minutes it stays locked
const AUTH_PIN_LEN   = 4;
const AUTH_IDLE_DAYS = 90;                       // v178: a sign-in nobody has used for this long ends
/* v178: each lock in a row lasts longer, so a PIN cannot be worked through by waiting
   out 15 minutes at a time. The right PIN, or a new PIN from the owner, starts again. */
const AUTH_LOCK_STEPS = [AUTH_LOCK_MIN, 60, 240, 720];
/* Actions that answer without a token: the app has to be able to ask whether a login
   is needed, and to log in. "version" stays open so Sheet & photo check can still
   say which build is running when someone is locked out. */
const AUTH_OPEN = { version: 1, authstatus: 1, login: 1 };
/* THE BACKEND'S OWN VERSION, reported by the "version" action.

   "Is the Sheet running the current Code.gs?" has been guessed at three times in
   this project and got the wrong answer at least once. A deployment that is behind
   looks EXACTLY like a working one until something added since it happens to be
   used, and then it fails in whatever way that feature fails — silently, usually.
   Bump this whenever Code.gs changes and the app will say so on its own. */
const GS_BUILD = "2027-01-01 \u00b7 v178";

const PHOTO_FOLDER  = "Street Tree Photos";
const BACKUP_FOLDER = "Street Tree Backups";
const NOTIFY_EMAIL  = "cgynan@gmail.com";        // <-- set this

// Street tree work runs to hundreds of records a day, so per-tree emails are off by
// default. "each" restores FRI-style notification on every submission.
const NOTIFY_MODE   = "none";                    // "none" | "each"

// Reverse geocoding uses the built-in Apps Script Maps service: free, no billing key,
// but rate limited. Set to false to rely purely on addresses typed in the field.
const GEOCODE_ON_SUBMIT = true;
const GEOCODE_BATCH_MAX = 250;                   // rows per run of "Fill missing addresses"

/* ------------------------------------------------------------------ *
 *  Schema
 * ------------------------------------------------------------------ */

// TREE_ID is column A and is the upsert key. SubmittedAt is inserted after it.
function treeHeader() {
  return [
    "TREE_ID",      // stable unique id, e.g. AUR-00142-A
    "EXT_ID",       // id carried in from an imported shapefile, if any
    "SPECIES",      // common name, from the Species tab
    "DBH",          // cm, numeric
    "STEMS",        // stem count, numeric
    "HEALTH",       // Good | Satisfactory | Potential Trouble | Declining | Death Imminent | Dead
    "HLTH_CODE",    // 1..6, sorts and colour-maps
    "COMMENTS", "CMNT_RAW",                 // CMNT_RAW keeps the original dictation
    "LAT",
    "LON",
    "ADDRESS",
    "PHOTOS",       // semicolon separated filenames
    "PHOTO_LINKS",  // resolved Drive links
    "CRUISER",
    "EMAIL",
    "DATE",         // captured on device, local time
    "SOURCE",       // gps | crosshair | import | reference
    "ACCURACY",     // GPS accuracy in metres, when known
    "PROJECT",      // which job this tree belongs to; appended so adding it to an
                    // existing sheet does not shift any other column
    // Aurora assessment fields, names matching the Town of Aurora inventory exactly
    "SITELOCA", "STRUDEFE", "FAILPOTE", "WOUNCANK", "DEADDECAY",
    "PESTDISEAS", "IMPEDMNT", "RECOTREA",
    "ADDR_DIST",         // metres from the tree to the parcel that supplied the address;
                         // 0 = the tree stands inside it, blank = address not from a parcel
    "STREET", "STREET_M",   // the street the tree STANDS on, and metres to that centreline
    "PARK",              // filled from the parcel / street / park layers, or geocoded
    "ITREE",                                // i-Tree Streets species type, e.g. BDL
    "HEIGHT",                               // from the Aurora DBH cubic, or measured
    "TPZ_M", "REPL_REQ",                    // protection zone radius and replacement trees, from DBH
    "TREE_NO",                              // sequential number within the project: 1, 2, 3
    "TAG_NO", "LOCATION",                   // tag, and ownership / location
    "PROP_ACT", "LT_IMPACT", "COMP_INCL",   // proposed action, long term impact, counted for compensation
    "IMPACT_POT", "PROGNOSIS", "REC_ACT",   // construction impact assessment; may hold several values each
    "SHEET_NO",                             // which map sheet of the series the tree falls on
    "COND_PCT", "YR_EXEMPT",                // York Region condition % and exempt-species flag
    "YR_REPL", "YR_REPL_R", "YR_VALUE",     // York Region replacement trees and compensation value
    "CROWN_RAD", "CROWN_DIA", "CROWN_BAS",  // open-grown crown estimated from DBH
    "BOTANICAL", "FAMILY", "GENUS",         // taxonomy, from the Species tab
    // ISA TRAQ basic assessment. RISK is derived, never typed.
    "LOF", "TARGET", "IMPACT", "CONSEQ", "RISK",
    "ACTIVITY", "REMOV_RSN",                // what was done this visit, and why removed
    /* APPENDED, never inserted — see the note on ensureTreeSheet_. HGT_BAS is the
       height's equivalent of CROWN_BAS: "measured" when the assessor typed the
       height, otherwise the equation that produced it. It used to exist only in
       memory on the phone, so recalcDerived_'s guard on it read an absent column,
       never fired, and quietly replaced every measured height with the equation. */
    "HGT_BAS",
    /* THE TREE PROTECTION TREATMENTS, five yes/no columns rather than one description.
       "Some trees will receive multiple types of treatments, and it will be easier to
       count and filter and produce reports or tables based on these fields rather than
       as a description in a text." Sixteen of the forty-two treated trees in the first
       section carry two of them. APPENDED, like everything else added since the first
       Sheet was built — a column inserted here shifts every one after it. */
    "TPZ_FENC", "ROOT_EXC", "TREE_REM", "CAN_PRUNE", "ELV_RISK",
    /* v169 — two more, for the arborist report's headings: stem (trunk) protection and
       root zone compaction (ground) protection. Appended, like the five before them. */
    "STEM_PROT", "GRND_PROT",
    /* v171 — the comment as the AI last left it. A row whose COMMENTS no longer matches
       it has been edited since, and goes back in the tidy queue. Appended. */
    "CMNT_TIDY"
  ];
}

// Verbatim from the Town of Aurora field app, including its capitalisation.
const HEALTH_CLASSES = [
  "Good", "Satisfactory", "Potential trouble", "Declining", "Death imminent", "Dead",
  "Removed", "Stump", "Stump carving"
];

function healthCode_(h) {
  const i = HEALTH_CLASSES.indexOf(String(h || "").trim());
  return i < 0 ? "" : (i + 1);
}

const NUMERIC_COLS = { DBH: 1, STEMS: 1, LAT: 1, LON: 1, HLTH_CODE: 1, ACCURACY: 1 };

/* ------------------------------------------------------------------ *
 *  Menu
 * ------------------------------------------------------------------ */

/* ================================================================== *
 *  THE MENU
 * ================================================================== *
 *
 *  It was thirty items in one flat list with five unlabelled dividers. A divider
 *  says "these are different" without saying HOW, so finding anything meant reading
 *  thirty unfamiliar verbs — and the first five were one-time setup, which is right
 *  on day one and permanently in the way afterwards.
 *
 *  Seven named groups, four or five items each. The rules behind the arrangement:
 *
 *    EVERYDAY FIRST, SET-UP LAST. The order is how often a thing is used, not the
 *    order it was written in.
 *
 *    THE USER'S WORDS, NOT THE CODE'S. "Seed", "derived", "rebuild" and "re-apply"
 *    are programmer words. "Recalculate derived fields (crown, height, TPZ, risk)"
 *    asked somebody to understand "derived" in order to discover it meant the four
 *    things in the bracket — so the bracket became the label.
 *
 *    ONE NAME PER THING. Gemini appeared four times; it is a supplier's name and
 *    nobody needs to know it to tidy a comment.
 *
 *    ANYTHING THAT REMOVES DATA SITS WITH WHAT PUTS IT BACK, and says so. Archiving
 *    a project used to be two rows from emailing yourself a copy, in identical
 *    styling. It is now the last line of Back up & restore, marked, underneath the
 *    two restores.
 *
 *    AND THINGS THAT SOUND ALIKE ARE TOLD APART BY THEIR LABELS. "Find duplicate /
 *    unlabelled trees" against "Find duplicate trees by position" gave no way to
 *    choose; they now say what each actually looks at.
 */
function onOpen() {
  const ui = SpreadsheetApp.getUi();
  ui.createMenu("Tree Tools")

    /* What somebody does in a normal week. */
    .addSubMenu(ui.createMenu("📋  Everyday")
      .addItem("Email me the data and the photos", "emailPackageMenu_")
      .addItem("Email me the data only (Excel and CSV)", "emailDataOnlyMenu_")
      .addSeparator()
      .addItem("Summary for one project…", "summaryForProjectMenu_")
      .addItem("Update the Summary tab for every project", "rebuildSummary")
      .addSeparator()
      .addItem("Fill in addresses that are missing", "fillMissingAddresses"))

    /* The two columns the app works out for you, and the one trap in the Sheet. */
    .addSubMenu(ui.createMenu("🌳  Species and measurements")
      .addItem("Fill in botanical name, family and genus", "fillTaxonomyMenu_")
      .addItem("Fill in i-Tree codes on the Species tab", "fillITreeCodesMenu_")
      .addItem("Apply i-Tree codes to trees already recorded", "reapplyITreeMenu_")
      .addSeparator()
      /* THE ORDER IS THE WHOLE POINT, so it is in the names rather than in a
         bracket somebody may not read. Recalculating first overwrites a height
         somebody measured with one the equation guessed. The recalculate dialog
         warns and takes a backup, but the menu should not need it to. */
      .addItem("Step 1 — protect heights that were measured", "markMeasuredHeightsMenu_")
      .addItem("Step 2 — recalculate crown, height, protection zone and risk",
               "recalcDerivedMenu_"))

    /* Looking for what is wrong before somebody else finds it. */
    .addSubMenu(ui.createMenu("🔍  Check the data")
      .addItem("Find trees with the same number, or no number", "auditTrees")
      .addItem("Find trees standing in the same place", "findDuplicatesMenu_")
      .addItem("Merge the duplicates just listed", "applyDuplicatesMenu_")
      .addSeparator()
      .addItem("Compare this survey with an earlier one", "changeReportMenu_")
      .addItem("What coordinate system each project exports in", "coordSheetMenu_")
      .addSeparator()
      .addItem("Recount the trees against each crew member", "refreshUserCountsMenu_")
      .addItem("Recount the trees against each project", "refreshProjectCountsMenu_")
      .addItem("Relink the photographs to their trees", "rebuildPhotoLinks"))

    /* One name for the thing, and the supplier's name nowhere in it. */
    .addSubMenu(ui.createMenu("✍  Dictated comments")
      .addItem("Tidy up dictated comments", "tidyCommentsMenu_")
      .addItem("Rewrite comments in report style", "reportCommentsMenu_")
      .addItem("Put the original wording back", "restoreCommentsMenu_")
      .addSeparator()
      .addItem("Set the AI key", "setGeminiKeyMenu_")
      .addItem("Test the AI connection", "testGeminiMenu_"))

    .addSubMenu(ui.createMenu("📨  Layers emailed in")
      .addItem("Collect the layers that have been emailed in", "collectEmailedLayersMenu_")
      .addItem("Look through all the mail again", "rescanEmailedLayersMenu_")
      .addItem("Who is allowed to email layers in", "openSendersMenu_"))

    /* Who may use the app. Ongoing, not day-one: crews change, PINs get forgotten.
       The two items that change what every phone sees are last and say so. */
    .addSubMenu(ui.createMenu("🔐  Who can sign in")
      .addItem("Set up PINs for everyone on the Users tab", "authSetupPinsMenu_")
      .addItem("Add a crew member…", "authAddUserMenu_")
      .addItem("Give someone a new PIN…", "authResetPinMenu_")
      .addItem("Stop someone signing in, or let them back…", "authToggleUserMenu_")
      .addItem("Sign everyone out of every device", "authSignOutAllMenu_")
      .addItem("Clear the hand-out PIN column", "authClearHandoutMenu_")
      .addSeparator()
      .addItem("Turn login ON — only once every phone has the new app", "authTurnOnMenu_")
      .addItem("Turn login OFF", "authTurnOffMenu_"))

    /* Putting things back comes FIRST, and the one thing that takes data away is
       last, marked, and next to the two that undo it. */
    .addSubMenu(ui.createMenu("💾  Projects, back up and restore")
      .addItem("Back up this Sheet now (dated copy)", "backupSheetMenu_")
      .addItem("Bring back deleted trees", "restoreDeletedMenu_")
      .addSeparator()
      /* v164: who sees which project. The owner usually does this from the phone. */
      .addItem("Make someone the owner (sees and manages every project)…", "paSetOwnerMenu_")
      .addItem("Lay out the Project access tab (who sees which project)", "paRefreshMenu_")
      .addItem("Bring back a project from the Archive", "restoreProjectMenu_")
      .addSeparator()
      .addItem("⚠  Archive a project — removes it from TREES", "archiveProjectMenu_"))

    /* Day one, and then never again. Last, because that is when it stops being
       useful and starts being in the way. */
    .addSubMenu(ui.createMenu("🔧  Setting up")
      .addItem("Allow this Sheet to do its work (first time only)", "authorizeSetup_")
      .addItem("Load the species list (first time only)", "seedSpecies")
      .addSeparator()
      .addItem("Send myself a test email", "testEmail"))

    .addToUi();
}

/* ------------------------------------------------------------------ *
 *  POST router
 * ------------------------------------------------------------------ */

function doPost(e) {
  /* This lock MUST be held. A bulk upload arrives as several requests in quick
     succession; if two run at once they both compute the same "next empty row" and
     one silently overwrites the other's trees. tryLock's result used to be ignored,
     which is exactly how whole chunks went missing. waitLock throws instead of
     returning false, so a request that cannot get the lock fails loudly and the app
     re-sends it rather than corrupting the sheet. */
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(300000);            // up to 5 minutes queueing behind another chunk
  } catch (err) {
    return json_({ ok: false, error: "busy", retry: true });
  }
  try {
    const data = JSON.parse(e.postData.contents);
    const gate = authGate_(data._action, data._token);
    if (!gate.ok) return json_(gate.body);
    /* v164: what this person may write to. A refused item is dropped, not the
       request — the rest of a batch still lands. */
    PA_SNAP_ = null; PA_TP_ = null; PA_DIRTY_ = false;
    ACC_ = accessFor_(gate.user);
    /* v178: the app cannot read this reply, so what happened to each tree is also
       written down under the number the app sent with it — see syncReceipt_. The ids
       are noted BEFORE paPost_ drops the ones this person may not write. */
    const rid178 = syncRid_(data._rid);
    const asked178 = !rid178 ? [] : data._action === "treebatch" && Array.isArray(data.trees)
      ? data.trees.map(function (d) { return String((d && d.TREE_ID) || "").trim(); })
      : data._action === "deletebatch" && Array.isArray(data.ids) ? data.ids.map(function (x) { return String(x || "").trim(); }) : [];
    const w164 = paPost_(data, gate);
    if (w164) { if (asked178.length) syncReceipt_(rid178, gate.user, asked178, []); return w164; }
    nightlyIfDue_();

    if (data._action === "addspecies") { return addSpecies_(data); }
    if (data._action === "adduser")    { return addUser_(data); }
    if (data._action === "addproject") { return addProject_(data, gate.user); }
    if (data._action === "adddomain")  { return addDomain_(data); }
    if (data._action === "inspection") { return addInspection_(data); }
    if (data._action === "inspectbatch" && Array.isArray(data.rows)) {
      let n = 0;
      data.rows.forEach(r => { try { addInspection_(r); n++; } catch (_) {} });
      return json_({ ok: true, added: n });
    }
    if (data._action === "layerput") return ContentService.createTextOutput(JSON.stringify(layerPut_(data)));
    if (data._action === "pfput")    return json_(pfPut_(data));
    if (data._action === "pfdel")    return json_(pfDel_(data));
    if (data._action === "feats")  return saveFeats_(data.rows), ContentService.createTextOutput("ok");
    if (data._action === "notes")  return saveNotes_(data.rows), ContentService.createTextOutput("ok");
    if (data._action === "notedel") return deleteNotes_(data.ids), ContentService.createTextOutput("ok");
    if (data._action === "featdelete") return json_(deleteFeats_(data.rows));
    if (data._action === "risk")    return json_(saveRisk_(data.rows));
    if (data._action === "riskdel") return json_(deleteRisk_(data.ids));
    if (data._action === "photo")      { return addPhoto_(data); }
    if (data._action === "detail")     { return json_(detailPut_(data)); }
    if (data._action === "detailmeta") { return json_(detailMeta_(data)); }
    if (data._action === "detaildel")  { return json_(detailDel_(data)); }
    if (data._action === "delete")     { return deleteTree_(data); }

    /* The two things the Sheet cannot work out for itself: the frame a project's
       data arrived in, and what a tree is worth. Both are set on a device and both
       are needed by every export built HERE, so the app sends them up whenever they
       change. Either half may be absent — importing a shapefile sends only the
       frame, changing the replacement cost sends only the appraisal. */
    if (data._action === "kitput") {
      return json_(kitPut_(data.project, data.kit, data.rev, data.by, data.device));
    }

    if (data._action === "settings") {
      const r = { ok: true };
      if (data.project && data.prj) {
        const s = setProjectPrj_(data.project, data.prj);
        r.prj = !!s.ok;
      }
      if (data.project && data.details !== undefined) {
        const s2 = setProjectDetails_(data.project, data.details);
        r.details = !!s2.ok;
      }
      if (data.appraisal) r.appraisal = writeApprSettings_(data.appraisal).written;
      return json_(r);
    }

    /* Removing a whole import, or a set picked out by a search, would otherwise be one
       request per tree.

       EVERY ROW IS COPIED TO THE DELETED TAB FIRST. It was not: this path deleted the
       rows outright while the single-tree delete archived them, so the safety net that
       makes a delete survivable depended on which button had been pressed. That was
       tolerable while the only caller was "undo the import I just made by mistake" and
       is not now that a search can select forty real trees. If the copy fails, NOTHING
       is deleted — losing the rows silently is much the worse outcome. */
    if (data._action === "deletebatch" && Array.isArray(data.ids)) {
      const sh = ensureTreeSheet_();
      const done178 = function () {
        if (rid178) syncReceipt_(rid178, gate.user, asked178, data.ids.map(function (x) { return [String(x || "").trim(), 1]; }));
      };
      if (sh.getLastRow() < 2) { done178(); return json_({ ok: true, deleted: 0 }); }
      const cols = sheetCols_();
      const want = {};
      data.ids.forEach(id => { const k = String(id || "").trim(); if (k) want[k] = 1; });
      const vals = sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues();
      const hit = [];
      for (let r = 0; r < vals.length; r++) {
        if (want[String(vals[r][0]).trim()]) hit.push(r);
      }
      if (!hit.length) { done178(); return json_({ ok: true, deleted: 0 }); }   // already gone

      const when = new Date(), by = String(data.by || "app");
      try {
        const del = ensureDeletedSheet_();
        del.getRange(del.getLastRow() + 1, 1, hit.length, cols.length + 2)
           .setValues(hit.map(r => [when, by].concat(vals[r])));
      } catch (err) {
        return json_({ ok: false, error: "could not archive the rows: " + String(err).slice(0, 120) });
      }
      // Delete from the bottom up so earlier row numbers stay valid.
      let n = 0;
      for (let i = hit.length - 1; i >= 0; i--) { sh.deleteRow(hit[i] + 2); n++; }
      touchSummary_();
      done178();
      return json_({ ok: true, deleted: n });
    }

    // The app asking for the whole package by email. Photos are optional because
    // zipping thousands of them is slow.
    if (data._action === "package") {
      const r = buildAndSendPackage_(data.email, data.photos !== false, data.project, data.cruiser);
      return json_(r);
    }

    // Offline queues flush in bulk, so accept an array in one request.
    if (data._action === "treebatch" && Array.isArray(data.trees)) {
      const r178 = upsertBatch_(data.trees, gate.user);
      if (rid178) { SpreadsheetApp.flush(); syncReceipt_(rid178, gate.user, asked178, r178.each); }
      delete r178.each;
      return json_(r178);
    }

    const sh = ensureTreeSheet_();
    const res = upsertTree_(sh, data);
    if (NOTIFY_MODE === "each") { try { notify_(data, res.updated); } catch (_) {} }
    touchSummary_();
    return json_({ ok: true, updated: res.updated, tree: res.id, address: res.address });

  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    /* v164: a write that started a project changes who sees what. */
    try { if (PA_DIRTY_) { PA_DIRTY_ = false; paBump_(); } } catch (_) {}
    try { lock.releaseLock(); } catch (_) {}
  }
}

/* ------------------------------------------------------------------ *
 *  Tree upsert
 * ------------------------------------------------------------------ */

/* Cached for the life of one execution: every batch tool reads the header repeatedly
   and a getRange per call is the slowest thing in the loop. Declared here, above its
   first use, rather than relying on hoisting. */
let SHEET_COLS_CACHE_ = null;

/* The sheet's OWN header is the authority, not the list in this file.

   This used to rewrite the header row from treeHeader() whenever the code gained a
   column. That is safe only if every new column is appended last — and several were
   added in the middle (CMNT_RAW straight after COMMENTS, TPZ_M after HEIGHT). The
   header moved, the rows already written did not, and every column past the
   insertion point silently came to mean something else.

   So: read the real header, append anything missing at the END, and map every read
   and write by column NAME. Column order then no longer matters, and a future
   insertion in treeHeader() cannot misalign a single existing row. */
function ensureTreeSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) sh = ss.insertSheet(SHEET_NAME);

  const header = treeHeader();
  const want = [header[0], "SubmittedAt"].concat(header.slice(1));

  if (sh.getLastRow() === 0) {
    sh.appendRow(want);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, want.length).setFontWeight("bold");
    sh.setColumnWidth(1, 130);
    SHEET_COLS_CACHE_ = want.slice();
    return sh;
  }

  const existing = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0]
                     .map(function (x) { return String(x || "").trim(); });
  const have = {};
  existing.forEach(function (c) { if (c) have[c] = 1; });
  const missing = want.filter(function (c) { return !have[c]; });
  if (missing.length) {
    // appended, never inserted — existing rows keep their meaning
    sh.getRange(1, existing.length + 1, 1, missing.length).setValues([missing]).setFontWeight("bold");
  }
  SHEET_COLS_CACHE_ = existing.concat(missing);
  return sh;
}

function sheetCols_() {
  if (SHEET_COLS_CACHE_) return SHEET_COLS_CACHE_;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEET_NAME);
  const header = treeHeader();
  const want = [header[0], "SubmittedAt"].concat(header.slice(1));
  if (!sh || sh.getLastRow() === 0) { SHEET_COLS_CACHE_ = want.slice(); return SHEET_COLS_CACHE_; }
  const existing = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0]
                     .map(function (x) { return String(x || "").trim(); });
  const have = {};
  existing.forEach(function (c) { if (c) have[c] = 1; });
  SHEET_COLS_CACHE_ = existing.concat(want.filter(function (c) { return !have[c]; }));
  return SHEET_COLS_CACHE_;
}

// Build the row array in sheet-column order, coercing numerics so the Sheet
// (and any later export) treats DBH and coordinates as numbers, not text.
function treeRow_(data, address) {
  const cols = sheetCols_();
  return cols.map(c => {
    if (c === "SubmittedAt") return new Date();
    if (c === "HLTH_CODE")   return healthCode_(data.HEALTH);
    if (c === "ADDRESS")     return address != null ? address : (data.ADDRESS || "");
    if (c === "PHOTO_LINKS") return photoLinksFor_(data.PHOTOS);
    let v = data[c];
    if (v === undefined || v === null) return "";
    if (NUMERIC_COLS[c]) {
      const n = parseFloat(v);
      return isFinite(n) ? n : "";
    }
    return v;
  });
}

/* ==================================================================== *
 *  v178 — ONE TREE, TWO DEVICES
 *
 *  A phone used to send the whole tree and the whole row was replaced, so an edit made
 *  on another device a minute earlier was wiped out, and so was anything typed into a
 *  column the phone does not know about.
 *
 *  A phone now sends, beside the tree, `_base`: for each field changed on it, the value
 *  it started from. Only those fields are written. Where the Sheet no longer holds the
 *  starting value, somebody else changed the same field: the phone's value is kept, as
 *  it is the newer one to arrive, and the one it replaced goes on the Conflicts tab and
 *  back to the phone. Everything the phone did NOT change stays as the Sheet has it, and
 *  goes back to the phone as `now`.
 *
 *  No `_base` (an older app, or a tree the Sheet has never held): every field the phone
 *  sent is written, as before. `_soft` marks a phone that is not certain what the Sheet
 *  held; its values win too, and each one replaced is noted.
 *
 *  A COLUMN THE PHONE DID NOT SEND IS NEVER TOUCHED.
 * ==================================================================== */
/* Worked out from the others, or stamped on every save: they change along with a real
   edit, so saying "two people changed this" about them would only be noise. */
const SYNC_QUIET_ = { DATE: 1, CRUISER: 1, EMAIL: 1, HLTH_CODE: 1, TPZ_M: 1, REPL_REQ: 1, COND_PCT: 1, YR_EXEMPT: 1,
  YR_REPL: 1, YR_REPL_R: 1, YR_VALUE: 1, CROWN_DIA: 1, CROWN_BAS: 1, HGT_BAS: 1, RISK: 1, ITREE: 1, BOTANICAL: 1,
  FAMILY: 1, GENUS: 1, CMNT_RAW: 1, CMNT_TIDY: 1, ADDR_DIST: 1, STREET_M: 1, ACCURACY: 1 };

function syncHas_(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
function syncOut_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm:ss");
  return v === null || v === undefined ? "" : v;
}
/* "30", 30 and "30.0" are one value; so are 44.000100 and 44.0001. */
function syncNorm_(v) {
  const t = String(syncOut_(v)).trim();
  return /^-?\d+(\.\d+)?$/.test(t) ? String(Number(t)) : t;
}
function syncSame_(a, b) { return syncNorm_(a) === syncNorm_(b); }
function syncCell_(c, v) {
  if (v === undefined || v === null) return "";
  if (NUMERIC_COLS[c]) { const n = parseFloat(v); return isFinite(n) ? n : ""; }
  return v;
}
/* Two phones each adding a photograph is not a disagreement: keep both. */
function syncPhotos_(sheet, mine, base) {
  const list = function (x) { return String(syncOut_(x)).split(/[;,]/).map(function (y) { return y.trim(); }).filter(Boolean); };
  const was = list(base), now = list(mine), out = list(sheet).filter(function (f) { return was.indexOf(f) < 0 || now.indexOf(f) >= 0; });
  now.forEach(function (f) { if (was.indexOf(f) < 0 && out.indexOf(f) < 0) out.push(f); });
  return out.join("; ");
}

function syncMerge_(data, cur, cols, address) {
  const base = data._base && typeof data._base === "object" ? data._base : null, soft = !!data._soft;
  const row = cur.slice(), now = {}, conf = [];
  const at = function (c) { return cols.indexOf(c); };
  const measured = function (c) { const i = at(c); return i >= 0 && syncNorm_(cur[i]) === "measured"; };
  cols.forEach(function (c, i) {
    if (!c || c === "TREE_ID" || c === "SubmittedAt" || c === "PHOTO_LINKS" || c === "HLTH_CODE" || !syncHas_(data, c)) return;
    let mine = syncCell_(c, data[c]);
    const was = cur[i];
    if (c === "ADDRESS" && !String(mine).trim()) {
      // Blank on the phone is usually "the Sheet looked it up", not "clear it".
      if (String(syncOut_(was)).trim() && !(syncHas_(base, c) && String(base[c] || "").trim())) { now[c] = syncOut_(was); return; }
      mine = address || "";
    }
    if (syncSame_(was, mine)) return;
    if (base && !soft && !syncHas_(base, c)) { now[c] = syncOut_(was); return; }
    const clash = base && (syncHas_(base, c) ? !syncSame_(was, base[c]) : soft && !!String(syncOut_(was)).trim());
    if (clash && c === "PHOTOS") mine = syncPhotos_(was, mine, syncHas_(base, c) ? base[c] : mine);
    else if (clash && !SYNC_QUIET_[c] && !(c === "HEIGHT" && !measured("HGT_BAS")) && !(c === "CROWN_RAD" && !measured("CROWN_BAS")))
      conf.push([c, syncOut_(was), syncOut_(mine)]);
    row[i] = mine;
    if (!syncSame_(mine, data[c])) now[c] = syncOut_(mine);
  });
  const iH = at("HEALTH"), iC = at("HLTH_CODE"), iS = at("SubmittedAt");
  if (iC >= 0 && iH >= 0) row[iC] = healthCode_(row[iH]);
  if (iS >= 0) row[iS] = new Date();
  return { row: row, now: now, conf: conf };
}

/* Only the cells that changed, in as few writes as will do it. A write never runs across
   a column this script does not own: that may hold a formula or a note of Chris's. */
function syncWrite_(sh, rowNum, cols, cur, row) {
  const own = { SubmittedAt: 1 };
  treeHeader().forEach(function (c) { own[c] = 1; });
  const runs = [];
  let run = null;
  row.forEach(function (v, i) {
    const changed = cols[i] === "SubmittedAt" || !syncSame_(v, cur[i]);
    if (changed) { if (run) run[1] = i; else { run = [i, i]; runs.push(run); } return; }
    if (!own[cols[i]] || /^[=+]/.test(String(cur[i]))) run = null;
  });
  runs.forEach(function (x) { sh.getRange(rowNum, x[0] + 1, 1, x[1] - x[0] + 1).setValues([row.slice(x[0], x[1] + 1)]); });
}

/* Bulk upsert. The per-tree path re-reads every existing id, which is fine for one
   tree and quadratic for hundreds — a 700-tree import would run past the 6-minute
   execution limit. This reads the sheet once, updates in place where needed, and
   appends everything new in a single write. */
function upsertBatch_(list, who) {
  const sh = ensureTreeSheet_();
  const cols = sheetCols_();
  const liIdx = cols.indexOf("PHOTO_LINKS"), hIdx = cols.indexOf("HEALTH"), pIdx = cols.indexOf("PHOTOS");

  const pos = {}, curs = {};
  if (sh.getLastRow() > 1) {
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues();
    for (let r = 0; r < vals.length; r++) {
      const k = String(vals[r][0]).trim();
      if (k) { pos[k] = r + 2; curs[k] = vals[r]; }
    }
  }

  const append = [], pending = {}, each = [], clashes = [];
  let added = 0, updated = 0, geocoded = 0, skipped = 0, dupInBatch = 0;
  const start = Date.now();

  list.forEach(d => {
    const id = String(d.TREE_ID || "").trim();
    if (!id) { skipped++; return; }

    // Geocoding is the slow part; give it a budget and let the rest be back-filled
    // later by Tree Tools > Fill missing addresses.
    let address = String(d.ADDRESS || "").trim();
    const iA = cols.indexOf("ADDRESS");
    const held = pos[id] && iA >= 0 && String(curs[id][iA] || "").trim();
    if (!address && !held && GEOCODE_ON_SUBMIT && geocoded < 40 && Date.now() - start < 180000) {
      address = reverseGeocode_(d.LAT, d.LON) || "";
      if (address) geocoded++;
    }

    if (pos[id]) {
      const cur = curs[id], m = syncMerge_(d, cur, cols, address);
      if (liIdx >= 0 && pIdx >= 0) {
        const urls = photoLinksFor_(m.row[pIdx]);
        /* The cell may show "Photo 1 · Photo 2" over the links; leave it unless the
           photographs changed, or one has reached Drive since. */
        const n = function (x) { return String(x || "").split(/;| · /).filter(function (y) { return y.trim(); }).length; };
        if (!syncSame_(m.row[pIdx], cur[pIdx]) || n(urls) !== n(cur[liIdx])) m.row[liIdx] = urls;
      }
      syncWrite_(sh, pos[id], cols, cur, m.row);
      if (liIdx >= 0 && !syncSame_(m.row[liIdx], cur[liIdx]) && list.length <= 5) {
        try { sh.getRange(pos[id], liIdx + 1, 1, 1).setRichTextValue(photoRichText_(m.row[pIdx])); } catch (_) {}
      }
      if (hIdx >= 0 && !syncSame_(m.row[hIdx], cur[hIdx])) colourHealth_(sh, pos[id], cols, m.row[hIdx]);
      curs[id] = m.row;
      m.conf.forEach(c => clashes.push([id, m.row[cols.indexOf("PROJECT")] || ""].concat(c)));
      each.push([id, 1, m.now, m.conf]);
      updated++;
      return;
    }
    const row = treeRow_(d, address);
    const now = address && !String(d.ADDRESS || "").trim() ? { ADDRESS: address } : {};
    if (pending[id] !== undefined) {
      /* THE SAME TREE TWICE IN ONE BATCH. `pos` is read from the sheet once, before
         anything is written, so a second copy of an id already queued for append did
         not see the first and appended again — two rows for one tree, from one
         request, with nothing reported. A device whose local list has picked up a
         duplicate is all it takes. The later copy wins, as it would if the two had
         arrived in separate requests. */
      append[pending[id]] = row;
      dupInBatch++;
    } else {
      pending[id] = append.length;
      append.push(row);
      added++;
    }
    each.push([id, 1, now, []]);
  });

  if (append.length) {
    const first = sh.getLastRow() + 1;
    sh.getRange(first, 1, append.length, append[0].length).setValues(append);
    for (let i = 0; i < append.length; i++) {
      colourHealth_(sh, first + i, cols, append[i][hIdx]);
      if (liIdx >= 0 && append[i][liIdx] && list.length <= 5) {
        try { sh.getRange(first + i, liIdx + 1, 1, 1).setRichTextValue(photoRichText_(append[i][pIdx])); } catch (_) {}
      }
    }
  }
  syncConflicts_(clashes, who);

  touchSummary_();
  return { ok: true, added: added, updated: updated, geocoded: geocoded,
           skipped: skipped, dupInBatch: dupInBatch, each: each };
}

/* One tree, as app versions before v306 send it. The same merge as a batch of one. */
function upsertTree_(sh, data) {
  const id = String(data.TREE_ID || "").trim();
  if (!id) throw new Error("TREE_ID is required");
  const r = upsertBatch_([data]);
  const now = r.each[0] ? r.each[0][2] : {};
  return { updated: r.updated > 0, id: id, address: now.ADDRESS || String(data.ADDRESS || "").trim() };
}

/* What was replaced when two devices changed one field, for a person to read. */
const CONFLICT_TAB_ = "Conflicts", SYNC_LOG_ = "SyncLog";
function syncConflicts_(list, who) {
  if (!list.length) return;
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName(CONFLICT_TAB_);
    if (!sh) {
      sh = ss.insertSheet(CONFLICT_TAB_);
      sh.appendRow(["When", "TREE_ID", "Project", "Field", "Value replaced", "Value kept", "Sent by"]);
      sh.setFrozenRows(1); sh.getRange(1, 1, 1, 7).setFontWeight("bold");
    }
    const txt = function (v) { const t = String(v === null || v === undefined ? "" : v); return /^[=+]/.test(t) ? "'" + t : t; };
    const when = new Date(), by = who && who.name ? String(who.name) : "";
    sh.getRange(sh.getLastRow() + 1, 1, list.length, 7)
      .setValues(list.map(function (c) { return [when, c[0], c[1], c[2], txt(c[3]), txt(c[4]), by]; }));
  } catch (e) {}
}

/* ---- receipts ------------------------------------------------------------
   The app posts without being able to read the answer, so "sent" used to mean only
   "left the phone". Each send now carries a random number, and what became of each tree
   is written against it on the hidden SyncLog tab. The app asks for that number back,
   and marks nothing sent until it has the answer. Written LAST: no receipt means the
   work may not have been finished, and the app sends again. */
const SYNC_KEEP_ = 3000;
function syncRid_(r) { const t = String(r || ""); return /^[a-z0-9]{12,40}$/.test(t) ? t : ""; }
function syncReceipt_(rid, who, asked, each) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName(SYNC_LOG_);
    if (!sh) {
      sh = ss.insertSheet(SYNC_LOG_);
      sh.appendRow(["When", "Receipt", "By", "Detail (for the app; safe to ignore)"]);
      sh.setFrozenRows(1);
      try { sh.hideSheet(); } catch (e) {}
    }
    const got = {};
    each.forEach(function (x) { got[x[0]] = x; });
    const all = asked.filter(Boolean).map(function (id) { return got[id] || [id, 0]; });
    const txt = JSON.stringify(all), rows = [], when = new Date(), by = who && who.name ? String(who.name) : "";
    // A cell holds 50,000 characters. The leading ~ keeps a piece from reading as a formula.
    for (let i = 0; i < txt.length; i += 40000) rows.push([when, rid, by, "~" + txt.slice(i, i + 40000)]);
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, 4).setValues(rows);
    const extra = sh.getLastRow() - 1 - SYNC_KEEP_;
    if (extra > 500) sh.deleteRows(2, extra);
  } catch (e) {}
}
function syncReceipts_(want) {
  const out = {}, ask = {};
  String(want || "").split(",").slice(0, 40).forEach(function (r) { r = syncRid_(r.trim()); if (r) ask[r] = 1; });
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SYNC_LOG_);
  if (sh && sh.getLastRow() > 1) {
    const ids = sh.getRange(2, 2, sh.getLastRow() - 1, 1).getValues(), txt = {};
    ids.forEach(function (r, i) {
      if (ask[r[0]]) txt[r[0]] = (txt[r[0]] || "") + String(sh.getRange(i + 2, 4).getValue()).slice(1);
    });
    Object.keys(txt).forEach(function (k) { try { out[k] = JSON.parse(txt[k]); } catch (e) {} });
  }
  return { ok: true, receipts: out };
}
/* Trees on the Deleted tab and not in TREES, so a phone still holding one lets go of it
   instead of sending it back. */
function deletedIds_(live) {
  try {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Deleted");
    if (!sh || sh.getLastRow() < 2) return [];
    const iP = sheetCols_().indexOf("PROJECT"), n = sh.getLastRow() - 1;
    const ids = sh.getRange(2, 3, n, 1).getValues(), ps = iP >= 0 ? sh.getRange(2, iP + 3, n, 1).getValues() : [];
    const out = {};
    ids.forEach(function (r, i) {
      const id = String(r[0] || "").trim();
      if (id && !live[id] && paCan_(ps[i] ? ps[i][0] : "")) out[id] = 1;
    });
    return Object.keys(out);
  } catch (e) { return []; }
}
/* Which of these photographs the Photos tab holds, with a link. Names only. */
function photoHave_(names) {
  const want = String(names || "").split(",").map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 60);
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PHOTOS_INDEX), got = {};
  if (sh && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues()
    .forEach(function (r) { if (String(r[6] || "").trim()) got[String(r[0] || "").trim()] = 1; });
  return { ok: true, have: want.filter(function (n) { return got[n]; }) };
}

/* ---- a backup a day, the last thirty kept ---------------------------------
   Taken by the first thing any device sends each day, BEFORE that is written, so it is
   the Sheet as the day before left it. That needs no timer and no extra permission.
   A day when no device sends anything gets no copy, as nothing came in. To have one
   by the clock as well, add a daily trigger for nightlyBackup in the Apps Script
   editor: whichever comes first makes the day's copy. */
const NIGHTLY_KEEP = 30;
function nightlyBackup() { return nightlyIfDue_(); }
function nightlyIfDue_() {
  try {
    const props = PropertiesService.getScriptProperties();
    const day = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd").slice(0, 10);
    if (props.getProperty("NIGHTLY_DAY") === day) return false;
    if (Date.now() - Number(props.getProperty("NIGHTLY_TRY") || 0) < 3600000) return false;
    props.setProperty("NIGHTLY_TRY", String(Date.now()));
    try {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const it = DriveApp.getFoldersByName(BACKUP_FOLDER);
      const folder = it.hasNext() ? it.next() : DriveApp.createFolder(BACKUP_FOLDER);
      DriveApp.getFileById(ss.getId()).makeCopy(ss.getName() + "_nightly_" + day, folder);
      props.setProperty("NIGHTLY_DAY", day);
      nightlyPrune_(folder);
      return true;
    } catch (err) {
      ensureAuditSheet_().appendRow([new Date(), "Nightly backup failed", "", "", "", "script", String(err).slice(0, 200), ""]);
    }
  } catch (e) {}
  return false;
}
/* Only its own copies, by exact name, and to the Drive trash. A backup made before an
   archive, a recalculation or by hand is never touched. */
function nightlyPrune_(folder) {
  const mine = [], it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next(), m = /_nightly_(\d{4}-\d{2}-\d{2})$/.exec(f.getName());
    if (m) mine.push([m[1], f]);
  }
  mine.sort(function (a, b) { return a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0; });
  mine.slice(NIGHTLY_KEEP).forEach(function (x) { x[1].setTrashed(true); });
}

// Tint the health cell so a bad tree is visible at a glance in the Sheet.
function colourHealth_(sh, rowNum, cols, health) {
  const idx = cols.indexOf("HEALTH");
  if (idx < 0 || rowNum < 2) return;
  const shade = {
    "Good":              "#c8e6c9",
    "Satisfactory":      "#dcedc8",
    "Potential trouble": "#fff9c4",
    "Declining":         "#ffe0b2",
    "Death imminent":    "#ffccbc",
    "Dead":              "#ffcdd2",
    "Removed":           "#cfd8dc",
    "Stump":             "#d7ccc8",
    "Stump carving":     "#d7ccc8"
  }[String(health || "").trim()];
  try { sh.getRange(rowNum, idx + 1).setBackground(shade || null); } catch (_) {}
}

/* Deleted trees are MOVED, not destroyed.

   deleteRow on its own left nothing behind: a tap on a phone, ten seconds of Undo,
   and after that the only copy was in a backup. That is too sharp for survey data —
   a tree deleted by mistake on day one is not noticed until the report is being
   written, and by then the row has to be re-measured or invented.

   The whole row is copied to a "Deleted" tab with who deleted it and when, then
   removed from TREES. Restoring is a menu item. */
function ensureDeletedSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName("Deleted");
  const cols = ["DeletedAt", "DeletedBy"].concat(sheetCols_());
  if (!sh) {
    sh = ss.insertSheet("Deleted");
    sh.appendRow(cols);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, cols.length).setFontWeight("bold");
  }
  return sh;
}

function deleteTree_(data) {
  const id = String(data.TREE_ID || "").trim();
  if (!id) return json_({ ok: false, error: "TREE_ID required" });
  const sh = ensureTreeSheet_();
  if (sh.getLastRow() < 2) return json_({ ok: true, deleted: false });
  const cols = sheetCols_();
  const ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
  for (let r = 0; r < ids.length; r++) {
    if (String(ids[r][0]).trim() !== id) continue;
    const row = sh.getRange(r + 2, 1, 1, cols.length).getValues()[0];
    try {
      ensureDeletedSheet_().appendRow([new Date(), String(data.by || "app")].concat(row));
    } catch (err) {
      // If the copy fails the row STAYS. Losing it silently is the worse outcome.
      return json_({ ok: false, error: "could not archive the row: " + String(err).slice(0, 120) });
    }
    sh.deleteRow(r + 2);
    touchSummary_();
    return json_({ ok: true, deleted: true });
  }
  return json_({ ok: true, deleted: false });
}

/* Put one back, or all of them. The row goes back into TREES and is taken off the
   Deleted tab, so a tree is never in both places at once. */
function restoreDeletedMenu_() {
  const ui = SpreadsheetApp.getUi();
  const del = ensureDeletedSheet_();
  if (del.getLastRow() < 2) { ui.alert("Nothing has been deleted."); return; }
  const n = del.getLastRow() - 1;
  const r = ui.prompt("Restore deleted trees",
    n + " tree(s) on the Deleted tab.\n\n" +
    "Type a TREE_ID to put one back, or ALL to restore every one of them.\n" +
    "Leave blank to cancel.", ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const want = String(r.getResponseText() || "").trim();
  if (!want) return;

  const cols = sheetCols_();
  const sh = ensureTreeSheet_();
  const rows = del.getRange(2, 1, n, cols.length + 2).getValues();
  const have = {};
  if (sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues()
      .forEach(function (x) { have[String(x[0]).trim()] = 1; });
  }
  const keep = [], restored = [];
  rows.forEach(function (row) {
    const tree = row.slice(2);
    const id = String(tree[0] || "").trim();
    const take = (want.toUpperCase() === "ALL") || (id === want);
    if (!take || have[id]) { keep.push(row); return; }   // already back: leave it filed
    sh.appendRow(tree);
    restored.push(id);
  });
  if (!restored.length) { ui.alert("Nothing matched, or it is already back in TREES."); return; }

  del.getRange(2, 1, n, cols.length + 2).clearContent();
  if (keep.length) del.getRange(2, 1, keep.length, cols.length + 2).setValues(keep);
  try { rebuildSummary(); } catch (e) {}
  ensureAuditSheet_().appendRow([new Date(), "Restored deleted", "", restored.length, 0,
                                 Session.getActiveUser().getEmail() || "unknown",
                                 restored.join(", ").slice(0, 200), ""]);
  ui.alert(restored.length + " tree(s) restored:\n\n" + restored.join("\n"));
}

/* ------------------------------------------------------------------ *
 *  Reverse geocoding (free — built-in Maps service, no billing key)
 * ------------------------------------------------------------------ */

function reverseGeocode_(lat, lon) {
  const la = parseFloat(lat), lo = parseFloat(lon);
  if (!isFinite(la) || !isFinite(lo)) return "";
  try {
    const res = Maps.newGeocoder().reverseGeocode(la, lo);
    if (res && res.status === "OK" && res.results && res.results.length) {
      return shortAddress_(res.results[0].formatted_address);
    }
  } catch (_) {}   // quota exhausted or transient failure: leave blank, backfill later
  return "";
}

// "123 Yonge St, Aurora, ON L4G 1M1, Canada" -> "123 Yonge St, Aurora, ON"
function shortAddress_(full) {
  const parts = String(full || "").split(",").map(s => s.trim()).filter(Boolean);
  if (parts.length <= 2) return parts.join(", ");
  const prov = (parts[2] || "").replace(/\s+[A-Z]\d[A-Z]\s*\d[A-Z]\d$/i, "").trim();
  return [parts[0], parts[1], prov].filter(Boolean).join(", ");
}

function fillMissingAddresses() {
  const sh = ensureTreeSheet_();
  const ui = SpreadsheetApp.getUi();
  if (sh.getLastRow() < 2) { ui.alert("No trees yet."); return; }

  const cols = sheetCols_();
  const iAddr = cols.indexOf("ADDRESS"), iLat = cols.indexOf("LAT"), iLon = cols.indexOf("LON");
  const n = sh.getLastRow() - 1;
  const vals = sh.getRange(2, 1, n, cols.length).getValues();

  let filled = 0, attempted = 0, remaining = 0;
  const start = Date.now();
  for (let r = 0; r < n; r++) {
    if (String(vals[r][iAddr] || "").trim()) continue;
    if (attempted >= GEOCODE_BATCH_MAX || Date.now() - start > 260000) { remaining++; continue; }
    attempted++;
    const a = reverseGeocode_(vals[r][iLat], vals[r][iLon]);
    if (a) { sh.getRange(r + 2, iAddr + 1).setValue(a); filled++; }
    Utilities.sleep(120);   // stay well inside the service rate limit
  }
  ui.alert("Addresses filled: " + filled + " of " + attempted + " attempted." +
           (remaining ? "\n\n" + remaining + " still blank — run this again to continue." : ""));
}

/* ------------------------------------------------------------------ *
 *  Photos
 * ------------------------------------------------------------------ */

function photoFolder_() {
  const it = DriveApp.getFoldersByName(PHOTO_FOLDER);
  return it.hasNext() ? it.next() : DriveApp.createFolder(PHOTO_FOLDER);
}

// Save an uploaded (base64 data URL) photo to Drive. Idempotent: a filename that
// already exists is skipped, so re-backups from the phone cost nothing.
function addPhoto_(data) {
  const name = String(data.filename || "").trim();
  if (!name) return json_({ ok: false, error: "filename required" });

  const folder = photoFolder_();
  const existing = folder.getFilesByName(name);
  if (existing.hasNext()) {
    const f = existing.next();
    indexPhoto_(name, f.getUrl(), f.getId(), data);
    return json_({ ok: true, skipped: true, url: f.getUrl() });
  }

  const src = String(data.data || "");
  const comma = src.indexOf(",");
  const b64 = comma >= 0 ? src.slice(comma + 1) : src;
  const blob = Utilities.newBlob(Utilities.base64Decode(b64), "image/jpeg", name);
  const file = folder.createFile(blob);
  try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (_) {}

  indexPhoto_(name, file.getUrl(), file.getId(), data);
  return json_({ ok: true, url: file.getUrl() });
}

/* ONE photo back down, as a data URL.

   Schedule B — the photograph appendix — was built only from what was on the phone
   doing the building, so a report put together on the office machine, or on a second
   phone, or after the archive had been cleared, printed "not on this device" in place
   of the photographs. They are all on Drive; this hands one back.

   ONE AT A TIME on purpose. A base64 photo is most of a megabyte, and the appendix
   for a phase can be hundreds — fetching them together is the memory fault that was
   closing the app on the phones. */
/* FINDING ONE PHOTOGRAPH, THREE WAYS.

   getFilesByName on the photo folder was the only lookup, and it fails in two ways
   that are invisible from the Sheet:

     DriveApp.getFoldersByName RETURNS TRASHED FOLDERS, and returns whichever it
     likes first when more than one folder carries the name. A second "Street Tree
     Photos" appearing anywhere in the Drive — created by hand, restored from a
     backup, shared in — silently becomes the folder every lookup uses.

     A PHOTOGRAPH MOVED OUT OF THE FOLDER is then unreachable, even though the Sheet
     still holds a working link straight to it.

   The Photos index tab already records the Drive FILE ID of everything ever
   uploaded, and an id does not care which folder the file is sitting in. So: the
   folder first, then the id from the index, then the whole Drive by name. */
function photoFile_(fn) {
  if (!fn) return null;
  try {
    const it = photoFolder_().getFilesByName(fn);
    while (it.hasNext()) { const f = it.next(); if (!f.isTrashed()) return f; }
  } catch (e) {}
  const byId = photoFileById_(fn);
  if (byId) return byId;
  try {
    const any = DriveApp.getFilesByName(fn);
    while (any.hasNext()) { const f = any.next(); if (!f.isTrashed()) return f; }
  } catch (e) {}
  return null;
}
function photoFileById_(fn) {
  try {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PHOTOS_INDEX);
    if (!sh || sh.getLastRow() < 2) return null;
    const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 8).getValues();
    for (let r = rows.length - 1; r >= 0; r--) {          // the newest row wins
      if (String(rows[r][0]).trim() !== fn) continue;
      const id = String(rows[r][7] || "").trim();
      if (!id) return null;
      try { const f = DriveApp.getFileById(id); return (f && !f.isTrashed()) ? f : null; }
      catch (e) { return null; }
    }
  } catch (e) {}
  return null;
}
/* NOTHING HERE MAY THROW. doGet catches an exception and returns it as the whole
   reply, so one bad photograph used to look to the app exactly like "no photograph",
   and the reason never reached the screen. Every failure now comes back named. */
/* SENDING A THUMBNAIL WHEN A THUMBNAIL IS WHAT IS WANTED.

   This is the thing that made the photographs fail on the desktop and nowhere else.
   A phone that took a photograph has it in its own store and never asks; every other
   machine has to fetch it, and the only thing on offer was the FULL-SIZE IMAGE. A
   596 kB photograph is about 795 kB once base64 has had it, handed back as a <script>
   for the browser to parse, after Apps Script has read the blob and encoded it — for
   a picture displayed at 46 pixels across. Past the app's patience often enough that
   "timed out" was the normal answer, and the app dutifully reported it.

   Drive already holds a thumbnail of every image it stores. getThumbnail() returns it
   for about a hundredth of the bytes and none of the encoding work, which turns a
   twenty-five second wait into well under one. The full image is still there for the
   viewer and for Schedule B, where it is worth waiting for and where there is a
   progress line to say so.

   Falls back to the full image whenever Drive has no thumbnail for a file — some
   uploads never get one — so a missing thumbnail is slow rather than broken. */
function photoData_(name, opt) {
  const fn = String(name || "").trim();
  if (!fn) return { ok: false, error: "name required" };
  try {
    const file = photoFile_(fn);
    if (!file) return { ok: false, error: "not in the Drive folder, the photo index or anywhere in the Drive" };

    /* A PHOTOGRAPH SIZED FOR THE PAGE IT IS GOING ON.

       Chris: "when building the Schedule B it is very slow... it takes a while to do
       each photo."

       A Schedule B page is 10 x 7.5 in at 200 dpi, so the box a photograph lands in
       is about 1880 x 1280. A phone photograph is around 4000 x 3000 — twenty-one
       times the pixels — and this used to send every one of them WHOLE, base64, which
       is a third bigger again. A hundred and fifty-seven of those is most of a
       gigabyte over JSONP, one at a time, to print pictures that end up 1880 px wide.

       Drive will render a file at a given width. Asking for that costs one fetch here
       and saves the bulk of the transfer there.

       IT FALLS THROUGH ON ANY DOUBT. A file with no rendering, a non-200, a reply that
       is not an image, anything thrown — all of them drop to the full blob below, so
       the worst case is exactly what happened before. */
    const want = Math.max(0, Math.min(4000, Number((opt && opt.max) || 0)));
    if (want) {
      try {
        const r = UrlFetchApp.fetch(
          "https://drive.google.com/thumbnail?id=" + file.getId() + "&sz=w" + want,
          { headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() },
            muteHttpExceptions: true, followRedirects: true });
        if (r.getResponseCode() === 200) {
          const rb = r.getBlob();
          const ct = String(rb.getContentType() || "");
          const by = rb.getBytes();
          /* Sized only counts if it is genuinely an image AND genuinely smaller —
             a "rendering" that came back bigger than the original is not a saving. */
          if (ct.indexOf("image/") === 0 && by.length > 1024) {
            const full = file.getSize();
            if (!full || by.length < full) {
              return { ok: true, name: fn, bytes: by.length, thumb: false, sized: want,
                       data: "data:" + ct + ";base64," + Utilities.base64Encode(by) };
            }
          }
        }
      } catch (e) { /* fall through to the full image */ }
    }

    if (opt && opt.thumb) {
      try {
        const th = file.getThumbnail();
        if (th) {
          const tb = th.getBytes();
          if (tb.length) return { ok: true, name: fn, bytes: tb.length, thumb: true,
            data: "data:" + (th.getContentType() || "image/jpeg") + ";base64," +
                  Utilities.base64Encode(tb) };
        }
      } catch (e) { /* no thumbnail for this one — fall through to the full image */ }
    }

    const blob = file.getBlob();
    const bytes = blob.getBytes();
    /* A JSONP reply is a <script> the browser has to parse. Base64 is a third bigger
       again, so a photograph that was never shrunk on the way up is refused with its
       size rather than timing the app out with no explanation. */
    if (bytes.length > 24 * 1024 * 1024)
      return { ok: false, error: "too large to send: " + Math.round(bytes.length / 1048576) + " MB" };
    return { ok: true, name: fn, bytes: bytes.length, thumb: false,
             data: "data:" + (blob.getContentType() || "image/jpeg") + ";base64," +
                   Utilities.base64Encode(bytes) };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}
/* EVERYTHING THE APP CANNOT SEE FROM THE OUTSIDE, in one reply: which deployment is
   actually running, how many folders answer to the photo folder's name and which one
   is being used, and — for one named photograph — whether it is there and how it was
   found. This exists because "the photo does not show" had four possible causes and
   the app could distinguish none of them. */
/* THIS HAS TO BE FAST, and the first version was not.

   It walked up to two thousand files in the photo folder to report a count, and then
   looked one photograph up THREE SEPARATE TIMES — once in the folder, once through
   the Photos index (which reads the whole tab), and once more through photoFile_,
   which repeats both of those and then searches the entire Drive. On a folder with
   several hundred photographs that is comfortably past the thirty seconds the app
   waits, so the reply never arrived and the screen said "The Sheet did not answer" —
   which is the least useful thing it could have said, on the one screen whose whole
   job is to say what is wrong.

   Now: the folder count is a cheap query, the file walk is OFF unless asked for, and
   the photograph is looked for ONCE, stopping at the first place it is found. */
function photoCheck_(name, opt) {
  const out = { ok: true, build: GS_BUILD, folder: PHOTO_FOLDER };
  try {
    let n = 0, trashed = 0;
    const it = DriveApp.getFoldersByName(PHOTO_FOLDER);
    while (it.hasNext() && n < 25) { const f = it.next(); n++; if (f.isTrashed()) trashed++; }
    out.folders = n;
    out.trashedFolders = trashed;
    const folder = photoFolder_();
    out.usingFolderId = folder.getId();
    out.usingTrashed = folder.isTrashed();
    /* Counting the folder is the slowest thing here and the least useful, so it is
       only done when the screen asks for it, and it stops at 400. */
    if (opt && opt.count) {
      let files = 0;
      const fit = folder.getFiles();
      while (fit.hasNext() && files < 400) { fit.next(); files++; }
      out.filesInFolder = files;
      out.filesCapped = files >= 400;
    }
  } catch (e) { out.folderError = String(e).slice(0, 160); }

  const fn = String(name || "").trim();
  if (fn) {
    out.asked = fn;
    try {
      let f = null;
      const itf = photoFolder_().getFilesByName(fn);
      while (itf.hasNext()) { const x = itf.next(); if (!x.isTrashed()) { f = x; out.foundBy = "the photo folder"; break; } }
      if (!f) { f = photoFileById_(fn); if (f) out.foundBy = "the photo index (it has been moved out of the folder)"; }
      if (!f) {
        const any = DriveApp.getFilesByName(fn);
        while (any.hasNext()) { const x = any.next(); if (!x.isTrashed()) { f = x; out.foundBy = "elsewhere in the Drive (it has been moved)"; break; } }
      }
      out.found = !!f;
      if (f) out.bytes = f.getSize(); else out.foundBy = "";
    } catch (e) { out.lookupError = String(e).slice(0, 160); }
  }
  return out;
}

function indexPhoto_(name, url, id, data) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(PHOTOS_INDEX);
  if (!sh) {
    sh = ss.insertSheet(PHOTOS_INDEX);
    sh.appendRow(["Filename", "TREE_ID", "Cruiser", "Taken", "LAT", "LON", "Link", "FileID"]);
    sh.setFrozenRows(1);
  }
  if (sh.getLastRow() > 1) {
    const names = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    for (let r = 0; r < names.length; r++) if (names[r][0] === name) return;   // already indexed
  }
  sh.appendRow([name, (data && data.tree) || "", (data && data.cruiser) || "",
                (data && data.time) || new Date(), (data && data.lat) || "", (data && data.lon) || "",
                url, id]);
}

function resolvePhotoUrls_(photosField) {
  const names = String(photosField || "").split(/[;,]/).map(s => s.trim()).filter(Boolean);
  if (!names.length) return [];
  /* The SAME lookup the photograph itself goes through. These used to be two
     different searches, so the Sheet could hold a working link to a photograph the
     app was then told did not exist. */
  const out = [];
  names.forEach(n => { const f = photoFile_(n); if (f) out.push(f.getUrl()); });
  return out;
}

function photoLinksFor_(photosField) { return resolvePhotoUrls_(photosField).join("; "); }

function photoRichText_(photosField) {
  const names = String(photosField || "").split(/[;,]/).map(s => s.trim()).filter(Boolean);
  const urls = resolvePhotoUrls_(photosField);
  if (!urls.length) return SpreadsheetApp.newRichTextValue().setText("").build();
  if (urls.length === 1) {
    return SpreadsheetApp.newRichTextValue().setText("Photo").setLinkUrl(urls[0]).build();
  }
  const labels = urls.map((u, i) => "Photo " + (i + 1));
  const text = labels.join(" · ");
  const b = SpreadsheetApp.newRichTextValue().setText(text);
  let pos = 0;
  labels.forEach((lab, i) => {
    b.setLinkUrl(pos, pos + lab.length, urls[i]);
    pos += lab.length + 3;
  });
  return b.build();
}

function rebuildPhotoLinks() {
  const sh = ensureTreeSheet_();
  if (sh.getLastRow() < 2) return;
  const cols = sheetCols_();
  const iPh = cols.indexOf("PHOTOS"), iLi = cols.indexOf("PHOTO_LINKS");
  const n = sh.getLastRow() - 1;
  const photos = sh.getRange(2, iPh + 1, n, 1).getValues();
  for (let r = 0; r < n; r++) {
    const p = photos[r][0];
    if (!String(p || "").trim()) continue;
    try { sh.getRange(r + 2, iLi + 1).setRichTextValue(photoRichText_(p)); } catch (_) {}
  }
  SpreadsheetApp.getActive().toast("Photo links rebuilt");
}

/* ------------------------------------------------------------------ *
 *  Species list
 * ------------------------------------------------------------------ */

function ensureSpeciesSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SPECIES_SHEET);
  if (!sh) {
    sh = ss.insertSheet(SPECIES_SHEET);
    sh.appendRow(["Common name", "Added", "i-Tree type", "Botanical name", "Family", "Genus"]);
    sh.setFrozenRows(1);
    sh.setColumnWidth(1, 260);
  }
  if (String(sh.getRange(1, 4).getValue() || "").trim() === "") {
    sh.getRange(1, 4).setValue("Botanical name").setFontWeight("bold");
    sh.setColumnWidth(4, 240);
    sh.getRange(1, 4).setNote("Genus and species. Fill this in and the app stamps it on every tree.\n" +
      "Tree Tools > Fill botanical names seeds the GENUS only, because a common name\n" +
      "rarely identifies the species and a guessed binomial is worse than a blank.");
  }
  if (String(sh.getRange(1, 5).getValue() || "").trim() === "") {
    sh.getRange(1, 5, 1, 2).setValues([["Family", "Genus"]]).setFontWeight("bold");
    sh.setColumnWidth(5, 150); sh.setColumnWidth(6, 150);
  }
  /* NATIVE OR NOT, recorded once per species rather than once per tree.
     Richmond Hill's replacement procedure asks a different question of a native
     tree than of an exotic one, and nothing in this app knew which was which. It
     belongs here: it is a fact about the species, it is the arborist's call, and
     once answered it is answered for every project.

     Seeded ONLY for the four species the Town's own procedure names, because those
     are not a judgement anyone has to make. Everything else is left blank for Chris
     to answer, and the replacements worksheet says how many are still unanswered
     rather than guessing. */
  if (String(sh.getRange(1, 7).getValue() || "").trim() === "") {
    sh.getRange(1, 7).setValue("Native (Y/N)").setFontWeight("bold");
    sh.setColumnWidth(7, 130);
    sh.getRange(1, 7).setNote(
      "Y if the species is native to Ontario, N if it is exotic / non-native.\n\n" +
      "Richmond Hill's replacement procedure counts them differently: an exotic over\n" +
      "20 cm in fair to good condition earns ONE replacement; a native earns a number\n" +
      "set by its DBH class. Left blank, a tree is counted on the native table, which\n" +
      "is the cautious way round, and the REPLACEMENTS worksheet says how many\n" +
      "species are still unanswered.");
    const seed = { "european buckthorn":"N", "norway maple":"N", "scots pine":"N",
                   "manitoba maple":"Y" };
    const last = sh.getLastRow();
    if (last > 1) {
      const names = sh.getRange(2, 1, last - 1, 1).getValues();
      const out = names.map(function (r) {
        const k = String(r[0] || "").trim().toLowerCase();
        return [seed[k] || ""];
      });
      sh.getRange(2, 7, out.length, 1).setValues(out);
    }
  }
  // Older sheets were created with two columns; add the third in place.
  if (String(sh.getRange(1, 3).getValue() || "").trim() === "") {
    sh.getRange(1, 3).setValue("i-Tree type").setFontWeight("bold");
    sh.getRange(1, 3).setNote("BDL/BDM/BDS broadleaf deciduous, BEL/BEM/BES broadleaf evergreen,\n" +
      "CEL/CEM/CES conifer evergreen, CDL/CDM/CDS conifer deciduous.\n" +
      "Third letter is mature height: L >15 m, M 7.6-15 m, S <7.6 m.\n\n" +
      "Edit any cell here and it becomes the authority — the app uses this value.\n" +
      "Blank cells are filled by Tree Tools > Fill i-Tree codes.");
  }
  return sh;
}

/* The same classifier the app uses, kept here so the Species tab can be filled and
   kept current from the Sheet side. A value already in the cell is never overwritten:
   an edit made here is the authority. */
const ITREE_RULES_GS = [
  [/larch|tamarack/i, "CDL"], [/dawn ?redwood|metasequoia/i, "CDL"], [/bald ?cypress|taxodium/i, "CDL"],
  [/ginkgo|maidenhair ?tree/i, "BDL"],
  [/holly\b|ilex/i, "BES"], [/boxwood|buxus/i, "BES"], [/rhododendron|azalea/i, "BES"],
  [/mugo|dwarf pine/i, "CES"], [/\byew\b|taxus/i, "CES"], [/juniper/i, "CES"],
  [/cedar|arborvitae|thuja|cypress|chamaecyparis/i, "CEM"], [/hemlock/i, "CEL"],
  [/spruce|\bfir\b|douglas|pine\b/i, "CEL"],
  [/chestnut|cucumber ?tree|\boak\b|beech|linden|basswood|lime\b|\belm\b|maple|ash\b|poplar|cottonwood|aspen|willow|walnut|butternut|hickory|pecan|hackberry|nettle ?tree|coffee ?tree|tulip ?tree|sweet ?gum|plane|sycamore|honey ?locust|black ?locust|horse.?chestnut|buckeye|catalpa|zelkova|corktree|kentucky|liquidambar|silver ?maple/i, "BDL"],
  [/birch|hornbeam|ironwood|hop ?hornbeam|mountain ?ash|rowan|whitebeam|katsura|black ?gum|tupelo|yellowwood|pagoda|mulberry|alder|\bpear\b|persimmon|sassafras|hardy ?rubber|rubber ?hardy|wingnut|goldenrain|osage|amur ?maackia|maackia|hop ?tree|sugarberry|tree ?of ?heaven|ailanthus|turkish ?hazel/i, "BDM"],
  [/crab ?apple|\bapple\b|cherry|plum|apricot|peach|nectarine|almond|paw ?paw|nannyberry|russian ?olive|tamarix|tamarisk|red ?bud|chokeberry|elderberry|blueberry|currant|caragana|potentilla|weigela|forsythia|mock ?orange|snowberry|willow ?leaf|sea ?buckthorn|standard\b|seven.?son|euonymos|euonymus|spicebush|filbert|hazel\b|prunus|viburum|viburnum|witch.?hazel|hamamelis|hawthorn|serviceberry|juneberry|magnolia|redbud|dogwood|lilac|goldenchain|fringe ?tree|smoke ?tree|corylus|spindle|elder|sumac|buckthorn|spirea|spiraea|hydrangea|cotoneaster|honeysuckle|privet|barberry|\brose\b|ninebark|beauty ?bush|buffalo ?berry|buttonbush|shrub/i, "BDS"]
];
const COMPACT_FORM_GS = /fastigiat|columnar|column\b|pyramidal|obelisk|sentry|spire|skyrocket|pencil|upright|narrow|slender|sentinel|tower|stately|dwarf|globe|globosum|globosa|compact|nana|\bmini|bush form|umbrella/i;

function itreeFor_(name) {
  const nm = String(name || "");
  let code = "";
  for (let i = 0; i < ITREE_RULES_GS.length; i++) {
    if (ITREE_RULES_GS[i][0].test(nm)) { code = ITREE_RULES_GS[i][1]; break; }
  }
  if (!code) return "";
  if (COMPACT_FORM_GS.test(nm)) {           // mature size drops for a compact cultivar
    const drop = { L: "M", M: "S", S: "S" };
    code = code.slice(0, 2) + drop[code.charAt(2)];
  }
  return code;
}

function fillITreeCodesMenu_() {
  const ui = SpreadsheetApp.getUi();
  const r = fillITreeCodes_();
  if (!r.ok) { ui.alert(r.error); return; }
  ui.alert("i-Tree codes\n\nFilled: " + r.filled + "\nAlready set, left alone: " + r.kept +
           (r.none ? "\nNo code could be worked out: " + r.none : "") +
           "\n\nEdit any cell to override it — the app uses whatever is in this column.");
}

/* The work without the dialogs, so the same code answers the menu and the app. */
function fillITreeCodes_() {
  const sh = ensureSpeciesSheet_();
  if (sh.getLastRow() < 2) return { ok: false, error: "Seed the species list first." };
  const n = sh.getLastRow() - 1;
  const names = sh.getRange(2, 1, n, 1).getValues();
  const codes = sh.getRange(2, 3, n, 1).getValues();
  let filled = 0, kept = 0, none = 0;
  for (let r = 0; r < n; r++) {
    if (String(codes[r][0] || "").trim()) { kept++; continue; }   // never overwrite an edit
    const c = itreeFor_(names[r][0]);
    codes[r][0] = c;
    if (c) filled++; else none++;
  }
  sh.getRange(2, 3, n, 1).setValues(codes);
  return { ok: true, filled: filled, kept: kept, none: none };
}

// Species name -> i-Tree code, for the app to pull.
/* Family, genus and botanical name for all 605 entries, from the species list
   supplied for this project. Families are given in their current APG placement,
   which differs from some older lists: Tilia is Malvaceae not Tiliaceae, Celtis is
   Cannabaceae, and Aesculus and Acer are both Sapindaceae since Hippocastanaceae
   and Aceraceae were merged into it. Species epithets are lower case as the code
   of nomenclature requires.

   A common name that identifies only a genus carries "sp." rather than a guessed
   species, and two entries that are not taxa at all ("Fruit Tree - Apple Or
   Cherry") carry a family only. */
const TAXONOMY_SEED = [
["Accolade Elm","Ulmaceae","Ulmus","Ulmus americana 'Accolade'"],
["Alberta Spruce","Pinaceae","Picea","Picea glauca 'Conica'"],
["Alder sp.","Betulaceae","Alnus","Alnus sp."],
["Alexandrina Magnolia","Magnoliaceae","Magnolia","Magnolia x soulangeana 'Alexandrina'"],
["Algonquin Pillar Swiss Stone Pine","Pinaceae","Pinus","Pinus cembra 'Algonquin pillar'"],
["Almond Leaf Willow","Salicaceae","Salix","Salix triandra 'Black Maul'"],
["American Basswood","Malvaceae","Tilia","Tilia americana"],
["American Beech","Fagaceae","Fagus","Fagus grandifolia"],
["American Chestnut Chinese Hybrid","Fagaceae","Castanea","Castanea x dentata"],
["American Elderberry","Adoxaceae","Sambucus","Sambucus canadensis"],
["American Elm","Ulmaceae","Ulmus","Ulmus americana"],
["American Elm 'Princeton'","Ulmaceae","Ulmus","Ulmus americana"],
["American Hazelnut","Betulaceae","Corylus","Corylus americana"],
["American Hornbeam","Betulaceae","Ostrya","Ostrya virginiana"],
["American Linden","Malvaceae","Tilia","Tilia americana"],
["American Plum","Rosaceae","Prunus","Prunus americana"],
["American Sycamore","Sapindaceae","Acer","Acer pseudoplatanus"],
["American Wild Plum","Rosaceae","Prunus","Prunus americana 'American wild plum'"],
["Americana Willow","Salicaceae","Salix","Salix x 'Americana'"],
["Amur Corktree","Rutaceae","Phellodendron","Phellodendron amurense"],
["Amur Honeysuckle","Caprifoliaceae","Lonicera","Lonicera maackii"],
["Amur Maple","Sapindaceae","Acer","Acer ginnala"],
["Apple sp.","Rosaceae","Malus","Malus sp."],
["Aristocrat Ornamental Pear","Rosaceae","Pyrus","Pyrus calleryana 'Aristocrat'"],
["Armstrong Red Maple","Sapindaceae","Acer","Acer rubrum 'Armstrong'"],
["Arnold Sentinel Austrian Pine","Pinaceae","Pinus","Pinus nigra 'Arnold Sentinel'"],
["Arroyo Willow","Salicaceae","Salix","Salix lasiolepis"],
["Ash sp.","Oleaceae","Fraxinus","Fraxinus sp."],
["Aurea American Elderberry","Adoxaceae","Sambucus","Sambucus canadensis 'Aurea American elderberry'"],
["Austrian Pine","Pinaceae","Pinus","Pinus nigra"],
["Autumn Blaze Freeman Maple","Sapindaceae","Acer","Acer freemanii 'Autumn blaze'"],
["Autumn Blaze Maple","Sapindaceae","Acer","Acer platanoides 'Autumn blaze'"],
["Autumn Blaze Norway Maple","Sapindaceae","Acer","Acer platanoides 'Autumn blaze'"],
["Autumn Fantasy Freeman Maple","Sapindaceae","Acer","Acer saccharinum 'Autumn Fantasy freeman maple'"],
["Baby's Breath Spirea","Rosaceae","Spiraea","Spiraea x bumalda"],
["Balkan Maple","Sapindaceae","Acer","Acer hyrcanum"],
["Balsam Fir","Pinaceae","Abies","Abies balsamea"],
["Balsam Poplar","Salicaceae","Populus","Populus balsamifera"],
["Barberry","Berberidaceae","Berberis","Berberis sp. (e.g., thunbergii)"],
["Basswood","Malvaceae","Tilia","Tilia americana"],
["Beaked Hazelnut","Betulaceae","Corylus","Corylus cornuta"],
["Beauty Bush","Caprifoliaceae","Linnaea","Linnaea amabilis"],
["Beech sp.","Fagaceae","Fagus","Fagus sp."],
["Belgian Red Willow","Salicaceae","Salix","Salix fragilis 'Belgian red'"],
["Betty Saucer Magnolia","Magnoliaceae","Magnolia","Magnolia x soulangeana 'Betty'"],
["Bigtooth Maple","Sapindaceae","Acer","Acer grandidentatum"],
["Bing Cherry","Rosaceae","Prunus","Prunus avium"],
["Birch","Betulaceae","Betula","Betula sp."],
["Bitternut Hickory","Juglandaceae","Carya","Carya cordiformis"],
["Black Alder","Betulaceae","Alnus","Alnus glutinosa"],
["Black Ash","Oleaceae","Fraxinus","Fraxinus nigra"],
["Black Cedar","Cupressaceae","Thuja","Thuja occidentalis 'Nigra'"],
["Black Cherry","Rosaceae","Prunus","Prunus serotina"],
["Black Chokecherry","Rosaceae","Aronia","Aronia melanocarpa"],
["Black Gum","Cornaceae","Nyssa","Nyssa sylvatica"],
["Black Lace Elderberry","Adoxaceae","Sambucus","Sambucus nigra \u2018Eva\u2019"],
["Black Locust","Fabaceae","Robinia","Robinia pseudoacacia"],
["Black Locust Purple Robe","Fabaceae","Robinia","Robinia pseudoacacia 'Purple robe'"],
["Black Maple","Sapindaceae","Acer","Acer nigrum"],
["Black Mulberry","Moraceae","Morus","Morus nigra"],
["Black Pussy Willow","Salicaceae","Salix","Salix gracilistyla 'Melanostachys'"],
["Black Spruce","Pinaceae","Picea","Picea mariana"],
["Black Walnut","Juglandaceae","Juglans","Juglans nigra"],
["Blackice Plum","Rosaceae","Prunus","Prunus x \u2018Blackice\u2019"],
["Blue Ash","Oleaceae","Fraxinus","Fraxinus quadrangulata"],
["Blue Beech","Betulaceae","Carpinus","Carpinus caroliniana"],
["Blue Spruce","Pinaceae","Picea","Picea pungens"],
["Blue Spruce, var \"hoopsii\"","Pinaceae","Picea","Picea pungens \u2018Hoopsii\u2019"],
["Bottlebrush Buckeye","Sapindaceae","Aesculus","Aesculus parviflora"],
["Bowhall Maple","Sapindaceae","Acer","Acer rubrum 'Bowhall'"],
["Bowhall Red Maple","Sapindaceae","Acer","Acer rubrum 'Bowhall'"],
["Bradford Ornamental Pear","Rosaceae","Pyrus","Pyrus calleryana 'Bradford'"],
["Bradford Pear","Rosaceae","Pyrus","Pyrus calleryana \u2018Bradford\u2019"],
["Brandywine Crabapple","Rosaceae","Malus","Malus sp. 'Brandywine'"],
["Brandywine Maple","Sapindaceae","Acer","Acer rubrum"],
["Brandywine Red Maple","Sapindaceae","Acer","Acer rubrum 'Brandywine'"],
["Briotti Red Horse Chestnut","Sapindaceae","Aesculus","Aesculus x carnea"],
["Buckthorn","Rhamnaceae","Rhanmus","Rhanmus sp."],
["Buffalo Berry","Elaeagnaceae","Shepherdia","Shepherdia argentea"],
["Bur Oak","Fagaceae","Quercus","Quercus macrocarpa"],
["Bur Oak - Foundation Tree","Fagaceae","Quercus","Quercus macrocarpa"],
["Bur Oak Stump Carving","Fagaceae","Quercus","Quercus macrocarpa"],
["Burgundy Crabapple","Rosaceae","Malus","Malus burgundy"],
["Butterfly Magnolia","Magnoliaceae","Magnolia","Magnolia butterfly 'M. acuminata x M. denudata'"],
["Butternut","Juglandaceae","Juglans","Juglans cinerea"],
["Butternut Hickory","Juglandaceae","Juglans","Juglans cinerea"],
["Canada Plum","Rosaceae","Prunus","Prunus nigra"],
["Capital Ornamental Pear","Rosaceae","Pyrus","Pyrus calleryana"],
["Cardinal Red Mountain Ash","Rosaceae","Sorbus","Sorbus aucuparia 'Cardinal'"],
["Cardinal Royal Mountain Ash","Rosaceae","Sorbus","Sorbus aucuparia 'Cardinal royal'"],
["Carpathian Walnut","Juglandaceae","Juglans","Juglans regia"],
["Caspian Honey Locust","Fabaceae","Gleditsia","Gleditsia caspica"],
["Celebration Maple","Sapindaceae","Acer","Acer x freemanii"],
["Chantecleer Pear","Rosaceae","Pyrus","Pyrus calleryana 'Chanticleer'"],
["Chanticleer Pear","Rosaceae","Pyrus","Pyrus calleryana 'Chanticleer'"],
["Cherry Birch","Betulaceae","Betula","Betula lenta"],
["Cherry Plum","Rosaceae","Prunus","Prunus cerasifera"],
["Cherry sp.","Rosaceae","Prunus","Prunus sp."],
["Chess-apple Whitebeam","Rosaceae","Sorbus","Sorbus aria 'Whitebeam'"],
["Chinese Catalpa","Bignoniaceae","Catalpa","Catalpa ovata"],
["Chinese Elm","Ulmaceae","Ulmus","Ulmus parvifolia"],
["Chinese Mountain Ash","Rosaceae","Sorbus","Sorbus hupehensis"],
["Chinese Paper Birch","Betulaceae","Betula","Betula albo-sinensis"],
["Chinese Pear","Rosaceae","Pyrus","Pyrus pyrifolia"],
["Chinese Wingnut","Juglandaceae","Pterocarya","Pterocarya fraxinifolia"],
["Chinkapin Oak","Fagaceae","Quercus","Quercus muehlenbergii"],
["Chinquapin Oak","Fagaceae","Quercus","Quercus muehlenbergii"],
["Choke Cherry","Rosaceae","Prunus","Prunus virginiana"],
["Cinquefoil Crabapple","Rosaceae","Malus","Malus sp."],
["Cockspur Hawthorn","Rosaceae","Crataegus","Crataegus crus-galli"],
["Columnar Crabapple","Rosaceae","Malus","Malus jefspire 'Jefspire'"],
["Columnar Dark Leaved Beech","Fagaceae","Fagus","Fagus sylvatica 'Dawyck Purple '"],
["Columnar Elm","Ulmaceae","Ulmus","Ulmus columella"],
["Columnar English Oak","Fagaceae","Quercus","Quercus robur 'Fastigiata'"],
["Columnar Norway Maple","Sapindaceae","Acer","Acer platanoides 'Columnare'"],
["Columnar Ornamental Pear","Rosaceae","Pyrus","Pyrus calleryana"],
["Columnar Regal Prince Oak","Fagaceae","Quercus","Quercus regal prince"],
["Columnar Tulip Tree","Magnoliaceae","Liriodendron","Liriodendron tulipifera - Fastigiata"],
["Columnar White Cedar","Cupressaceae","Thuja","Thuja occidentalis ''Fastigiata''"],
["Columnar White Oak","Fagaceae","Quercus","Quercus robur 'Fastigiata'"],
["Common Buttonbush","Rubiaceae","Cephalanthus","Cephalanthus occidentalis"],
["Common Lilac","Oleaceae","Syringa","Syringa sp."],
["Common Witch Hazel","Hamamelidaceae","Hamamelis","Hamamelis virginiana"],
["Concolor Fir","Pinaceae","Abies","Abies concolor"],
["Copper Beech","Fagaceae","Fagus","Fagus sylvatica"],
["Copper Curls Lilac","Oleaceae","Syringa","Syringa copper curls"],
["Coral Bark Willow","Salicaceae","Salix","Salix alba 'Britzensis'"],
["Corkscrew Mulberry","Moraceae","Morus","Morus alba"],
["Corkscrew Willow","Salicaceae","Salix","Salix matsudana"],
["Cornelian Cherry Dogwood","Cornaceae","Cornus","Cornus mas"],
["Corylus Santiam","Betulaceae","Corylus","Corylus santiam 'Santium'"],
["Cotoneaster","Rosaceae","Cotoneaster","Cotoneaster sp."],
["Crabapple","Rosaceae","Malus","Malus sp. 'Crabapple'"],
["Crimean Linden","Malvaceae","Tilia","Tilia euchlora 'T. cordata x T. dasystyla'"],
["Crimson Cloud Hawthorn","Rosaceae","Crataegus","Crataegus laevigata 'Superba'"],
["Crimson King Norway Maple","Sapindaceae","Acer","Acer platanoides 'Crimson King'"],
["Crimson Sunset Maple","Sapindaceae","Acer","Acer truncatum 'Crimson sunset'"],
["Cucumber Magnolia","Magnoliaceae","Magnolia","Magnolia acuminata"],
["Cucumber Tree","Magnoliaceae","Magnolia","Magnolia acuminata"],
["Cully Birch","Betulaceae","Betula","Betula nigra 'Cully'"],
["Cut-leaf Crabapple","Rosaceae","Malus","Malus trilobata"],
["Dappled Dawn Lilac","Oleaceae","Syringa","Syringa vulgaris 'Dappled Dawn'"],
["Dappled Willow","Salicaceae","Salix","Salix integra 'Hakuro-Nishiki'"],
["Dark Crabapple","Rosaceae","Malus","Malus dark 'Dark'"],
["Dark Leaved Willow","Salicaceae","Salix","Salix myrsinifolia"],
["Dasyados Willow","Salicaceae","Salix","Salix dasyados"],
["David's Maple","Sapindaceae","Acer","Acer davidii"],
["Dawn Redwood","Cupressaceae","Metasequoia","Metasequoia glyptostroboides"],
["Dawyck Beech","Fabaceae","Fagus","Fagus sylvatica 'Dawyck'"],
["Dawyck Copper Beech","Fabaceae","Fagus","Fagus sylvatica 'Dawyck purpurea'"],
["Dawyck Golden Beech","Fabaceae","Fagus","Fagus sylvatica 'Dawyck gold'"],
["Dawyck Purple Beech","Fagaceae","Fagus","Fagus sylvatica 'Dawyck purple'"],
["Dawyck Purple Columnar Beech","Fabaceae","Fagus","Fagus sylvatica 'Dawyck purple'"],
["Dicks Green Willow","Salicaceae","Salix","Salix purpurea 'Dicks green'"],
["Dieckii Maple","Sapindaceae","Acer","Acer platanoides \u2018Dieckii\u2019"],
["Dogwood","Cornaceae","Cornus","Cornus alternifolia"],
["Dolgo Crabapple","Rosaceae","Malus","Malus sp. 'Dolgo'"],
["Dolgo Flowering Crabapple","Rosaceae","Malus","Malus dolgo"],
["Donald Wyman Crabapple","Rosaceae","Malus","Malus sp. 'Donald Wyman'"],
["Douglas Fir","Pinaceae","Pseudotsuga","Pseudotsuga menziesii"],
["Drummond Red Maple","Sapindaceae","Acer","Acer rubrum 'drummondii'"],
["Dwarf Apple - Frostbite","Rosaceae","Malus","Malus domestica \u2018Frostbite\u2019"],
["Dwarf European Pear - Magness","Rosaceae","Pyrus","Pyrus communis \u2018Magness\u2019"],
["Dwarf Honeysuckle","Caprifoliaceae","Lonicera","Lonicera xylosteum"],
["Dwarf Mnt Ash","Rosaceae","Sorbus","Sorbus sitchensis 'grayi'"],
["Dwarf Mountain Ash","Rosaceae","Sorbus","Sorbus reducta"],
["Dwarf Purple Willow","Salicaceae","Salix","Salix purpurea 'Nana'"],
["Eastern Cottonwood","Salicaceae","Populus","Populus deltoides"],
["Eastern Hemlock","Pinaceae","Tsuga","Tsuga canadensis"],
["Eastern Red Cedar","Cupressaceae","Juniperous","Juniperous virginiana"],
["Eastern Redbud","Fabaceae","Cercis","Cercis canadensis"],
["Eastern Wahoo Euonymus","Celastraceae","Euonymus","Euonymus atropurpureus"],
["Eastern White Cedar","Cupressaceae","Thuja","Thuja occidentalis"],
["Echtermeyer Weeping Crabapple","Rosaceae","Malus","Malus echtermeyer"],
["Edwin Hillier Scotts Pine","Pinaceae","Pinus","Pinus sylvestris 'Edwin Hillier'"],
["Elderberry","Adoxaceae","Sambucus","Sambucus sp."],
["Elizabeth Magnolia","Magnoliaceae","Magnolia","Magnolia acuminata x denudata 'Elizabeth'"],
["Elm sp.","Ulmaceae","Ulmus","Ulmus sp."],
["Emerald Queen Norway Maple","Sapindaceae","Acer","Acer platanoides 'Emerald Queen'"],
["Emerald Sunshine Elm","Ulmaceae","Ulmus","Ulmus propinqua"],
["Emerald White Cedar","Cupressaceae","Thuja","Thuja occidentalis"],
["Encore Magnolia","Magnoliaceae","Magnolia","Magnolia x soulangeana"],
["English Elm","Ulmaceae","Ulmus","Ulmus procera"],
["English Oak","Fagaceae","Quercus","Quercus robur"],
["English Privet","Oleaceae","Ligustrum","Ligustrum vulgare"],
["English Walnut","Juglandaceae","Juglans","Juglans regia"],
["English White Oak","Fagaceae","Quercus","Quercus robur"],
["Erman Birch","Betulaceae","Betula","Betula ermanii"],
["Eskimo Sunset Sycamore Maple","Sapindaceae","Acer","Acer pseudoplatanus 'Esk Sunset'"],
["Euchlora Linden","Malvaceae","Tilia","Tilia euchlora 'Crimean linden'"],
["Euonymous Standard","Celastraceae","Euonymus","Euonymus japonicus"],
["Euonymus","Celastraceae","Euonymus","Euonymus sp."],
["Euonymus Hamiltonianus","Celastraceae","Euonymus","Euonymus hamiltonianus"],
["Euonymus Sarcoxie","Celastraceae","Euonymus","Euonymus fortunei 'Sarcoxie'"],
["European Beech","Fagaceae","Fagus","Fagus sylvatica"],
["European Bird Cherry","Rosaceae","Prunus","Prunus padus"],
["European Black Alder","Betulaceae","Alnus","Alnus glutinosa"],
["European Buckthorn","Rhamnaceae","Rhanmus","Rhanmus cathartica"],
["European Juneberry","Rosaceae","Amelanchier","Amelanchier sp."],
["European Larch","Pinaceae","Larix","Larix decidua"],
["European Linden","Malvaceae","Tilia","Tilia platyphlos"],
["European Mountain Ash","Rosaceae","Sorbus","Sorbus aucuparia"],
["European Nettle Tree","Cannabaceae","Celtis","Celtis australis"],
["European Pear - Rescue","Rosaceae","Pyrus","Pyrus communis \u2018Rescue\u2019"],
["European Plum - Bluebyrd","Rosaceae","Prunus","Prunus domestica \u2018Bluebyrd\u2019"],
["European Spindle Tree","Celastraceae","Euonymus","Euonymus europaeus"],
["Euyonomous","Celastraceae","Euonymus","Euonymus sp."],
["Fairview Maple","Sapindaceae","Acer","Acer saccharum 'Fairview'"],
["Fastigiata White Pine","Pinaceae","Pinus","Pinus strobus 'Fastigiata'"],
["Fat Albert Blue Spruce","Pinaceae","Picea","Picea pungens 'Fat Albert'"],
["Fern Leaf Beech","Fagaceae","Fagus","Fagus sylvatica 'heterophylla'"],
["Field Maple","Sapindaceae","Acer","Acer campestre"],
["Fir sp.","Pinaceae","Abies","Abies sp."],
["Flame Amur Maple","Sapindaceae","Acer","Acer ginnala 'Flame'"],
["Flax Mill Majesty Sugar Maple","Sapindaceae","Acer","Acer saccharum 'Flax Mill Majesty'"],
["Flowering Ash","Oleaceae","Fraxinus","Fraxinus ornus"],
["Flowering Centurian Crabapple","Rosaceae","Malus","Malus centurian"],
["Forrest's Rowan Mountain Ash","Rosaceae","Sorbus","Sorbus forrestii"],
["Forrest's Mountain Ash","Rosaceae","Sorbus","Sorbus forrestii"],
["Frages Catalpa","Bignoniaceae","Catalpa","Catalpa bignonioides"],
["Fraser Fir","Pinaceae","Abies","Abies fraseri"],
["Freeman Maple","Sapindaceae","Acer","Acer freemanii"],
["Freeman Red Maple","Sapindaceae","Acer","Acer freemanii"],
["Freeman's Maple","Sapindaceae","Acer","Acer x fremanii"],
["Fringe Tree","Oleaceae","Chionanthus","Chionanthus virginicus"],
["Frontier Elm","Ulmaceae","Ulmus","Ulmus 'Frontier'"],
["Fruit Tree - Apple Or Cherry","Rosaceae","",""],
["Galaxy Magnolia","Magnoliaceae","Magnolia","Magnolia m. liliiflora \u2018Nigra\u2019 x M. sprengeri \u2018Diva\u2019 'Galaxy'"],
["Geneva Hazelnut","Betulaceae","Corylus","Corylus geneva"],
["Giant Pussy Willow","Salicaceae","Salix","Salix chaenomeloides"],
["Ginkgo 'Maidenhair Tree'","Ginkgoaceae","Ginkgo","Ginkgo biloba"],
["Ginkgo Magyar","Ginkgoaceae","Ginkgo","Ginkgo biloba"],
["Glenleven Linden","Malvaceae","Tilia","Tilia cordata 'Glenleven'"],
["Globe Cedar","Cupressaceae","Thuja","Thuja occidentalis"],
["Globe Maple","Sapindaceae","Acer","Acer platanoides 'Globosum'"],
["Globe Norway Maple","Sapindaceae","Acer","Acer platanoides 'Globe'"],
["Golden Weeping Willow","Salicaceae","Salix","Salix alba 'Tristis'"],
["Golden Western Cedar","Cupressaceae","Thuja","Thuja plicata 'Aurea'"],
["Golden Willow","Salicaceae","Salix","Salix alba 'Vitellina'"],
["Goldenchain","Fabaceae","Laburnum","Laburnum anagyroides"],
["Goldrush Dawn Redwood","Cupressaceae","Metasequoia","Metasequoia glyptostroboides 'Goldrush'"],
["Gray Birch","Betulaceae","Betula","Betula populifolia"],
["Green Ash","Oleaceae","Fraxinus","Fraxinus pennsylvanica"],
["Green Cutleaf Beech","Fabaceae","Fagus","Fagus sylvatica 'Aspleniifolia'"],
["Green Mountain Sugar Maple","Sapindaceae","Acer","Acer saccharum 'Green Mount'"],
["Green Vase Zelkova","Ulmaceae","Zelkova","Zelkova serrata"],
["Grimo Select Butternut","Juglandaceae","Juglans","Juglans ailantifolia x cinera 'Grimo'"],
["Grow Low Fragrant Sumac","Anacardiaceae","Rhus","Rhus aromatica 'Gro-Low'"],
["Hackberry","Cannabaceae","Celtis","Celtis occidentalis"],
["Hagensis Willow","Salicaceae","Salix","Salix hagensis"],
["Hamilton's Spindle Tree","Celastraceae","Euonymus","Euonymus hamiltonianus"],
["Hardy Rubber Tree","Eucommiaceae","Eucommia","Eucommia ulmoides"],
["Harlequin Maple","Sapindaceae","Acer","Acer rubrum 'drummondii'"],
["Harlequin Norway Maple","Sapindaceae","Acer","Acer platanoides 'Harlequin'"],
["Harvest Gold Crabapple","Rosaceae","Malus","Malus harvest Gold"],
["Hawthorn sp.","Rosaceae","Crataegus","Crataegus sp."],
["Hawthorns","Rosaceae","Crataegus","Crataegus sp."],
["Hazelnut","Betulaceae","Corylus","Corylus sp."],
["Hedge Maple","Sapindaceae","Acer","Acer campestre"],
["Hick's Yew","Taxaceae","Taxus","Taxus x media 'Hicksii'"],
["Hill's Yew","Taxaceae","Taxus","Taxus x media 'Hillii'"],
["Himalayan Birch","Betulaceae","Betula","Betula utilis var. jacquemontii"],
["Homestead Elm","Ulmaceae","Ulmus","Ulmus 'Homestead'"],
["Honey Locust","Fabaceae","Gleditsia","Gleditsia triacanthos"],
["Honey Sweet Pear","Rosaceae","Pyrus","Pyrus communis \u2018Honey Sweet\u2019"],
["Hoopsi Blue Spruce","Pinaceae","Picea","Picea pungens 'Hoopsii'"],
["Hoopsii Blue Spruce","Pinaceae","Picea","Picea pungens 'Hoopsii'"],
["Hopa Crabapple","Rosaceae","Malus","Malus hopa"],
["Hoptree, Water Ash","Rutaceae","Ptelea","Ptelea trifoliata"],
["Horse Chestnut","Sapindaceae","Aesculus","Aesculus hippocastanum"],
["Horse Chestnut Ruby Red","Sapindaceae","Aesculus","Aesculus carnea 'Briotii'"],
["Hutchinsons Yellow Willow","Salicaceae","Salix","Salix rubens 'Hutchinsons'"],
["Hybrid Poplar","Salicaceae","Populus","Populus 'hybrid'"],
["Hydrangea","Hydrangeaceae","Hydrangea","Hydrangea cp."],
["Improved Bechtel Crabapple","Rosaceae","Malus","Malus ioensis 'Klehm's Improved Bechtel'"],
["Indian Magic Crabapple","Rosaceae","Malus","Malus indian magic"],
["Indian Summer Crabapple","Rosaceae","Malus","Malus indian summer"],
["Irette Purple Willow","Salicaceae","Salix","Salix purpurea 'Irette'"],
["Ironwood","Betulaceae","Ostrya","Ostrya virginiana"],
["Iroquois Butternut","Juglandaceae","Juglans","Juglans cinera 'Iroquois'"],
["Issho Japanese Walnut","Juglandaceae","Juglans","Juglans ailantifolia"],
["Ivory Pillar Japanese Lilac","Oleaceae","Syringa","Syringa reticulata 'Ivory pillar'"],
["Ivory Silk Japanese Lilac","Oleaceae","Syringa","Syringa reticulata \u2018Ivory Silk\u2019"],
["Jack Pine","Pinaceae","Picea","Picea banksiana"],
["Jacquemontii Birch","Betulaceae","Betula","Betula utilis var. jacquemontii"],
["Jacquemontii White Birch","Betulaceae","Betula","Betula utilis var. jacquemontii"],
["Japanee Zelkova","Ulmaceae","Zelkova","Zelkova serrata"],
["Japanese Catalpa","Bignoniaceae","Catalpa","Catalpa ovata"],
["Japanese Cherry","Rosaceae","Prunus","Prunus serrulata"],
["Japanese Fantail Willow","Salicaceae","Salix","Salix udensis 'Sekka'"],
["Japanese Larch","Pinaceae","Larix","Larix kaempferi"],
["Japanese Lilac","Oleaceae","Syringa","Syringa reticulata"],
["Japanese Maple","Sapindaceae","Acer","Acer palmatum"],
["Japanese Mountain Ash","Rosaceae","Sorbus","Sorbus commixta"],
["Japanese Pagoda Tree","Fabaceae","Styphnolobium","Styphnolobium japonicum"],
["Japanese Tree Lilac","Oleaceae","Syringa","Syringa reticulata"],
["Japanese Whitespire Birch","Betulaceae","Betula","Betula platyphylla"],
["Japanese Zelkova","Ulmaceae","Zelkova","Zelkova serrata"],
["Juniper","Cupressaceae","Juniperous","Juniperous sp."],
["Karpick Red Maple","Sapindaceae","Acer","Acer rubrum 'Karpick'"],
["Katsura","Cercidiphyllaceae","Cercidiphyllum","Cercidiphyllum japonica"],
["Kentucky Coffeeetree","Fabaceae","Gymnocaldus","Gymnocaldus dioicus"],
["Klems Bechtel Crabapple","Rosaceae","Malus","Malus ioensis 'Klems'"],
["Kobushi Magnolia","Magnoliaceae","Magnolia","Magnolia kobus"],
["Korean Mountain Ash","Rosaceae","Sorbus","Sorbus alnifolia"],
["Korean Spruce","Pinaceae","Picea","Picea koraiensis"],
["Kwanzan Japanese Cherry","Rosaceae","Prunus","Prunus serrulata"],
["Lancelot Crabapple","Rosaceae","Malus","Malus lancelot"],
["Large-leaved Linden","Malvaceae","Tilia","Tilia platyphyllos"],
["Largetooth Aspen","Salicaceae","Populus","Populus grandidentata"],
["Laurel Willow","Salicaceae","Salix","Salix pentandra"],
["Lenne Saucer Magnolia","Magnoliaceae","Magnolia","Magnolia soulangiana 'Lennei'"],
["Leonard Messel Magnolia","Magnoliaceae","Magnolia","Magnolia loebnari 'Leonard Messel'"],
["Liberty Elm","Ulmaceae","Ulmus","Ulmus americana \"libertas\""],
["Lilac","Oleaceae","Syringa","Syringa sp."],
["Lilac (pink Flowered)","Oleaceae","Syringa","Syringa vulgaris"],
["Linden","Malvaceae","Tilia","Tilia sp."],
["Littleleaf Linden","Malvaceae","Tilia","Tilia cordata"],
["Lombardy Poplar","Salicaceae","Populus","Populus nigra"],
["London Plane Tree","Platanaceae","Platanus","Platanus acerifolia"],
["Louisa Crabapple","Rosaceae","Malus","Malus louisa"],
["Madonna Crabapple","Rosaceae","Malus","Malus madonna"],
["Magnolia","Magnoliaceae","Magnolia","Magnolia sp."],
["Makamic Flowering Crabapple","Rosaceae","Malus","Malus makamic"],
["Makamik Crabapple","Rosaceae","Malus","Malus makamic"],
["Makamik Flowering Crabapple","Rosaceae","Malus","Malus makamic"],
["Mancherian Cherry","Rosaceae","Prunus","Prunus maackii"],
["Manchurian Catalpa","Bignoniaceae","Catalpa","Catalpa bungei"],
["Manchurian Cherry","Rosaceae","Prunus","Prunus maackii"],
["Manitoba Maple","Sapindaceae","Acer","Acer negundo"],
["Maple sp.","Sapindaceae","Acer","Acer sp."],
["Mckaky Willow","Salicaceae","Salix","Salix rigda 'American McKay'"],
["Middledorp White Birch","Betulaceae","Betula","Betula papirifera 'Middledorp'"],
["Ming Cherry","Rosaceae","Prunus","Prunus maackii 'Ming'"],
["Minuet Preston Lilac","Oleaceae","Syringa","Syringa prestoniae 'Minuet'"],
["Miyabeana Willow","Salicaceae","Salix","Salix miyabeana"],
["Moerheim Blue Spruce","Pinaceae","Picea","Picea pungens 'Moerheim'"],
["Morden Golden Glow Elderberry","Adoxaceae","Sambucus","Sambucus racemosa 'Morden golden glow'"],
["Mount Baker Lilac","Oleaceae","Syringa","Syringa hyacinthiflora 'Mount Baker'"],
["Mountain Ash","Rosaceae","Sorbus","Sorbus americana"],
["Mt Fiji Japanese Cherry","Rosaceae","Prunus","Prunus serrulata 'Mt. Fuji'"],
["Mugo Pine","Pinaceae","Pinus","Pinus mugo"],
["Mulberry","Moraceae","Morus","Morus sp."],
["Multiflora Rose","Rosaceae","Rosa","Rosa multiflora"],
["Multiplex Pear","Rosaceae","Pyrus","Pyrus sp."],
["Nanking Cherry","Rosaceae","Prunus","Prunus tomentosa"],
["Nannyberry","Caprifoliaceae","Viburnum","Viburnum lentago"],
["Newport Flowering Plum","Rosaceae","Prunus","Prunus cerasifera 'Newport'"],
["Niedz Crabapple","Rosaceae","Malus","Malus niedzwetzkyana"],
["Northern Catalpa","Bignoniaceae","Catalpa","Catalpa speciosa"],
["Northern Catalpa Globe","Bignoniaceae","Catalpa","Catalpa speciosa 'Globe'"],
["Northwood Red Maple","Sapindaceae","Acer","Acer rubrum 'Northwood'"],
["Norway Maple","Sapindaceae","Acer","Acer platanoides"],
["Norway Maple Globe","Sapindaceae","Acer","Acer platanoides globe"],
["Norway Maple Superform","Sapindaceae","Acer","Acer platanoides 'Superform'"],
["Norway Spruce","Pinaceae","Picea","Picea abies"],
["Oak Scarlet","Fagaceae","Quercus","Quercus coccinea"],
["Oakleaf Mountain Ash","Rosaceae","Sorbus","Sorbus x hybrida 'Fastigiata'"],
["Ohio Buckeye","Sapindaceae","Aesculus","Aesculus glabra"],
["Olive Tree Shrub","Elaeagnaceae","Elaeagnus","Elaeagnus umbellata"],
["Olivers Lime Linden","Malvaceae","Tilia","Tilia oliverii"],
["Oregon Ash","Oleaceae","Fraxinus","Fraxinus latifolia"],
["Oriental Spruce","Pinaceae","Picea","Picea orientalis"],
["Ornamental Cherry Plum","Rosaceae","Prunus","Prunus cerasifera"],
["Ornamental Pear","Rosaceae","Pyrus","Pyrus calleryana"],
["Osage Orange","Moraceae","Maclura","Maclura pomifera"],
["Pacific Sunset Maple","Sapindaceae","Acer","Acer truncatum x A. platanoides 'Warrenred'"],
["Panicled Hydrangea","Hydrangeaceae","Hydrangea","Hydrangea paniculata"],
["Paper Birch","Betulaceae","Betula","Betula papyrifera"],
["Paperbark Maple","Sapindaceae","Acer","Acer griseum"],
["Pattern Perfect Tatarian Maple","Sapindaceae","Acer","Acer tataricum 'Patdell'"],
["Paw Paw","Annonaceae","Asimina","Asimina triloba"],
["Pear","Rosaceae","Pyrus","Pyrus sp."],
["Pin Cherry","Rosaceae","Prunus","Prunus pensylvanica"],
["Pin Oak","Fagaceae","Quercus","Quercus palustris"],
["Pink Spires Crabapple","Rosaceae","Malus","Malus pink spires"],
["Plum","Rosaceae","Prunus","Prunus americana"],
["Plum x Sweet Cherry - Nadia","Rosaceae","Prunus","Prunus x \u2018Nadia\u2019"],
["Poplar sp.","Salicaceae","Populus","Populus sp."],
["Prairiefire Crabapple","Rosaceae","Malus","Malus sp. 'Prairie Fire'"],
["Preston Lilac","Oleaceae","Syringa","Syringa x prestoniae"],
["Prickly Leaf Willow","Salicaceae","Salix","Salix sp 'Prickly leaf'"],
["Princeton Gold Maple","Sapindaceae","Acer","Acer platanoides 'Princeton gold'"],
["Profusion Crabapple","Rosaceae","Malus","Malus sp. 'Profusion'"],
["Prospector Elm","Ulmaceae","Ulmus","Ulmus wilsoniana"],
["Pumpkin Ash","Oleaceae","Fraxinus","Fraxinus profunda"],
["Purple Gem Crabapple","Rosaceae","Malus","Malus purple gem"],
["Purple Leaf Cherry","Rosaceae","Prunus","Prunus cistena"],
["Purple Leaf Plum","Rosaceae","Prunus","Prunus cerasifera"],
["Purple Mayday Cherry","Rosaceae","Prunus","Prunus padus"],
["Purple Sand Cherry","Rosaceae","Prunus","Prunus cistena"],
["Purple Sandleaf Cherry","Rosaceae","Prunus","Prunus x cistena"],
["Purple Willow","Salicaceae","Salix","Salix purpurea"],
["Purple-leaf Sandcherry","Rosaceae","Prunus","Prunus x cistena"],
["Purpleblow Maple","Sapindaceae","Acer","Acer truncatum"],
["Pussy Willow","Salicaceae","Salix","Salix discolor"],
["Pyramidal English Oak","Fagaceae","Quercus","Quercus robur 'Fastigiata'"],
["Pyramidal Swedish Aspen","Salicaceae","Populus","Populus tremuloides 'Pyramidal Swedish'"],
["Pyramidal Tulip Tree","Magnoliaceae","Liriodendron","Liriodendron tulipifera 'Fastigiatum'"],
["Pyramidal White Pine","Pinaceae","Pinus","Pinus strobus 'Pyramidal'"],
["Radiant Crabapple","Rosaceae","Malus","Malus radiant"],
["Rainbow Crabapple","Rosaceae","Malus","Malus rainbow"],
["Rancho Sargent Cherry","Rosaceae","Prunus","Prunus sargentii 'Rancho'"],
["Rare Crabapple","Rosaceae","Malus","Malus sp."],
["Red Barron Crabapple","Rosaceae","Malus","Malus red Barron"],
["Red Bud","Fabaceae","Cercis","Cercis canadensis"],
["Red Cascade European Spindle Tree","Celastraceae","Euonymus","Euonymus europaeus 'Red Cascade'"],
["Red Cedar","Cupressaceae","Juniperous","Juniperous virginiana"],
["Red Crack Willow","Salicaceae","Salix","Salix fragilis 'Red'"],
["Red Jade Apple","Rosaceae","Malus","Malus x scheideckeri"],
["Red Jade Crabapple","Rosaceae","Malus","Malus red jade"],
["Red Jade Weeping Crabapple","Rosaceae","Malus","Malus red jade"],
["Red Maple","Sapindaceae","Acer","Acer rubrum"],
["Red Maple Bowhal","Sapindaceae","Acer","Acer rubrum bowhal"],
["Red Maple Slessinger","Sapindaceae","Acer","Acer rubrum 'slessinger'"],
["Red Oak","Fagaceae","Quercus","Quercus rubra"],
["Red Obelisk Beech","Fabaceae","Fagus","Fagus silvatica 'Red obelisk'"],
["Red Obelisk Crabapple","Rosaceae","Malus","Malus red oblisk 'Red obelisk'"],
["Red Obilisk Crabapple","Rosaceae","Malus","Malus sp. 'Red obilisk'"],
["Red Osier Dogwood","Cornaceae","Cornus","Cornus sericea"],
["Red Pine","Pinaceae","Pinus","Pinus resinosa"],
["Red Robin Mountain Ash","Rosaceae","Malus","Malus red robin"],
["Red Splendor Crabapple","Rosaceae","Malus","Malus red splendor"],
["Red Stem Willow","Salicaceae","Salix","Salix alba 'Chermesina'"],
["Red Sunset Clump Maple","Sapindaceae","Acer","Acer rubrum 'Red Sunset'"],
["Red Sunset Maple","Sapindaceae","Acer","Acer rubrum 'Red Sunset'"],
["Red Tamarix","Tamaricaceae","Tamarix","Tamarix ramosissima"],
["Redgold Nectarine","Rosaceae","Prunus","Prunus persica 'Red gold'"],
["Rhododendron","Ericaceae","Rhododendron","Rhododendron sp."],
["River Birch","Betulaceae","Betula","Betula nigra"],
["Robinson Crabapple","Rosaceae","Malus","Malus sp. 'Robinson'"],
["Rock Elm","Ulmaceae","Ulmus","Ulmus thomasii"],
["Rocky Mountain Maple","Sapindaceae","Acer","Acer glabrum"],
["Rose Of Sharon","Malvaceae","Hibiscus","Hibiscus syriacus"],
["Rough Leaved Dogwood","Cornaceae","Cornus","Cornus drummondii"],
["Rowan Mountain Ash","Rosaceae","Sorbus","Sorbus aucuparia 'Rowan'"],
["Royal Beauty Weeping Crabapple","Rosaceae","Malus","Malus royal beauty"],
["Royal Crabapple","Rosaceae","Malus","Malus sp."],
["Royal Frost Birch","Betulaceae","Betula","Betula royal frost"],
["Royal Frost Weeping Birch","Betulaceae","Betula","Betula royal frost weeping"],
["Royal Knights Blue Spruce","Pinaceae","Picea","Picea pungens 'Royal knights'"],
["Royal Raindrop Crabapple","Rosaceae","Malus","Malus sp. 'Royal raindrop'"],
["Royal Red Maple","Sapindaceae","Acer","Acer rubrum 'Royal'"],
["Royal Star White Magnolia","Magnoliaceae","Magnolia","Magnolia stellata"],
["Royalty Crabapple","Rosaceae","Malus","Malus royalty"],
["Royalty Preston Lilac","Oleaceae","Syringa","Syringa x prestoniae 'Royalty'"],
["Rubber Hardy Tree","Eucommiaceae","Eucommia","Eucommia ulmoides"],
["Ruby Red Horse Chestnut","Sapindaceae","Aesculus","Aesculus carnea 'Briotii'"],
["Russian Mountain Ash","Rosaceae","Sorbus","Sorbus aucuparia 'Rossica'"],
["Russian Olive","Oleaceae","Elaeagnus","Elaeagnus angustifolia"],
["Russian Olive Tree","Elaeagnaceae","Elaeagnus","Elaeagnus angustifolia"],
["Sakhalin Corktree","Rutaceae","Phellodendron","Phellodendron sachalinense"],
["Sandow Dwarf Apple","Rosaceae","Malus","Malus domestica \u2018Sandow\u2019"],
["Sassafras","Lauraceae","Sassafras","Sassafras albidum"],
["Scarlet Oak","Fagaceae","Quercus","Quercus coccinea"],
["Schubert Cherry","Rosaceae","Prunus","Prunus virginiana 'Schubert'"],
["Schubert Chokecherry","Rosaceae","Prunus","Prunus virginiana 'Schubert'"],
["Schwedler Norway Maple","Sapindaceae","Acer","Acer platanoides 'Schwedleri'"],
["Scots Pine","Pinaceae","Pinus","Pinus sylvestris"],
["Select Willow","Salicaceae","Salix","Salix caprea"],
["Sentinel Pine","Pinaceae","Pinus","Pinus sp"],
["Serbian Spruce","Pinaceae","Picea","Picea omorika"],
["Serviceberry","Rosaceae","Amelanchier","Amelanchier sp."],
["Seven-son Flower","Caprifoliaceae","Heptacodium","Heptacodium miconioides"],
["Shagbark Hickory","Juglandaceae","Carya","Carya ovata"],
["Shiloh Splash Rivers Birch","Betulaceae","Betula","Betula nigra 'Shiloh splash'"],
["Shingle Oak","Fagaceae","Quercus","Quercus imbricaria"],
["Showy Mountain Ash","Rosaceae","Sorbus","Sorbus decora"],
["Shubert Cherry","Rosaceae","Prunus","Prunus virginiana 'Schubert'"],
["Siberian Columnar Crabapple","Rosaceae","Malus","Malus baccata 'Columnaris'"],
["Siberian Crabapple","Rosaceae","Malus","Malus baccata"],
["Siberian Elm","Ulmaceae","Ulmus","Ulmus pumila"],
["Siberian Peashrub","Fabaceae","Caragana","Caragana arborescens"],
["Siebold Euonymos","Celastraceae","Euonymus","Euonymus sieboldianus"],
["Siebold Viburnum","Adoxaceae","Viburnum","Viburnum sieboldii"],
["Sieboldianu Euonymus","Celastraceae","Euonymus","Euonymus sieboldianum"],
["Siebold's Crabapple","Rosaceae","Malus","Malus sieboldii"],
["Silver Basswood","Malvaceae","Tilia","Tilia americana 'Silver basswood'"],
["Silver Birch","Betulaceae","Betula","Betula pendula"],
["Silver Cascade Pear","Rosaceae","Pyrus","Pyrus salicifolia"],
["Silver Maple","Sapindaceae","Acer","Acer saccharinum"],
["Silver Ornamental Pear","Rosaceae","Pyrus","Pyrus salicifolia 'Silver'"],
["Singleseed Hawthorn","Rosaceae","Crataegus","Crataegus monogyna"],
["Sir Lancelot Crabapple","Rosaceae","Malus","Malus lanzam"],
["Skinner American Hazelnut","Betulaceae","Corylus","Corylus skinner"],
["Slender Willow","Salicaceae","Salix","Salix petiolaris"],
["Slippery Elm","Ulmaceae","Ulmus","Ulmus rubra"],
["Slippery Red Elm","Ulmaceae","Ulmus","Ulmus rubra"],
["Smith Willow","Salicaceae","Salix","Salix smithiana"],
["Smoke Tree","Anacardiaceae","Cotinus","Cotinus coggygria"],
["Snowdrift Crabapple","Rosaceae","Malus","Malus snowdrift"],
["Snowdrift Crabapple Clump","Rosaceae","Malus","Malus snowdrift"],
["Snowflake Crabapple","Rosaceae","Malus","Malus snowflake"],
["Snowmound Spirea","Rosaceae","Spiraea","Spiraea nipponica 'Snowmound'"],
["Southern Catalpa","Bignoniaceae","Catalpa","Catalpa bignonioides"],
["Spicebush","Lauraceae","Lindera","Lindera benzoin"],
["Spindle Tree","Celastraceae","Euonymus","Euonymus sp."],
["Splitleaf Sumac","Anacardiaceae","Rhus","Rhus typhina \u2018Laciniata\u2019"],
["Spring Flowering Serviceberry","Rosaceae","Amelanchier","Amelanchier sp."],
["Spring Flurry Serviceberry","Rosaceae","Amelanchier","Amelanchier laevis 'Spring Flurry'"],
["Spring Snow White Crabapple","Rosaceae","Malus","Malus spring snow"],
["Spruce sp.","Pinaceae","Picea","Picea sp."],
["Sterling Silver Linden","Malvaceae","Tilia","Tilia tomentosa 'Sterling Silve'"],
["Streamco Willow","Salicaceae","Salix","Salix purpurea 'Streamco'"],
["Striped Maple","Sapindaceae","Acer","Acer pensylvanicum"],
["Sugar Hackberry","Cannabaceae","Celtis","Celtis occidentalis"],
["Sugar Hackberry, Sugarberry","Cannabaceae","Celtis","Celtis laevigata"],
["Sugar Maple","Sapindaceae","Acer","Acer saccharum"],
["Sugarberry","Cannabaceae","Celtis","Celtis occidentalis"],
["Sugartyme Crabapple","Rosaceae","Malus","Malus sugartyme"],
["Sumac","Anacardiaceae","Rhus","Rhus typhina"],
["Sumac Leafed Lilac","Oleaceae","Syringa","Syringa villosa"],
["Sun Valley Red Maple","Sapindaceae","Acer","Acer rubrum 'Sun valley'"],
["Sunburst Honey Locust","Fabaceae","Gleditsia","Gleditsia triacanthos 'Suncole'"],
["Susan Magnolia","Magnoliaceae","Magnolia","Magnolia m. liliiflora \u2018Nigra\u2019 and M. stellata \u2018Rosea\u2019"],
["Swamp Rose","Rosaceae","Rosa","Rosa palustris"],
["Swamp White Oak","Fagaceae","Quercus","Quercus bicolor"],
["Swamp Willow","Salicaceae","Salix","Salix sp."],
["Swedish Columnar Aspen","Salicaceae","Populus","Populus tremula 'Erecta'"],
["Sweet Cherry","Rosaceae","Prunus","Prunus avium"],
["Sweet Cherry - Black Gold","Rosaceae","Prunus","Prunus avium \u2018Black Gold\u2019"],
["Sweet Cherry - Ebony Pearl","Rosaceae","Prunus","Prunus avium \u2018Ebony Pearl\u2019"],
["Sweet Gum","Altingiaceae","Liquidambar","Liquidambar styraciflua"],
["Sweet Sixteen Apple","Rosaceae","Malus","Malus domestica \u2018Sweet Sixteen\u2019"],
["Sycamore","Sapindaceae","Acer","Acer pseudoplatanus"],
["Sycamore Maple","Sapindaceae","Acer","Acer pseudoplatanus"],
["Tamarack","Pinaceae","Larix","Larix laricina"],
["Tartarian Maple","Sapindaceae","Acer","Acer tataricum"],
["Tatarian Honeysuckle","Caprifoliaceae","Lonicera","Lonicera tatarica"],
["Tatarian Maple","Sapindaceae","Acer","Acer tataricum"],
["Thorlow Weeping Willow","Salicaceae","Salix","Salix pendulina 'Elegantissima'"],
["Thornless Honey Locust","Fabaceae","Gleditsia","Gleditsia triacanthos 'inermis'"],
["Thorny Blue Russian Olive","Elaeagnaceae","Elaeagnus","Elaeagnus angustifolia 'Thorny blue'"],
["Thorny Honey Locust","Fabaceae","Gleditsia","Gleditsia triacanthos"],
["Thunderchild Crabapple","Rosaceae","Malus","Malus thunderchild"],
["Tree Of Heaven","Simaroubaceae","Ailanthus","Ailanthus altissima"],
["Trembling Aspen","Salicaceae","Populus","Populus tremuloides"],
["Tricolour Beech","Fabaceae","Fagus","Fagus sylvatica 'Roseomarginata'"],
["Tulip Tree","Magnoliaceae","Liriodendron","Liriodendron tulipifera"],
["Turkestan Maple","Sapindaceae","Acer","Acer tataricum subsp. ginnala"],
["Turkish Filbert","Betulaceae","Corylus","Corylus colurna"],
["Turkish Hazel","Betulaceae","Corylus","Corylus colurna"],
["Twisted Willow","Salicaceae","Salix","Salix sepulcralis 'Erythroflexuosa'"],
["Umbrella Magnolia","Magnoliaceae","Magnolia","Magnolia tripetala"],
["Uzbekistan Prunus","Rosaceae","Prunus","Prunus bucharica"],
["Variegated Beech","Fagaceae","Fagus","Fagus sylvatica"],
["Variegated River Birch","Betulaceae","Betula","Betula nigra 'Shiloh Splash'"],
["Variegated Weigela","Caprifoliaceae","Weigela","Weigela florida"],
["Venus Hybrid Dogwood","Cornaceae","Cornus","Cornus venus"],
["Viburnum sp.","Adoxaceae","Viburnum","Viburnum sp."],
["Viburum sp.","Adoxaceae","Viburnum","Viburnum sp."],
["Villosa Lilac","Oleaceae","Syringa","Syringa villosa"],
["Wada's Memory Magnolia","Magnoliaceae","Magnolia","Magnolia salicifolia 'Wada's Memory'"],
["Waterlily Magnolia","Magnoliaceae","Magnolia","Magnolia stellata"],
["Weeping Beech","Fagaceae","Fagus","Fagus sylvatica 'Pendula'"],
["Weeping Crabapple","Rosaceae","Malus","Malus sp. 'Weeping'"],
["Weeping Elm","Ulmaceae","Ulmus","Ulmus camperdownii"],
["Weeping Golden Willow","Salicaceae","Salix","Salix alba 'Tristis'"],
["Weeping Larch","Pinaceae","Larix","Larix decidua 'Pendula'"],
["Weeping Mulberry","Moraceae","Morus","Morus alba 'Pendula'"],
["Weeping Nootka Cypress","Cupressaceae","Cupressus","Cupressus nootkatensis"],
["Weeping Norway Spruce","Pinaceae","Picea","Picea abies 'Pendula'"],
["Weeping Purple Beech","Fagaceae","Fagus","Fagus sylvatica 'Purpurea Pendula'"],
["Weeping Red Jewel Crabapple","Rosaceae","Malus","Malus red jewel weeping"],
["Weeping Siberian Crabapple","Rosaceae","Malus","Malus weeping silberian"],
["Weeping Siberian Peashrub","Fabaceae","Caragana","Caragana arborescens 'Weeping'"],
["Weeping White Mulberry","Moraceae","Morus","Morus alba 'Pendula'"],
["Weeping Willow","Salicaceae","Salix","Salix babylonica"],
["Western Red Cedar","Cupressaceae","Thuja","Thuja plicata"],
["Westwood Korean Sun Pear","Rosaceae","Pyrus","Pyrus fauriei"],
["White Angel Crabapple","Rosaceae","Malus","Malus white angel 'white angel'"],
["White Ash","Oleaceae","Fraxinus","Fraxinus americana"],
["White Birch","Betulaceae","Betula","Betula papyrifera"],
["White Cedar","Cupressaceae","Thuja","Thuja occidentalis"],
["White Elderberry","Adoxaceae","Sambucus","Sambucus canadensis"],
["White Elm","Ulmaceae","Ulmus","Ulmus americana"],
["White Fir","Pinaceae","Abies","Abies concolor"],
["White Mulberry","Moraceae","Morus","Morus alba"],
["White Oak","Fagaceae","Quercus","Quercus alba"],
["White Pine","Pinaceae","Pinus","Pinus strobus"],
["White Poplar","Salicaceae","Populus","Populus alba"],
["White Spruce","Pinaceae","Picea","Picea glauca"],
["White Starlike Magnolia","Magnoliaceae","Magnolia","Magnolia magnolia \u00d7 loebneri"],
["White Willow","Salicaceae","Salix","Salix alba"],
["Wild Plum","Rosaceae","Prunus","Prunus americana"],
["Willow Leaf Pear","Rosaceae","Pyrus","Pyrus salicifolia 'Willow leaf'"],
["Willow Shrub","Salicaceae","Salix","Salix sp"],
["Willow sp.","Salicaceae","Salix","Salix sp."],
["Willow-leafed Pear","Rosaceae","Pyrus","Pyrus salicifolia"],
["Winged Euonymus","Celastraceae","Euonymus","Euonymus alatus"],
["Winterberry Euonymus","Celastraceae","Euonymus","Euonymus bungeana"],
["Witch-hazel","Hamamelidaceae","Hamamelidaceae","Hamamelidaceae sp"],
["Wolf Lilac","Oleaceae","Syringa","Syringa wolfii"],
["Wonder White Willow","Salicaceae","Salix","Salix wonder white"],
["Wonderblue French Blue Hybrid Lilac","Oleaceae","Syringa","Syringa vulgaris 'Wonderblue'"],
["Yellow Birch","Betulaceae","Betula","Betula alleghaniensis"],
["Yellow Bird Magnolia","Magnoliaceae","Magnolia","Magnolia \u00d7 brooklynensis"],
["Yellow Buckeye","Sapindaceae","Aesculus","Aesculus flava"],
["Yellow Paint Maple","Sapindaceae","Acer","Acer sp."],
["Yellow Stem Flame Willow","Salicaceae","Salix","Salix alba britzensis x fragilis 'Yellow stem'"],
["Yellowwood","Fabaceae","Cladrastis","Cladrastis kentukea"],
["Yew","Taxaceae","Taxus","Taxus canadensis"],
["Yunnan Crabapple","Rosaceae","Malus","Malus yunnan"],
["Zelkova","Ulmaceae","Zelkova","Zelkova serrata"],
["Zig Zag Mulberry","Moraceae","Morus","Morus latifolia 'zig zag'"]
];

function taxonKey_(s){ return String(s||"").toLowerCase().replace(/[^a-z0-9]/g,""); }
let TAXON_LUT_ = null;
function taxonFor_(name){
  if (!TAXON_LUT_) {
    TAXON_LUT_ = {};
    TAXONOMY_SEED.forEach(function (r) { TAXON_LUT_[taxonKey_(r[0])] = r; });
  }
  return TAXON_LUT_[taxonKey_(name)] || null;
}

/* Fills Botanical name, Family and Genus on the Species tab. Never overwrites a cell
   you have edited — the sheet is the authority, this only seeds the blanks. */
function fillTaxonomyMenu_() {
  const ui = SpreadsheetApp.getUi();
  const r = fillTaxonomy_();
  if (!r.ok) { ui.alert(r.error); return; }
  ui.alert("Taxonomy filled\n\nRows updated: " + r.filled + "\nAlready complete: " + r.kept +
    (r.none ? "\nNot in the reference table: " + r.none : "") +
    "\n\nFamilies use current APG placement (Tilia = Malvaceae, Celtis = Cannabaceae, " +
    "Aesculus and Acer = Sapindaceae). Edit any cell to override it.");
}

function fillTaxonomy_() {
  const sh = ensureSpeciesSheet_();
  if (sh.getLastRow() < 2) return { ok: false, error: "Seed the species list first." };
  const n = sh.getLastRow() - 1;
  const names = sh.getRange(2, 1, n, 1).getValues();
  const bot = sh.getRange(2, 4, n, 1).getValues();
  const fg  = sh.getRange(2, 5, n, 2).getValues();
  let filled = 0, kept = 0, none = 0;
  for (let r = 0; r < n; r++) {
    const t = taxonFor_(names[r][0]);
    if (!t) { none++; continue; }
    let touched = false;
    if (!String(bot[r][0] || "").trim() && t[3]) { bot[r][0] = t[3]; touched = true; }
    if (!String(fg[r][0] || "").trim() && t[1])  { fg[r][0]  = t[1]; touched = true; }
    if (!String(fg[r][1] || "").trim() && t[2])  { fg[r][1]  = t[2]; touched = true; }
    if (touched) filled++; else kept++;
  }
  sh.getRange(2, 4, n, 1).setValues(bot);
  sh.getRange(2, 5, n, 2).setValues(fg);
  return { ok: true, filled: filled, kept: kept, none: none };
}

// name -> [botanical, family, genus], for the app to stamp on each tree.
function botanicalMap_() {
  const sh = ensureSpeciesSheet_();
  const out = {};
  if (sh.getLastRow() < 2) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues().forEach(function (r) {
    const nm = String(r[0] || "").trim();
    if (!nm) return;
    const b = String(r[3] || "").trim(), f = String(r[4] || "").trim(), g = String(r[5] || "").trim();
    if (b || f || g) out[nm] = [b, f, g];
  });
  return out;
}

function itreeMap_() {
  const sh = ensureSpeciesSheet_();
  const out = {};
  if (sh.getLastRow() < 2) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues().forEach(function (r) {
    const nm = String(r[0] || "").trim(), c = String(r[2] || "").trim().toUpperCase();
    if (nm && c) out[nm] = c;
  });
  return out;
}

/* Codes are stamped onto a tree when it is saved, so editing the Species tab does not
   reach back into rows already collected. This does that, and only where the stored
   code actually differs. */
function reapplyITreeMenu_() {
  const ui = SpreadsheetApp.getUi();
  const r = reapplyITree_("", "");
  if (!r.ok) { ui.alert(r.error); return; }
  ui.alert("i-Tree codes re-applied to existing trees.\n\nUpdated: " + r.changed +
           "\nAlready correct: " + r.same +
           (r.unknown ? "\nSpecies not on the Species tab: " + r.unknown : ""));
}

/* Scoped like the other app tools, so a crew updates their own job and nobody
   else's. */
function reapplyITree_(project, cruiser) {
  const map = itreeMap_();
  if (!Object.keys(map).length) return { ok: false, error: "No i-Tree codes on the Species tab yet." };
  const sh = ensureTreeSheet_();
  if (sh.getLastRow() < 2) return { ok: false, error: "No trees recorded yet." };
  const cols = sheetCols_(), iSp = cols.indexOf("SPECIES"), iIt = cols.indexOf("ITREE");
  if (iIt < 0) return { ok: false, error: "This sheet has no ITREE column yet." };

  const n = sh.getLastRow() - 1;
  const all = sh.getRange(2, 1, n, cols.length).getValues();
  const inScope = scopeFilter_(cols, project, cruiser);
  const sp = all.map(function (row) { return [row[iSp]]; });
  const it = all.map(function (row) { return [row[iIt]]; });
  let changed = 0, same = 0, unknown = 0;
  for (let r = 0; r < n; r++) {
    if (!inScope(all[r])) continue;
    const want = map[String(sp[r][0] || "").trim()];
    if (want === undefined) { unknown++; continue; }
    if (String(it[r][0] || "").trim().toUpperCase() === want) { same++; continue; }
    it[r][0] = want; changed++;
  }
  if (changed) sh.getRange(2, iIt + 1, n, 1).setValues(it);
  try { rebuildSummary(); } catch (_) {}
  return { ok: true, changed: changed, same: same, unknown: unknown };
}

function seedSpecies() {
  const sh = ensureSpeciesSheet_();
  const have = {};
  if (sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues()
      .forEach(r => { const v = String(r[0] || "").trim(); if (v) have[v.toLowerCase()] = 1; });
  }
  const now = new Date();
  const rows = SPECIES_SEED.filter(n => !have[n.toLowerCase()]).map(n => [n, now]);
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, 2).setValues(rows);
  sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), 2).sort({ column: 1, ascending: true });
  SpreadsheetApp.getUi().alert("Species list seeded: " + rows.length + " added, " +
                               (SPECIES_SEED.length - rows.length) + " already present.");
}

// A species typed in the field that is not on the list. Deduplicated, case-insensitive.
function addSpecies_(data) {
  const name = String(data.name || "").trim();
  if (!name) return json_({ ok: false, error: "name required" });
  const sh = ensureSpeciesSheet_();
  let exists = false;
  if (sh.getLastRow() > 1) {
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    for (let r = 0; r < vals.length; r++) {
      if (String(vals[r][0]).trim().toLowerCase() === name.toLowerCase()) { exists = true; break; }
    }
  }
  if (!exists) sh.appendRow([name, new Date()]);
  return json_({ ok: true, added: !exists });
}

function listSpecies_() {
  const sh = ensureSpeciesSheet_();
  if (sh.getLastRow() < 2) return SPECIES_SEED.slice();
  return sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues()
           .map(r => String(r[0] || "").trim()).filter(Boolean);
}

/* ------------------------------------------------------------------ *
 *  Users — the shared crew list
 * ------------------------------------------------------------------ */

function ensureUsersSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(USERS_SHEET);
  if (!sh) {
    sh = ss.insertSheet(USERS_SHEET);
    sh.appendRow(["Name", "Email", "Device", "Added", "Last seen", "Trees"]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 6).setFontWeight("bold");
    sh.setColumnWidth(1, 180); sh.setColumnWidth(2, 220);
  }
  return sh;
}

// Add or refresh a crew member. Matched on name, case-insensitively, so the same
// person coming back from a second phone updates their row instead of duplicating it.
function addUser_(data) {
  const name = String(data.name || "").trim();
  if (!name) return json_({ ok: false, error: "name required" });
  const email  = String(data.email || "").trim();
  const device = String(data.device || "").trim().toUpperCase().slice(0, 1);
  const sh = ensureUsersSheet_();

  let row = -1;
  if (sh.getLastRow() > 1) {
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    for (let r = 0; r < vals.length; r++) {
      if (String(vals[r][0]).trim().toLowerCase() === name.toLowerCase()) { row = r + 2; break; }
    }
  }
  if (row < 0) {
    /* A name the Users tab has never seen. With login on, crew are added by the
       owner (Tree Tools → Who can sign in), because a phone that can add a user is
       a phone that can add itself. Before the switch is thrown this keeps working
       exactly as it did, so the old app is not broken during the changeover. */
    if (authRequired_()) return json_({ ok: false, error: "crew are added by the owner on the Sheet" });
    sh.appendRow([name, email, device, new Date(), new Date(), 0]);
    return json_({ ok: true, added: true });
  }
  // Only overwrite email/device when the app actually sent one.
  if (email)  sh.getRange(row, 2).setValue(email);
  if (device) sh.getRange(row, 3).setValue(device);
  sh.getRange(row, 5).setValue(new Date());
  return json_({ ok: true, added: false });
}

function listUsers_() {
  const sh = ensureUsersSheet_();
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues()
    .map(r => ({ name: String(r[0] || "").trim(), email: String(r[1] || "").trim(), device: String(r[2] || "").trim() }))
    .filter(u => u.name);
}

// Per-user tree counts, refreshed from the TREES tab. Also called by the summary.
function refreshUserCounts_() {
  const sh = ensureTreeSheet_();
  const us = ensureUsersSheet_();
  if (us.getLastRow() < 2) return;
  const counts = {};
  if (sh.getLastRow() > 1) {
    const cols = sheetCols_(), iC = cols.indexOf("CRUISER");
    sh.getRange(2, iC + 1, sh.getLastRow() - 1, 1).getValues()
      .forEach(r => { const n = String(r[0] || "").trim().toLowerCase(); if (n) counts[n] = (counts[n] || 0) + 1; });
  }
  const names = us.getRange(2, 1, us.getLastRow() - 1, 1).getValues();
  const out = names.map(r => [counts[String(r[0] || "").trim().toLowerCase()] || 0]);
  if (out.length) us.getRange(2, 6, out.length, 1).setValues(out);
}

/* ------------------------------------------------------------------ *
 *  TIDYING DICTATED COMMENTS WITH GEMINI
 *
 *  Comments are dictated in the field, so they arrive with homophones, missing
 *  punctuation and run-on sentences. This cleans them up.
 *
 *  BATCHED, because one call per tree does not scale: a 700-tree inventory would be
 *  700 requests, which at the free tier's request-per-minute limit takes the best
 *  part of an hour and eats half a day's quota. Forty comments go in one request, so
 *  the same inventory is about 18 requests and a couple of minutes.
 *
 *  Run from the menu, never on a sheet edit or a map request — an AI call inside a
 *  per-request feed times the request out.
 *
 *  THE ORIGINAL DICTATION IS NEVER DESTROYED: it is copied to CMNT_RAW first, and
 *  Tree Tools > Restore original comments puts it back.
 * ------------------------------------------------------------------ */
/* The call layer below is taken from the FRI plot card backend, where each guard was
   added after a specific failure in the field. Repeating those mistakes here would be
   careless, so the tree app uses the same approach. */

/* The free tier is Flash-only and not every Flash model has free quota on a given
   project — 3.6-flash returns a billing-flavoured 429 with none. Try a list rather
   than trusting one name, and remember whichever worked. Quota is per Google Cloud
   project, not per key: extra keys do not add headroom. */
const GEMINI_MODELS = ["gemini-3-flash", "gemini-3.1-flash-lite", "gemini-2.5-flash", "gemini-3.6-flash"];
function geminiModel_() {
  try {
    const m = (PropertiesService.getScriptProperties().getProperty("GEMINI_MODEL_OK") || "").trim();
    if (m) return m;
  } catch (e) {}
  return GEMINI_MODELS[0];
}
function geminiModelRemember_(m) {
  try { PropertiesService.getScriptProperties().setProperty("GEMINI_MODEL_OK", m); } catch (e) {}
}

const GEMINI_BATCH   = 40;          // comments per request
const GEMINI_MAX_CH  = 7000;        // or this many characters, whichever comes first
/* 6.5 s ~ 9 calls a minute, just under the free tier's 10-a-minute ceiling. My first
   draft paced at 4.5 s, which is 13 a minute — straight into a 429 on every run. */
const GEMINI_GAP_MS  = 6500;
const GEMINI_BUDGET  = 4.5*60*1000; // stop before Apps Script's 6-minute ceiling
/* Thinking tokens come out of maxOutputTokens, so reasoning left on can burn the
   budget before any JSON appears. The control is spelled differently by model
   generation and an unknown field is a 400, so try each in turn and fall through to
   no config rather than lose the feature over a tuning knob. */
const GEMINI_THINK_ = [{ thinkingLevel: "low" }, { thinkingBudget: 0 }, null];

function geminiKey_() {
  try { return (PropertiesService.getScriptProperties().getProperty("GEMINI_API_KEY") || "").trim(); }
  catch (e) { return ""; }
}
function setGeminiKeyMenu_() {
  const ui = SpreadsheetApp.getUi();
  const has = geminiKey_() ? "A key is already set — entering a new one replaces it.\n\n" : "";
  const r = ui.prompt("Gemini API key (free)",
    has + "Paste the key from aistudio.google.com.\n\n" +
    "It is stored in this script's properties, never in the app and never sent to a phone.\n" +
    "Leave blank and press OK to remove it.", ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const k = (r.getResponseText() || "").trim();
  const props = PropertiesService.getScriptProperties();
  if (!k) { props.deleteProperty("GEMINI_API_KEY"); ui.alert("Key removed."); return; }
  props.setProperty("GEMINI_API_KEY", k);
  ui.alert("Key saved. Try Tree Tools > Test the Gemini connection.");
}

function geminiPost_(prompt, key, maxTokens, think, model) {
  const gc = { temperature: 0.2, maxOutputTokens: maxTokens || 8000, responseMimeType: "application/json" };
  if (think) gc.thinkingConfig = think;
  const res = UrlFetchApp.fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/" + (model || geminiModel_()) +
      ":generateContent?key=" + encodeURIComponent(key),
    { method: "post", contentType: "application/json", muteHttpExceptions: true,
      payload: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: gc }) });
  if (res.getResponseCode() !== 200)
    throw new Error("HTTP " + res.getResponseCode() + " " + res.getContentText().slice(0, 200));
  const j = JSON.parse(res.getContentText());
  const c = j && j.candidates && j.candidates[0];
  const t = c && c.content && c.content.parts && c.content.parts[0] && c.content.parts[0].text;
  const fin = (c && c.finishReason) || "";
  if (String(fin).toUpperCase() === "MAX_TOKENS") throw new Error("truncated (MAX_TOKENS) — raise the budget");
  const out = String(t || "").trim();
  if (!out) {
    const bl = (j && j.promptFeedback && j.promptFeedback.blockReason) || "";
    throw new Error("empty response (finishReason " + (fin || "?") + (bl ? ", blocked: " + bl : "") + ")");
  }
  return out;
}
/* A 429 is usually the free tier saying "slower", not "no" — back off and try again.
   But two different things arrive as 429: too-many-per-minute clears if you wait, a
   spent DAILY allowance does not, and every retry against it is another rejected
   request counted against the same cap. Google's daily message mentions billing. */
/* v168 — A BUSY MODEL IS NOT WAITED OUT. Chris, testing the key: "HTTP 503 … This
   model is currently experiencing high demand." A 503 is Google's side, and the key
   was fine. Sitting on that one model for 68 seconds and then failing was the wrong
   answer when three other Flash models were on the list: a 503 now gets one short
   retry here, and geminiCall_ then moves to the next model. A 429 keeps its longer
   back-off, which is what the per-minute limit needs. */
function geminiPostRetry_(prompt, key, maxTokens, think, model) {
  const waits = [8000, 20000, 40000], busyWaits = [4000];
  let busy = 0;
  for (let a = 0; a <= waits.length; a++) {
    try { return geminiPost_(prompt, key, maxTokens, think, model); }
    catch (e) {
      const m = String(e);
      if (m.indexOf("HTTP 429") < 0 && m.indexOf("HTTP 503") < 0 && m.indexOf("HTTP 500") < 0) throw e;
      if (m.indexOf("billing") >= 0 || m.indexOf("plan and billing") >= 0) throw e;
      if (m.indexOf("HTTP 429") < 0) {                     // 503 / 500: busy — brief retry, then the next model
        if (busy >= busyWaits.length) throw e;
        Utilities.sleep(busyWaits[busy++]); a--; continue;
      }
      if (a === waits.length) throw e;
      Utilities.sleep(waits[a]);
    }
  }
}
function geminiCall_(prompt, key, maxTokens) {
  const first = geminiModel_();
  const models = [first].concat(GEMINI_MODELS.filter(function (m) { return m !== first; }));
  let last = null;
  for (let mi = 0; mi < models.length; mi++) {
    const model = models[mi];
    for (let i = 0; i < GEMINI_THINK_.length; i++) {
      try {
        const out = geminiPostRetry_(prompt, key, maxTokens, GEMINI_THINK_[i], model);
        if (model !== first) geminiModelRemember_(model);
        return out;
      } catch (e) {
        last = e;
        const m = String(e);
        if (m.indexOf("HTTP 400") >= 0) continue;          // thinking config — next spelling
        if (m.indexOf("MAX_TOKENS") >= 0) continue;        // budget went on reasoning — next setting
        if (m.indexOf("HTTP 404") >= 0) break;             // model not served — next model
        if (m.indexOf("HTTP 503") >= 0 || m.indexOf("HTTP 500") >= 0) break;   // v168: busy — next model
        if (m.indexOf("HTTP 429") >= 0) {
          try { PropertiesService.getScriptProperties().deleteProperty("GEMINI_MODEL_OK"); } catch (e2) {}
          break;                                           // no quota on this model — next model
        }
        throw e;
      }
    }
  }
  throw last;
}

function testGeminiMenu_() {
  const ui = SpreadsheetApp.getUi();
  const key = geminiKey_();
  if (!key) { ui.alert("No key set", "Tree Tools > Set the Gemini API key first.", ui.ButtonSet.OK); return; }
  try {
    const out = geminiCall_('Reply with exactly this JSON and nothing else: ["Street Tree Inventory connection OK"]', key, 800);
    ui.alert("Gemini is working", "Model " + geminiModel_() + "\nSheet script " + GS_BUILD + "\n\n" + String(out).slice(0, 300), ui.ButtonSet.OK);
  } catch (err) {
    ui.alert("Gemini call failed", String(err).slice(0, 500) +
      "\n\n· 400 — the key is wrong or the request was rejected\n" +
      "· 404 — none of these model names are served: " + GEMINI_MODELS.join(", ") + "\n" +
      "· 503 — every model on the list was busy at Google just now (the key is fine); try again in a few minutes\n" +
      "· 429 — out of free quota; if it mentions billing, the daily allowance is spent and " +
      "resets at midnight Pacific", ui.ButtonSet.OK);
  }
}

/* One request, one batch. Returns an array of tidied strings the same length as the
   input, or null — a partial or reordered answer is discarded rather than risking
   comments landing on the wrong trees. */
function geminiTidyBatch_(items, key) {
  const numbered = items.map(function (t, i) { return (i + 1) + ". " + t; }).join("\n");
  const prompt =
    "You are editing field notes written by an arborist about individual trees. The notes " +
    "were dictated by voice, so they contain speech-recognition errors, missing punctuation " +
    "and run-on sentences.\n\n" +
    "For each numbered note, return a corrected version. Rules:\n" +
    "- Fix spelling, punctuation, capitalisation and obvious dictation errors.\n" +
    "- Correct arboricultural terms that were misheard: co-dominant, epicormic, deadwood, " +
    "chlorotic, necrosis, girdling, included bark, canker, dieback, root flare, scaffold, " +
    "leader, sapsucker, diplodia, nectria, Ganoderma, EAB.\n" +
    "- Keep every measurement, percentage, count and species name exactly as given.\n" +
    "- DO NOT add observations, diagnoses or recommendations that are not in the note.\n" +
    "- DO NOT remove information. Keep it concise and factual, in the same voice.\n" +
    "- If a note is already correct, or is empty or meaningless, return it unchanged.\n\n" +
    "Return ONLY a JSON array of " + items.length + " strings, in the same order, no other text.\n\n" +
    "Notes:\n" + numbered;

  // Output budget scaled to the input, well above what the prose needs.
  const chars = items.join("").length;
  const maxTok = Math.min(16000, Math.max(2000, Math.round(chars / 2) + 1200));

  let txt;
  try { txt = geminiCall_(prompt, key, maxTok); }
  catch (e) { return { error: String(e).slice(0, 200) }; }

  let out;
  try {
    out = JSON.parse(String(txt).replace(/^```(?:json)?/i, "").replace(/```$/, "").trim());
  } catch (e) { return null; }
  if (!Array.isArray(out) || out.length !== items.length) return null;   // never partially map
  return out.map(function (x) { return String(x == null ? "" : x).trim(); });
}

/* v171 — ONE PROJECT AT A TIME. "Doing by project can also help keep the time and
   token use down." The menu lists the projects that have anything to tidy, with how
   many, and starts on the one used last; A runs every project. */
function tidyProjectCounts_(st) {
  const iP = st.cols.indexOf("PROJECT");
  const by = {};
  st.todo.forEach(function (r) {
    const p = iP >= 0 ? String(st.rows[r][iP] || "").trim() : "";
    const k = p || "(no project)";
    if (!by[k]) by[k] = { name: k, value: p, n: 0, edits: 0 };
    by[k].n++;
    if (tidyEdited_(st.rows[r], st.iR, st.iT)) by[k].edits++;
  });
  return Object.keys(by).map(function (k) { return by[k]; })
    .sort(function (a, b) { return b.n - a.n || (a.name < b.name ? -1 : 1); });
}
/* What was typed into the prompt: a number from the list, A for all, or blank for
   the default. Returns the entry, ALL, or null when it cannot be read. */
function tidyPickProject_(list, typed, deflt) {
  const t = String(typed == null ? "" : typed).trim();
  if (!t) return deflt;
  if (/^(a|all)$/i.test(t)) return "ALL";
  const n = Number(t);
  if (Number.isInteger(n) && n >= 1 && n <= list.length) return list[n - 1];
  const byName = list.filter(function (p) { return p.name.toLowerCase() === t.toLowerCase(); });
  return byName.length ? byName[0] : null;
}

function tidyCommentsMenu_() {
  const ui = SpreadsheetApp.getUi();
  if (!geminiKey_()) {
    ui.alert("No Gemini key saved.\n\nTree Tools > Set the Gemini API key first.");
    return;
  }
  const sh = ensureTreeSheet_();
  if (sh.getLastRow() < 2) { ui.alert("No trees recorded yet."); return; }

  const all = tidyPending_("", "");
  const cols = all.cols, iC = all.iC, iR = all.iR, iT = all.iT;
  if (iC < 0 || iR < 0) { ui.alert("This sheet has no COMMENTS / CMNT_RAW columns yet."); return; }
  if (!all.todo.length) {
    ui.alert("Every comment has already been tidied, and none has been edited since.\n\n" +
             "Put the original wording back if you want to run it again.");
    return;
  }
  const n = all.rows.length;
  const vals = all.rows;

  const list = tidyProjectCounts_(all);
  const props = PropertiesService.getUserProperties();
  const last = String(props.getProperty("TIDY_PROJECT") || "");
  const deflt = list.filter(function (p) { return p.name === last; })[0] || list[0];
  let pick = list[0];
  if (list.length > 1) {
    const lines = list.map(function (p, i) {
      return (i + 1) + ".  " + p.name + " \u2014 " + p.n + (p.edits ? " (" + p.edits + " edited since tidied)" : "");
    });
    const ans = ui.prompt("Tidy dictated comments \u2014 which project?",
      lines.join("\n") + "\n\nType the number, or A for all projects (" + all.todo.length + ").\n" +
      "Leave it blank for " + deflt.name + ".", ui.ButtonSet.OK_CANCEL);
    if (ans.getSelectedButton() !== ui.Button.OK) return;
    pick = tidyPickProject_(list, ans.getResponseText(), deflt);
    if (!pick) { ui.alert("\u201c" + ans.getResponseText() + "\u201d is not on the list. Nothing was changed."); return; }
  }
  const iP = cols.indexOf("PROJECT");
  const todo = pick === "ALL" ? all.todo.slice() : all.todo.filter(function (r) {
    return (iP >= 0 ? String(vals[r][iP] || "").trim() : "") === pick.value;
  });
  const scopeName = pick === "ALL" ? "all projects" : pick.name;
  const edits = todo.filter(function (r) { return tidyEdited_(vals[r], iR, iT); }).length;
  if (pick !== "ALL") { try { props.setProperty("TIDY_PROJECT", pick.name); } catch (e) {} }

  const batches = Math.ceil(todo.length / GEMINI_BATCH);
  const r = ui.alert("Tidy dictated comments \u2014 " + scopeName,
    todo.length + " comment(s) to tidy" + (edits ? " (" + edits + " edited since they were last tidied)" : "") +
    ", in about " + batches + " request(s).\n\n" +
    "The original dictation is kept in CMNT_RAW and can be restored.\n\n" +
    "Long jobs stop at about 4.5 minutes and save what they have done — just run it " +
    "again to continue.\n\nContinue?", ui.ButtonSet.OK_CANCEL);
  if (r !== ui.Button.OK) return;

  const key = geminiKey_();
  const started = Date.now();
  let done = 0, edited = 0, failed = 0, stopped = false, quotaStop = false;

  for (let b = 0; b < todo.length; ) {
    if (Date.now() - started > GEMINI_BUDGET) { stopped = true; break; }

    // fill a batch by count and by characters
    const idx = [], texts = [];
    let chars = 0;
    while (b < todo.length && idx.length < GEMINI_BATCH) {
      const t = String(vals[todo[b]][iC] || "");
      if (idx.length && chars + t.length > GEMINI_MAX_CH) break;
      idx.push(todo[b]); texts.push(t); chars += t.length; b++;
    }

    const fixed = geminiTidyBatch_(texts, key);
    if (!fixed || fixed.error) {
      failed += idx.length;
      /* A daily-quota 429 cannot be waited out, and every further request is another
         rejection counted against the same cap. Stop the run rather than burn it. */
      if (fixed && fixed.error && /429/.test(fixed.error) && /billing/i.test(fixed.error)) { quotaStop = true; break; }
      Utilities.sleep(GEMINI_GAP_MS);
      continue;
    }

    idx.forEach(function (rowIdx, k) {
      const was = String(vals[rowIdx][iC] == null ? "" : vals[rowIdx][iC]);
      tidyMark_(vals[rowIdx], iC, iR, iT, fixed[k]);    // the first dictation is kept
      done++;
      // Processed and EDITED are different numbers. See the note in tidyOneBatch_.
      if (String(fixed[k]).trim() !== was.trim()) edited++;
    });
    // written every batch, so an interruption never loses finished work
    sh.getRange(2, 1, n, cols.length).setValues(vals);
    SpreadsheetApp.flush();
    if (b < todo.length) Utilities.sleep(GEMINI_GAP_MS);
  }

  ensureAuditSheet_().appendRow([new Date(), "Tidy comments (Gemini)", scopeName, done, edited,
                                 Session.getActiveUser().getEmail() || "unknown",
                                 geminiModel_() + (failed ? " · " + failed + " failed" : ""), ""]);

  /* PROCESSED AND EDITED ARE REPORTED SEPARATELY. "Tidied: 500" told you nothing
     about whether the model had done any work — and because a tidied row is never
     looked at again, there was no later chance to find out. Most notes needing no
     change is the normal, correct outcome; none of them needing a change over a
     whole run is worth checking. */
  const unchanged = done - edited;
  ui.alert("Comments tidied \u2014 " + scopeName + ".\n\nModel: " + geminiModel_() +
           "\nProcessed: " + done +
           "\nActually edited: " + edited +
           "\nAlready correct, left as written: " + unchanged +
           (done && !edited
             ? "\n\nNOTE: the model changed NOTHING in this run. That is possible if " +
               "every note was already clean — dictation is folded to plain text on " +
               "save before the model sees it. But if you expected corrections, run " +
               "Tree Tools > Test the Gemini connection, then Restore original " +
               "comments to make these rows eligible again."
             : "") +
           (quotaStop ? "\n\nStopped: the free daily allowance is spent. It resets at midnight Pacific." : "") +
           (failed ? "\nLeft alone after a failed request: " + failed : "") +
           (stopped ? "\n\nStopped at the time limit with " + (todo.length - done - failed) +
                      " still to do — run it again to continue." : "") +
           "\n\nThe original dictation is in CMNT_RAW.");
}

function restoreCommentsMenu_() {
  const ui = SpreadsheetApp.getUi();
  const sh = ensureTreeSheet_();
  const cols = sheetCols_();
  const iC = cols.indexOf("COMMENTS"), iR = cols.indexOf("CMNT_RAW"), iT = cols.indexOf("CMNT_TIDY");
  if (iC < 0 || iR < 0 || sh.getLastRow() < 2) { ui.alert("Nothing to restore."); return; }
  const n = sh.getLastRow() - 1;
  const vals = sh.getRange(2, 1, n, cols.length).getValues();
  let n2 = 0;
  vals.forEach(function (row) {
    const raw = String(row[iR] || "").trim();
    if (raw) { row[iC] = row[iR]; row[iR] = ""; if (iT >= 0) row[iT] = ""; n2++; }
  });
  if (!n2) { ui.alert("No tidied comments to restore."); return; }
  if (ui.alert("Restore " + n2 + " original dictated comment(s), discarding the tidied versions?",
               ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
  sh.getRange(2, 1, n, cols.length).setValues(vals);
  ui.alert(n2 + " comment(s) restored.");
}

/* ------------------------------------------------------------------ *
 *  FENCES AND PLANTINGS
 *  Their own tabs, not extra columns on TREES: a fence is a line with a length and
 *  a planting is a point with a species and a stock size, and neither is a tree.
 * ------------------------------------------------------------------ */
/* v165: planting sites have their own tab too — a vacant site is not a tree and not
   a proposed planting on a protection plan. */
const SITE_COLS_ = ["ID", "SubmittedAt", "PROJECT", "SITE_NO", "STATUS", "SITE_TYPE", "WIDTH_M", "WIRES", "CONFLICTS",
                    "SIZE_FIT", "SPECIES", "BOTANICAL", "PRIORITY", "SEASON", "FROM_TREE", "PLANTED_ID",
                    "ADDRESS", "NOTES", "LAT", "LON", "BY", "DATE"];
const FEAT_KINDS_ = ["fence", "planting", "site"];
function featTab_(kind) { return kind === "fence" ? "Fences" : kind === "site" ? "Planting sites" : "Plantings"; }
function ensureFeatSheet_(kind) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const name = featTab_(kind);
  const cols = (kind === "fence")
    ? ["ID", "SubmittedAt", "PROJECT", "TYPE", "LENGTH_M", "ADDRESS", "NOTES", "POINTS", "BY", "DATE"]
    : (kind === "site") ? SITE_COLS_
    : ["ID", "SubmittedAt", "PROJECT", "SPECIES", "BOTANICAL", "STOCK", "ADDRESS", "NOTES",
       "LAT", "LON", "BY", "DATE", "PCLASS"];
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(cols);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, cols.length).setFontWeight("bold");
    return { sh: sh, cols: cols };
  }
  /* A tab made by an older build is short a column. New ones are APPENDED, never
     inserted — inserting is what shifted a hundred rows of TREES out from under
     their headings. The header is then whatever is actually on the sheet, so a row
     written by position still lands where the reader expects it. */
  const width = Math.max(1, sh.getLastColumn());
  const head = sh.getRange(1, 1, 1, width).getValues()[0].map(function (h) { return String(h).trim(); });
  const missing = cols.filter(function (c) { return head.indexOf(c) < 0; });
  if (missing.length) {
    sh.getRange(1, width + 1, 1, missing.length).setValues([missing]).setFontWeight("bold");
    return { sh: sh, cols: head.concat(missing) };
  }
  return { sh: sh, cols: head };
}

/* ================================================================== *
 *  NOTES AND ARROWS ON THE MAP
 * ================================================================== *
 *
 *  Chris: "Does the saved data include the text and arrows added to the map?"
 *
 *  They were kept on the device and travelled only inside a plan version — so
 *  between versions they were the one thing on a plan that was NOT backed up. A
 *  lost phone lost them, and "Compare with the Sheet" could not see them because
 *  that screen only knows about trees.
 *
 *  Same tab shape and the same rules as the fences: upsert on ID, deletes matched
 *  by ID and removed bottom-up, geometry as JSON in POINTS. A note is one point and
 *  an arrow is two or more, which is exactly what a fence row already holds.
 */
function ensureNoteSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cols = ["ID", "SubmittedAt", "PROJECT", "KIND", "TEXT", "SIZE", "BOLD",
                "COLOR", "POINTS", "BY", "DATE"];
  let sh = ss.getSheetByName("Map notes");
  if (!sh) {
    sh = ss.insertSheet("Map notes");
    sh.appendRow(cols);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, cols.length).setFontWeight("bold");
    return { sh: sh, cols: cols };
  }
  /* APPENDED, never inserted — inserting is what shifted a hundred rows of TREES
     out from under their headings. */
  const width = Math.max(1, sh.getLastColumn());
  const head = sh.getRange(1, 1, 1, width).getValues()[0].map(function (h) { return String(h).trim(); });
  const missing = cols.filter(function (c) { return head.indexOf(c) < 0; });
  if (missing.length) {
    sh.getRange(1, width + 1, 1, missing.length).setValues([missing]).setFontWeight("bold");
    return { sh: sh, cols: head.concat(missing) };
  }
  return { sh: sh, cols: head };
}

function saveNotes_(rows) {
  if (!rows || !rows.length) return { ok: true, saved: 0 };
  const lock = LockService.getScriptLock();
  lock.waitLock(5 * 60 * 1000);
  try {
    const t = ensureNoteSheet_();
    const have = {};
    if (t.sh.getLastRow() > 1) {
      t.sh.getRange(2, 1, t.sh.getLastRow() - 1, 1).getValues()
        .forEach(function (r, i) { have[String(r[0])] = i + 2; });
    }
    let saved = 0;
    rows.forEach(function (a) {
      const id = String(a.id || "").trim();
      if (!id) return;
      /* Built by NAME and laid out in the order the sheet actually has, so a tab
         that gained a column late still reads correctly. */
      const v = { ID: id, SubmittedAt: new Date(), PROJECT: a.project || "",
                  KIND: a.kind || "text", TEXT: a.text || "", SIZE: a.size || "m",
                  BOLD: a.bold ? "Yes" : "", COLOR: a.color || "",
                  POINTS: JSON.stringify(a.pts || []), BY: a.by || "", DATE: a.date || "" };
      const row = t.cols.map(function (c) { return v.hasOwnProperty(c) ? v[c] : ""; });
      const at = have[id];
      if (at) t.sh.getRange(at, 1, 1, row.length).setValues([row]);
      else    t.sh.appendRow(row);
      saved++;
    });
    return { ok: true, saved: saved };
  } finally { lock.releaseLock(); }
}

function deleteNotes_(ids) {
  if (!ids || !ids.length) return { ok: true, deleted: 0 };
  const lock = LockService.getScriptLock();
  lock.waitLock(5 * 60 * 1000);
  try {
    const want = {};
    ids.forEach(function (i) { const k = String(i || "").trim(); if (k) want[k] = 1; });
    if (!Object.keys(want).length) return { ok: true, deleted: 0 };
    const t = ensureNoteSheet_();
    if (t.sh.getLastRow() < 2) return { ok: true, deleted: 0 };
    const have = t.sh.getRange(2, 1, t.sh.getLastRow() - 1, 1).getValues();
    let deleted = 0;
    /* Bottom-up, so earlier row numbers stay valid — the same way deletebatch
       does it for the trees. */
    for (let r = have.length - 1; r >= 0; r--) {
      if (want[String(have[r][0]).trim()]) { t.sh.deleteRow(r + 2); deleted++; }
    }
    return { ok: true, deleted: deleted };
  } finally { lock.releaseLock(); }
}

function noteList_(project) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName("Map notes");
  if (!sh || sh.getLastRow() < 2) return { ok: true, notes: [] };
  const cols = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0]
                 .map(function (v) { return String(v == null ? "" : v).trim(); });
  const i = {}; cols.forEach(function (c, k) { i[c] = k; });
  const want = String(project || "").trim();
  const out = [];
  sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues().forEach(function (r) {
    const proj = String(r[i.PROJECT] == null ? "" : r[i.PROJECT]).trim();
    if (want && proj !== want) return;
    if (!paCan_(proj)) return;
    let pts = [];
    try { pts = JSON.parse(String(r[i.POINTS] || "[]")) || []; } catch (e) { pts = []; }
    if (!Array.isArray(pts) || !pts.length) return;
    out.push({ id: String(r[i.ID] || "").trim(), project: proj,
               kind: String(r[i.KIND] || "text"), text: String(r[i.TEXT] == null ? "" : r[i.TEXT]),
               size: String(r[i.SIZE] || "m"), bold: /^y/i.test(String(r[i.BOLD] || "")),
               color: String(r[i.COLOR] || ""), pts: pts,
               by: String(r[i.BY] || ""), date: String(r[i.DATE] || "") });
  });
  return { ok: true, notes: out };
}

function saveFeats_(rows) {
  if (!rows || !rows.length) return { ok: true, saved: 0 };
  const lock = LockService.getScriptLock();
  lock.waitLock(5 * 60 * 1000);
  try {
    const taxa = botanicalMap_();
    let saved = 0;
    FEAT_KINDS_.forEach(function (kind) {
      const mine = rows.filter(function (r) { return String(r.kind) === kind; });
      if (!mine.length) return;
      const t = ensureFeatSheet_(kind);
      const have = {};
      if (t.sh.getLastRow() > 1) {
        t.sh.getRange(2, 1, t.sh.getLastRow() - 1, 1).getValues()
          .forEach(function (r, i) { have[String(r[0])] = i + 2; });
      }
      mine.forEach(function (f) {
        const pts = f.pts || [];
        /* Built by NAME and then laid out in the order the sheet actually has, so a
           tab that gained a column late still reads correctly. Writing a fixed
           positional array against a header that has moved is the bug that put a
           hundred TREES rows one column out. */
        const v = (kind === "site")
          ? { ID: f.id, SubmittedAt: new Date(), PROJECT: f.project || "", SITE_NO: f.no || "", STATUS: f.status || "Vacant",
              SITE_TYPE: f.stype || "", WIDTH_M: f.width_m === "" || f.width_m == null ? "" : Number(f.width_m) || "",
              WIRES: f.wires || "", CONFLICTS: f.conflicts || "", SIZE_FIT: f.size || "", SPECIES: f.species || "",
              BOTANICAL: (f.species && taxa[f.species] && taxa[f.species][0]) || "", PRIORITY: f.priority || "",
              SEASON: f.season || "", FROM_TREE: f.from || "", PLANTED_ID: f.planted_id || "",
              ADDRESS: f.address || "", NOTES: f.notes || "",
              LAT: pts[0] ? Number(pts[0][0]) : "", LON: pts[0] ? Number(pts[0][1]) : "", BY: f.by || "", DATE: f.date || "" }
          : (kind === "fence")
          ? { ID: f.id, SubmittedAt: new Date(), PROJECT: f.project || "", TYPE: f.type || "",
              LENGTH_M: Number(f.length_m) || 0, ADDRESS: f.address || "", NOTES: f.notes || "",
              POINTS: JSON.stringify(pts), BY: f.by || "", DATE: f.date || "" }
          : { ID: f.id, SubmittedAt: new Date(), PROJECT: f.project || "", SPECIES: f.species || "",
              BOTANICAL: (taxa[f.species] && taxa[f.species][0]) || "", STOCK: f.stock || "",
              ADDRESS: f.address || "", NOTES: f.notes || "",
              LAT: pts[0] ? Number(pts[0][0]) : "", LON: pts[0] ? Number(pts[0][1]) : "",
              BY: f.by || "", DATE: f.date || "",
              PCLASS: f.pclass || (/gal/i.test(String(f.stock || "")) ? "sapling" : "caliper") };
        const row = t.cols.map(function (c) { return v.hasOwnProperty(c) ? v[c] : ""; });
        // Re-sent rows overwrite rather than duplicate, same rule as the trees.
        const at = have[String(f.id)];
        if (at) t.sh.getRange(at, 1, 1, row.length).setValues([row]);
        else    t.sh.appendRow(row);
        saved++;
      });
    });
    return { ok: true, saved: saved };
  } finally { lock.releaseLock(); }
}

/* Deleting a fence or planting used to be local to the phone, so the row stayed on
   the Fences or Plantings tab for good and a report built from those tabs showed a
   fence that is not there. Rows are matched by ID and deleted from the bottom up so
   earlier row numbers stay valid, the same way deletebatch does it for the trees. */
/* ================================================================== *
 *  TREE RISK ASSESSMENTS (v166) — ISA TRAQ, one row per assessment, kept with history.
 *  The readable columns are for people; DATA is the whole assessment as the app holds
 *  it, so it comes back down unchanged. PROJECT is the column's, not DATA's, so a
 *  renamed project's assessments follow the rename.
 * ================================================================== */
const RISK_TAB_ = "Risk assessments";
const RISK_COLS_ = ["ID", "SubmittedAt", "PROJECT", "TREE_ID", "DATE", "BY", "OVERALL", "RESIDUAL", "TIMEFRAME", "INTERVAL_Y",
                    "NEXT_DUE", "TARGETS", "PARTS", "MITIGATION", "CHECKLIST", "DATA"];
function ensureRiskSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(RISK_TAB_);
  if (!sh) {
    sh = ss.insertSheet(RISK_TAB_);
    sh.appendRow(RISK_COLS_); sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, RISK_COLS_.length).setFontWeight("bold");
    return { sh: sh, cols: RISK_COLS_.slice() };
  }
  const width = Math.max(1, sh.getLastColumn());
  const head = sh.getRange(1, 1, 1, width).getValues()[0].map(function (h) { return String(h).trim(); });
  const missing = RISK_COLS_.filter(function (c) { return head.indexOf(c) < 0; });
  if (missing.length) { sh.getRange(1, width + 1, 1, missing.length).setValues([missing]).setFontWeight("bold"); return { sh: sh, cols: head.concat(missing) }; }
  return { sh: sh, cols: head };
}
function saveRisk_(rows) {
  if (!rows || !rows.length) return { ok: true, saved: 0 };
  const lock = LockService.getScriptLock();
  lock.waitLock(5 * 60 * 1000);
  try {
    const t = ensureRiskSheet_(), have = {};
    if (t.sh.getLastRow() > 1) t.sh.getRange(2, 1, t.sh.getLastRow() - 1, 1).getValues().forEach(function (r, i) { have[String(r[0])] = i + 2; });
    let saved = 0;
    rows.forEach(function (f) {
      const id = String(f.id || "").trim(); if (!id) return;
      const v = { ID: id, SubmittedAt: new Date(), PROJECT: f.project || "", TREE_ID: f.tree || "", DATE: f.date || "", BY: f.by || "",
                  OVERALL: f.overall || "", RESIDUAL: f.residual || "", TIMEFRAME: f.timeframe || "", INTERVAL_Y: Number(f.interval) || "",
                  NEXT_DUE: f.next || "", TARGETS: String(f.targets || "").slice(0, 5000), PARTS: String(f.parts || "").slice(0, 5000),
                  MITIGATION: String(f.mitig || "").slice(0, 5000), CHECKLIST: String(f.checks || "").slice(0, 5000), DATA: String(f.data || "").slice(0, 45000) };
      const row = t.cols.map(function (c) { return v.hasOwnProperty(c) ? v[c] : ""; });
      const at = have[id];
      if (at) t.sh.getRange(at, 1, 1, row.length).setValues([row]);
      else { t.sh.appendRow(row); have[id] = t.sh.getLastRow(); }
      saved++;
    });
    return { ok: true, saved: saved };
  } finally { lock.releaseLock(); }
}
function riskList_(project) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(RISK_TAB_);
  const out = { ok: true, rows: [] };
  if (!sh || sh.getLastRow() < 2) return out;
  const cols = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (c) { return String(c || "").trim(); });
  const iP = cols.indexOf("PROJECT"), iD = cols.indexOf("DATA"), want = String(project || "").trim();
  sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues().forEach(function (r) {
    const pr = String(r[iP] == null ? "" : r[iP]).trim();
    if (!paCan_(pr)) return;
    if (want && pr !== want) return;
    let d = null; try { d = JSON.parse(String(r[iD] || "")); } catch (e) { d = null; }
    if (!d || !d.id) return;
    d.project = pr;
    out.rows.push(d);
  });
  return out;
}
function deleteRisk_(ids) {
  if (!ids || !ids.length) return { ok: true, deleted: 0 };
  const lock = LockService.getScriptLock();
  lock.waitLock(5 * 60 * 1000);
  try {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(RISK_TAB_);
    if (!sh || sh.getLastRow() < 2) return { ok: true, deleted: 0 };
    const want = {}; ids.forEach(function (id) { const k = String(id || "").trim(); if (k) want[k] = 1; });
    const col = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    let n = 0;
    for (let r = col.length - 1; r >= 0; r--) if (want[String(col[r][0]).trim()]) { sh.deleteRow(r + 2); n++; }
    return { ok: true, deleted: n };
  } finally { lock.releaseLock(); }
}

function deleteFeats_(rows) {
  if (!rows || !rows.length) return { ok: true, deleted: 0 };
  const lock = LockService.getScriptLock();
  lock.waitLock(5 * 60 * 1000);
  try {
    let deleted = 0;
    FEAT_KINDS_.forEach(function (kind) {
      const want = {};
      rows.forEach(function (r) {
        if (String(r.kind) === kind) { const k = String(r.id || "").trim(); if (k) want[k] = 1; }
      });
      if (!Object.keys(want).length) return;
      const t = ensureFeatSheet_(kind);
      if (t.sh.getLastRow() < 2) return;
      const ids = t.sh.getRange(2, 1, t.sh.getLastRow() - 1, 1).getValues();
      for (let r = ids.length - 1; r >= 0; r--) {
        if (want[String(ids[r][0]).trim()]) { t.sh.deleteRow(r + 2); deleted++; }
      }
    });
    return { ok: true, deleted: deleted };
  } finally { lock.releaseLock(); }
}

/* ------------------------------------------------------------------ *
 *  SHARED LAYERS ON DRIVE
 *  Ported from the FRI plot card. Site plans and boundaries go in one Drive folder
 *  and every crew sees them, rather than each phone holding its own copy.
 * ------------------------------------------------------------------ */
/* ================================================================== *
 *  PROJECT FILES — the big things a project needs that a cell cannot hold
 * ================================================================== *

   Chris: "Is there a way to save the settings to ensure text and files, format
   remain with the project going forward?" — and, asked which files, he said all of
   them: the logo and standard details (already shared), the fence and excavation
   styling (settings), the REFERENCE LAYER GEOMETRY, and the PAGES OF UPLOADED
   DOCUMENT PDFs.

   The last two are the large ones. The project kit lives in four spreadsheet cells
   and tops out around 180 KB; a site plan's shapefiles run to megabytes and a
   31-page arborist report rasterises to tens of them. They belong in Drive.

   STORED ALREADY CHUNKED, one Drive file per slice, rather than one big file that
   has to be re-encoded on every read. layerGet_ refuses anything over 6 MB for
   exactly that reason, and a document PDF is always over 6 MB. Slices also make an
   upload resumable and a download restartable, which on a phone in a field matters
   more than tidiness in the folder.

   The name carries the whole manifest, so listing a project is one folder read:

     pf~<kind>~<ref>~<part>of<parts>~<label>.txt

   kind   "layer" or "doc"
   ref    the id the app already uses for that layer or upload, so two devices
          agree on what is the same thing without a registry to keep in step
   label  for the human reading the folder; the app never parses it for meaning   */

var PF_ROOT = "Street Tree Project Files";

function pfRoot_() {
  var it = DriveApp.getFoldersByName(PF_ROOT);
  return it.hasNext() ? it.next() : DriveApp.createFolder(PF_ROOT);
}
/* A folder per project. The name is sanitised, not trusted — a project called
   "Bayview / Hwy 7" would otherwise be two folders deep or refused outright. */
function pfFolder_(project) {
  var nm = String(project || "").replace(/[\\\/:*?"<>|~]+/g, " ").replace(/\s+/g, " ").trim();
  if (!nm) nm = "Unfiled";
  if (nm.length > 90) nm = nm.slice(0, 90);
  var root = pfRoot_();
  var it = root.getFoldersByName(nm);
  return it.hasNext() ? it.next() : root.createFolder(nm);
}
function pfSafe_(s, max) {
  return String(s || "").replace(/[\\\/:*?"<>|~]+/g, "-").replace(/\s+/g, " ")
                        .trim().slice(0, max || 60);
}
function pfPad_(n) { n = String(n); return "000".slice(n.length) + n; }
function pfName_(kind, ref, part, parts, label) {
  return "pf~" + pfSafe_(kind, 12) + "~" + pfSafe_(ref, 40) + "~" +
         pfPad_(part) + "of" + pfPad_(parts) + "~" + pfSafe_(label, 60) + ".txt";
}
function pfParse_(name) {
  var m = /^pf~([^~]+)~([^~]+)~(\d+)of(\d+)~([\s\S]*)\.txt$/.exec(String(name || ""));
  if (!m) return null;
  return { kind: m[1], ref: m[2], part: Number(m[3]), parts: Number(m[4]), label: m[5] };
}

/* ONE SLICE, WRITTEN STRAIGHT OUT. No staging property, no reassembly: the slice
   IS the file. Part 0 clears whatever was there for this ref first, so a corrected
   layer replaces the old one rather than leaving a mixture of the two — which would
   reassemble into rubbish and look like a corrupt download. */
function pfPut_(d) {
  var out = { ok: false };
  try {
    var kind  = String(d.kind || "");
    var ref   = String(d.ref  || "");
    var parts = Math.max(1, Number(d.parts) || 1);
    var part  = Math.max(0, Number(d.part)  || 0);
    if (!kind || !ref) return { ok: false, error: "kind and ref are required" };
    if (part >= parts) return { ok: false, error: "part " + part + " of " + parts };

    var folder = pfFolder_(d.project);
    var lock = LockService.getScriptLock();
    lock.waitLock(60 * 1000);
    try {
      if (part === 0) pfClear_(folder, kind, ref);
      var name = pfName_(kind, ref, part, parts, d.label || ref);
      /* A retried part must replace, not duplicate. */
      var same = folder.getFilesByName(name);
      while (same.hasNext()) same.next().setTrashed(true);
      var f = folder.createFile(Utilities.newBlob(String(d.data || ""), "text/plain", name));
      out.ok = true; out.part = part; out.parts = parts;
      out.done = (part + 1 >= parts);
      out.kb = Math.round(f.getSize() / 1024);
      if (out.done) {
        ensureAuditSheet_().appendRow([new Date(), "Project file", "", 1, 0,
          String(d.by || "app"), String(d.project || "") + " · " + kind + " · " +
          pfSafe_(d.label || ref, 60), f.getUrl()]);
      }
    } finally { lock.releaseLock(); }
  } catch (err) { out.error = String(err).slice(0, 200); }
  return out;
}

function pfClear_(folder, kind, ref) {
  var n = 0;
  var it = folder.getFiles();
  while (it.hasNext()) {
    var f = it.next();
    var m = pfParse_(f.getName());
    if (m && m.kind === kind && m.ref === ref) { f.setTrashed(true); n++; }
  }
  return n;
}

function pfDel_(d) {
  var out = { ok: false };
  try {
    var folder = pfFolder_(d.project);
    out.removed = pfClear_(folder, String(d.kind || ""), String(d.ref || ""));
    out.ok = true;
  } catch (err) { out.error = String(err).slice(0, 200); }
  return out;
}

/* One folder read answers "what does this project have, and is it all there".
   INCOMPLETE ITEMS ARE REPORTED, NOT HIDDEN: an upload that stopped half way would
   otherwise look like nothing at all, and the person who stopped it is the only one
   who can explain the gap. */
function pfList_(project) {
  var out = { ok: true, project: String(project || ""), items: [] };
  try {
    var folder = pfFolder_(project);
    var by = {};
    var it = folder.getFiles();
    while (it.hasNext()) {
      var f = it.next();
      var m = pfParse_(f.getName());
      if (!m) continue;
      var key = m.kind + "~" + m.ref;
      if (!by[key]) by[key] = { kind: m.kind, ref: m.ref, label: m.label, parts: m.parts,
                                kb: 0, ids: [], when: "" };
      var rec = by[key];
      rec.parts = Math.max(rec.parts, m.parts);
      rec.ids[m.part] = f.getId();
      rec.kb += Math.round(f.getSize() / 1024);
      var d = Utilities.formatDate(f.getLastUpdated(), Session.getScriptTimeZone(), "yyyy-MM-dd");
      if (d > rec.when) rec.when = d;
    }
    Object.keys(by).forEach(function (k) {
      var r = by[k];
      var have = 0;
      for (var i = 0; i < r.parts; i++) if (r.ids[i]) have++;
      r.complete = (have === r.parts);
      r.missing = r.parts - have;
      out.items.push(r);
    });
    out.items.sort(function (a, b) {
      if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
      return a.label.toLowerCase() < b.label.toLowerCase() ? -1 : 1;
    });
    out.folder = folder.getUrl();
  } catch (err) { out.ok = false; out.error = String(err).slice(0, 200); }
  return out;
}

/* One slice back. It is already base64 text on Drive, so nothing is re-encoded and
   the size of the whole item never matters to a single request. */
function pfGet_(id) {
  var out = { ok: false };
  try {
    var f = DriveApp.getFileById(String(id || ""));
    var m = pfParse_(f.getName());
    out.ok = true;
    out.part = m ? m.part : 0;
    out.parts = m ? m.parts : 1;
    out.data = f.getBlob().getDataAsString();
  } catch (err) { out.error = String(err).slice(0, 200); }
  return out;
}

function layerFolder_() {
  const name = "Street Tree Layers";
  const it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}
function layerKindOf_(n) {
  const s = String(n || "").toLowerCase();
  if (/\.pdf$/.test(s))            return "pdf";
  if (/\.zip$/.test(s))            return "shapefile";
  if (/\.(geojson|json)$/.test(s)) return "geojson";
  if (/\.kml$/.test(s))            return "kml";
  if (/\.gpx$/.test(s))            return "gpx";
  return "file";
}
function layerList_() {
  const out = { ok: true, items: [], folder: "" };
  try {
    const f = layerFolder_();
    out.folder = f.getUrl();
    const it = f.getFiles();
    while (it.hasNext()) {
      const x = it.next();
      out.items.push({ id: x.getId(), name: x.getName(), kb: Math.round(x.getSize()/1024),
        kind: layerKindOf_(x.getName()),
        when: Utilities.formatDate(x.getLastUpdated(), Session.getScriptTimeZone(), "yyyy-MM-dd") });
    }
    out.items.sort(function (a,b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
  } catch (err) { out.ok = false; out.error = String(err).slice(0,200); }
  return out;
}
/* Fetched on demand, one file at a time, and NOT kept on the phone — a site plan
   set can run to hundreds of megabytes and there may be many of them. The folder
   is the library; the phone holds only what is open. */
function layerGet_(id) {
  const out = { ok: false };
  try {
    const f = DriveApp.getFileById(String(id || ""));
    /* v178: only what is in the layers folder. Any file id used to do, so anyone signed
       in could have read any file in the owner's Drive whose id they knew. */
    const home = layerFolder_().getId(), up = f.getParents();
    let inside = false;
    while (up.hasNext()) if (up.next().getId() === home) inside = true;
    if (!inside) throw new Error("that file is not in the layers folder");
    const size = f.getSize();
    if (size > 6*1024*1024) throw new Error("that file is " + Math.round(size/1048576) +
      " MB — too big to send this way. Split it, or reduce the PDF.");
    out.ok = true; out.name = f.getName(); out.kind = layerKindOf_(f.getName());
    out.mime = f.getMimeType(); out.data = Utilities.base64Encode(f.getBlob().getBytes());
  } catch (err) { out.error = String(err).slice(0,200); }
  return out;
}

/* Uploading a layer from a phone.

   Sent in chunks, because a site plan is bigger than one request should carry and a
   half-received file must never look like a whole one. Chunks land in a staging
   property and are only written to Drive when the last one arrives. */
function layerPut_(d) {
  const id = String(d.uploadId || "");
  if (!id) return { ok: false, error: "no upload id" };
  const props = PropertiesService.getScriptProperties();
  const key = "up_" + id;
  const lock = LockService.getScriptLock();
  lock.waitLock(60 * 1000);
  try {
    const n = Number(d.part) || 0, total = Number(d.parts) || 1;
    props.setProperty(key + "_" + n, String(d.data || ""));
    if (n + 1 < total) return { ok: true, part: n, of: total };

    // last chunk: reassemble in order, write once, then clear the staging
    let b64 = "";
    for (let i = 0; i < total; i++) {
      const piece = props.getProperty(key + "_" + i);
      if (piece === null) return { ok: false, error: "part " + i + " never arrived — upload again" };
      b64 += piece;
    }
    const bytes = Utilities.base64Decode(b64);
    const name = String(d.name || "layer");
    const blob = Utilities.newBlob(bytes, d.mime || "application/octet-stream", name);
    const folder = layerFolder_();
    // Same name replaces, so a corrected plan does not sit beside the wrong one.
    const old = folder.getFilesByName(name);
    while (old.hasNext()) old.next().setTrashed(true);
    const f = folder.createFile(blob);
    for (let i = 0; i < total; i++) props.deleteProperty(key + "_" + i);
    ensureAuditSheet_().appendRow([new Date(), "Layer uploaded", "", 1, 0,
                                   String(d.by || "app"), name, f.getUrl()]);
    return { ok: true, done: true, name: name, url: f.getUrl(),
             kb: Math.round(bytes.length / 1024) };
  } finally { lock.releaseLock(); }
}


/* ------------------------------------------------------------------ *
 *  THE STANDARD DETAIL DRAWING LIBRARY
 * ------------------------------------------------------------------ *

   Chris: "I would like the ability for the user to upload PDF images of drawings,
   such as the tree protection fence, tree planting details, etc. When they upload
   them, they would tag them by the municipality from which they were obtained. When
   they go to assemble the final document, the user would have the ability to pick
   which images they want to include in the drawings section, or appendix… these
   documents would remain available in the app for future projects."

   THE LIBRARY IS THE POINT. A municipality's standard drawings are collected once
   and used on every job in that municipality for years. Keeping them on the phone
   that happened to download the PDF is how you end up re-downloading Richmond Hill's
   barrier detail for the fourth time, and how the office machine assembling the
   document has none of them. So they live on Drive and every device sees the same
   library — the same decision, for the same reason, as the shared layers.

   SPLIT IN TWO, DELIBERATELY:

     the Details TAB holds the metadata AND A THUMBNAIL for each drawing, so the
     whole library — pictures included — comes down in ONE request and the picker can
     show what each drawing actually is. That is the part Chris asked for: "made
     visible to the user so they can see the detail and identify what they need".
     A 160 px thumbnail is 6-10 kB of base64, well inside a cell's 50,000 characters.

     the Drive FOLDER holds the full-resolution page, one JPEG per drawing, fetched
     only when a document is being built or somebody opens one full size. A library
     of forty details is a few hundred megabytes at print resolution and no phone
     should be holding that to show a grid of thumbnails.

   ONE DRAWING PER PAGE. A municipal standards PDF is twelve pages of which three are
   the drawings you want, so each page becomes its own entry and the picker lets you
   take the three. */
const DETAILS_SHEET = "Details";
const DETAIL_FOLDER = "Street Tree Details";
const DETAIL_HEAD = ["ID", "Name", "Municipality", "Caption", "Source", "Page", "Pages",
                     "W", "H", "KB", "Added", "By", "FileID", "Thumb"];

function detailFolder_() {
  const it = DriveApp.getFoldersByName(DETAIL_FOLDER);
  while (it.hasNext()) { const f = it.next(); if (!f.isTrashed()) return f; }
  return DriveApp.createFolder(DETAIL_FOLDER);
}
function ensureDetailSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(DETAILS_SHEET);
  if (!sh) {
    sh = ss.insertSheet(DETAILS_SHEET);
    sh.getRange(1, 1, 1, DETAIL_HEAD.length).setValues([DETAIL_HEAD]).setFontWeight("bold");
    sh.setFrozenRows(1);
    sh.setColumnWidth(2, 240); sh.setColumnWidth(3, 160); sh.setColumnWidth(4, 260);
    /* The thumbnail column is hidden rather than narrow: it holds a base64 image and
       a spreadsheet trying to lay out 8,000 characters in a visible cell is slow to
       the point of being unusable. */
    sh.hideColumns(DETAIL_HEAD.indexOf("Thumb") + 1);
    sh.getRange(1, 1).setNote(
      "The shared library of standard detail drawings. One row per drawing; the " +
      "full-size page lives in the Drive folder \"" + DETAIL_FOLDER + "\".\n\n" +
      "Safe to edit Name, Municipality and Caption by hand — the app reads them back. " +
      "Do not edit ID or FileID.");
  }
  return sh;
}
function detailRows_() {
  const sh = ensureDetailSheet_();
  if (sh.getLastRow() < 2) return { sh: sh, head: DETAIL_HEAD, rows: [] };
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0]
                 .map(function (x) { return String(x || "").trim(); });
  return { sh: sh, head: head,
           rows: sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues() };
}
function detailRowIndex_(t, id) {
  const c = t.head.indexOf("ID");
  for (let r = 0; r < t.rows.length; r++)
    if (String(t.rows[r][c] || "").trim() === id) return r + 2;
  return -1;
}
function detailList_() {
  const out = { ok: true, build: GS_BUILD, items: [] };
  try {
    const t = detailRows_();
    const ix = {};
    t.head.forEach(function (h, i) { ix[h] = i; });
    const g = function (r, k) { return r[ix[k]] === undefined ? "" : r[ix[k]]; };
    t.rows.forEach(function (r) {
      const id = String(g(r, "ID") || "").trim();
      if (!id) return;
      out.items.push({
        id: id, name: String(g(r, "Name") || ""), muni: String(g(r, "Municipality") || ""),
        caption: String(g(r, "Caption") || ""), src: String(g(r, "Source") || ""),
        page: Number(g(r, "Page")) || 0, pages: Number(g(r, "Pages")) || 0,
        w: Number(g(r, "W")) || 0, h: Number(g(r, "H")) || 0, kb: Number(g(r, "KB")) || 0,
        added: g(r, "Added") instanceof Date
          ? Utilities.formatDate(g(r, "Added"), Session.getScriptTimeZone(), "yyyy-MM-dd")
          : String(g(r, "Added") || ""),
        by: String(g(r, "By") || ""), thumb: String(g(r, "Thumb") || "")
      });
    });
  } catch (err) { out.ok = false; out.error = String(err).slice(0, 200); }
  return out;
}
function detailGet_(id) {
  const out = { ok: false };
  try {
    const key = String(id || "").trim();
    if (!key) return { ok: false, error: "id required" };
    const t = detailRows_();
    const r = detailRowIndex_(t, key);
    let file = null;
    if (r > 0) {
      const fid = String(t.rows[r - 2][t.head.indexOf("FileID")] || "").trim();
      if (fid) { try { const f = DriveApp.getFileById(fid); if (f && !f.isTrashed()) file = f; } catch (e) {} }
    }
    // Same belt and braces as the photographs: the id first, then the name.
    if (!file) {
      const it = detailFolder_().getFilesByName(key + ".jpg");
      while (it.hasNext()) { const f = it.next(); if (!f.isTrashed()) { file = f; break; } }
    }
    if (!file) return { ok: false, error: "that drawing is not in the Drive folder any more" };
    const bytes = file.getBlob().getBytes();
    if (bytes.length > 24 * 1024 * 1024)
      return { ok: false, error: "too large to send: " + Math.round(bytes.length / 1048576) + " MB" };
    out.ok = true; out.id = key; out.bytes = bytes.length;
    out.data = "data:image/jpeg;base64," + Utilities.base64Encode(bytes);
  } catch (err) { out.error = String(err).slice(0, 200); }
  return out;
}
/* Sent in chunks, exactly like a layer: a print-resolution drawing is bigger than
   one request should carry, and a half-received file must never look like a whole
   one. The metadata row is written only when the last chunk has landed. */
/* STAGED IN DRIVE, NOT IN SCRIPT PROPERTIES.

   Chris: "I see the app sending the standard drawings, at 30 of 99. It has taken
   1.5 hours so far. Why is it taking so long?"

   Three minutes a drawing, and the reason was this function. EVERY PART WAS A WHOLE
   CALL INTO THIS SCRIPT: take the script lock, write one Script Property, return.
   A 2200 px page at JPEG 0.9 is about a megabyte, which at 64 kB a part is twenty-odd
   calls, twenty-odd lock acquisitions and twenty-odd round trips — for one picture.

   pfPut_, in this same file, has always taken 1.5 MB in a slice, because it writes
   each slice straight to Drive. The same drawing goes up in ONE call that way.

   Properties was the only thing forcing the part to be small, and it should never
   have been the staging area at all: the documented limits are 9 kB a value and
   500 kB a store, so a megabyte spread across twenty properties was working on luck
   rather than on the rules — and would have begun failing, silently and under
   no-cors, as the library grew.

   ONE PART IS NOW THE ORDINARY CASE and it stages nothing. The multi-part path stays
   for a phone on one bar, and for any device still running an older build, which
   goes on sending 64 kB parts and goes on working. */
const DETAIL_PART_FOLDER = "_parts";
function detailPartFolder_() {
  const parent = detailFolder_();
  const it = parent.getFoldersByName(DETAIL_PART_FOLDER);
  while (it.hasNext()) { const f = it.next(); if (!f.isTrashed()) return f; }
  return parent.createFolder(DETAIL_PART_FOLDER);
}
/* A run cut short leaves its parts behind. They are in a folder of their own so that
   clearing them cannot touch a drawing, and so that looking for them is cheap. */
function detailSweepParts_(keepUid) {
  try {
    const cut = Date.now() - 24 * 60 * 60 * 1000;
    const it = detailPartFolder_().getFiles();
    let n = 0;
    while (it.hasNext() && n < 500) {
      const f = it.next(); n++;
      if (keepUid && f.getName().indexOf("~part_" + keepUid + "_") === 0) continue;
      if (f.getDateCreated().getTime() < cut) f.setTrashed(true);
    }
  } catch (err) {}
}
function detailPut_(d) {
  const uid = String(d.uploadId || "");
  const id = String(d.id || "").trim();
  if (!uid || !id) return { ok: false, error: "id and uploadId required" };
  const n = Number(d.part) || 0, total = Number(d.parts) || 1;

  /* More than one part: park this one and wait for the rest. No lock — two parts of
     two different drawings have nothing to say to each other, and holding the script
     lock through every part is half of why this was slow. */
  if (total > 1) {
    const stage = detailPartFolder_();
    const nm = "~part_" + uid + "_" + n;
    const old = stage.getFilesByName(nm);
    while (old.hasNext()) old.next().setTrashed(true);   // a retried part replaces
    stage.createFile(Utilities.newBlob(String(d.data || ""), "text/plain", nm));
    if (n + 1 < total) return { ok: true, part: n, of: total };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(60 * 1000);
  try {
    let b64 = "";
    if (total > 1) {
      const stage = detailPartFolder_();
      const got = [];
      for (let i = 0; i < total; i++) {
        const it = stage.getFilesByName("~part_" + uid + "_" + i);
        if (!it.hasNext()) return { ok: false, error: "part " + i + " never arrived — send it again" };
        const f = it.next();
        got.push(f);
        b64 += f.getBlob().getDataAsString();
      }
      got.forEach(function (f) { try { f.setTrashed(true); } catch (err) {} });
      detailSweepParts_(uid);
    } else {
      b64 = String(d.data || "");
    }
    const bytes = Utilities.base64Decode(b64);

    const folder = detailFolder_();
    const fname = id + ".jpg";
    const old = folder.getFilesByName(fname);
    while (old.hasNext()) old.next().setTrashed(true);     // a replacement, not a second copy
    const file = folder.createFile(Utilities.newBlob(bytes, "image/jpeg", fname));

    const t = detailRows_();
    const row = [id, String(d.name || ""), String(d.muni || ""), String(d.caption || ""),
                 String(d.src || ""), Number(d.page) || 0, Number(d.pages) || 0,
                 Number(d.w) || 0, Number(d.h) || 0, Math.round(bytes.length / 1024),
                 new Date(), String(d.by || ""), file.getId(), String(d.thumb || "")];
    const at = detailRowIndex_(t, id);
    if (at > 0) t.sh.getRange(at, 1, 1, row.length).setValues([row]);
    else t.sh.appendRow(row);
    return { ok: true, done: true, id: id, kb: Math.round(bytes.length / 1024), url: file.getUrl() };
  } finally { lock.releaseLock(); }
}
/* Renaming, retagging or captioning a drawing does not resend the picture. */
function detailMeta_(d) {
  const id = String(d.id || "").trim();
  if (!id) return { ok: false, error: "id required" };
  const t = detailRows_();
  const at = detailRowIndex_(t, id);
  if (at < 0) return { ok: false, error: "not in the library" };
  [["name", "Name"], ["muni", "Municipality"], ["caption", "Caption"]].forEach(function (p) {
    if (d[p[0]] === undefined) return;
    const c = t.head.indexOf(p[1]);
    if (c >= 0) t.sh.getRange(at, c + 1).setValue(String(d[p[0]] || ""));
  });
  return { ok: true, id: id };
}
function detailDel_(d) {
  const id = String(d.id || "").trim();
  if (!id) return { ok: false, error: "id required" };
  const t = detailRows_();
  const at = detailRowIndex_(t, id);
  if (at < 0) return { ok: true, deleted: 0 };
  const fid = String(t.rows[at - 2][t.head.indexOf("FileID")] || "").trim();
  if (fid) { try { DriveApp.getFileById(fid).setTrashed(true); } catch (e) {} }
  t.sh.deleteRow(at);
  return { ok: true, deleted: 1, id: id };
}

/* ---- which drawings a PROJECT uses, on the Projects tab -------------------- *

   The library is shared; the CHOICE is not. Forty drawings across six
   municipalities, all ticked at once, is not a choice. So the selection — which
   drawings, in what order, in the details section or the appendix, and any caption
   override — rides on the Projects tab beside the coordinate system, which means
   picking them on the phone and assembling the document on the office machine works,
   and re-assembling the same job in a year gives the same drawings.

   APPENDED, never inserted, for the same reason the .prj column is. */
function projectsDetailCol_(sh) {
  const head = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0]
                 .map(function (x) { return String(x || "").trim(); });
  let i = head.indexOf("Standard drawings");
  if (i >= 0) return i + 1;
  const c = Math.max(sh.getLastColumn(), 6) + 1;
  sh.getRange(1, c).setValue("Standard drawings").setFontWeight("bold");
  sh.setColumnWidth(c, 320);
  sh.getRange(1, c).setNote(
    "Which standard detail drawings this project's document includes, in order, and " +
    "whether each goes in the details section or the appendix. The app writes it; " +
    "there is nothing to fill in by hand.");
  return c;
}
function projectDetailMap_() {
  const out = {};
  try {
    const sh = ensureProjectsSheet_();
    if (sh.getLastRow() < 2) return out;
    const c = projectsDetailCol_(sh);
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, c).getValues();
    vals.forEach(function (r) {
      const name = String(r[0] || "").trim(), txt = String(r[c - 1] || "").trim();
      if (!name || !txt) return;
      try { out[name.toLowerCase()] = JSON.parse(txt); } catch (e) {}
    });
  } catch (e) {}
  return out;
}
function setProjectDetails_(project, picks) {
  const name = String(project || "").trim();
  if (!name) return { ok: false, error: "project required" };
  const sh = ensureProjectsSheet_();
  const c = projectsDetailCol_(sh);
  let row = -1;
  if (sh.getLastRow() > 1) {
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    for (let r = 0; r < vals.length; r++)
      if (String(vals[r][0]).trim().toLowerCase() === name.toLowerCase()) { row = r + 2; break; }
  }
  if (row < 0) { sh.appendRow([name, "", "", new Date(), new Date(), 0]); row = sh.getLastRow(); }
  sh.getRange(row, c).setValue(JSON.stringify(picks || []));
  return { ok: true, project: name, n: (picks || []).length };
}

/* Layers emailed in.

   Apps Script cannot receive mail, but it can READ the owner's mailbox. Anyone can
   therefore email a site plan to the owner's Gmail address with TREE LAYER in the
   subject, and this files the attachments into the shared folder. Run it from the
   menu, or put it on a time trigger to collect them by itself. */
const LAYER_MAIL_QUERY = 'subject:"TREE LAYER" has:attachment newer_than:30d';

/* Who is allowed to send a layer in.

   A subject line is not a control — anyone who learns the phrase can drop a file
   into the shared folder. The "Layer senders" tab is the control: one address per
   row, and only mail from those addresses is filed. An EMPTY list accepts only the
   owner's own address, so turning the trigger on before filling the tab cannot
   open the folder to the world. */
function ensureSenderSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName("Layer senders");
  if (!sh) {
    sh = ss.insertSheet("Layer senders");
    sh.appendRow(["EMAIL", "WHO", "NOTE"]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 3).setFontWeight("bold");
    sh.appendRow([Session.getEffectiveUser().getEmail() || "", "Owner", "Added automatically"]);
    sh.getRange("A5").setValue("One address per row. Only these senders can email a layer in.");
    sh.getRange("A6").setValue("A whole domain is allowed as @example.com.");
  }
  return sh;
}
function allowedSenders_() {
  const sh = ensureSenderSheet_();
  const out = {};
  const owner = String(Session.getEffectiveUser().getEmail() || "").toLowerCase();
  if (owner) out[owner] = 1;
  if (sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().forEach(function (r) {
      const v = String(r[0] || "").trim().toLowerCase();
      if (v && v.indexOf("@") >= 0 && v.indexOf(" ") < 0) out[v] = 1;
    });
  }
  return out;
}
// "Amin Sarang <amin@lsg.ca>" -> amin@lsg.ca
function senderAddress_(from) {
  const m = String(from || "").match(/<([^>]+)>/);
  return String(m ? m[1] : from).trim().toLowerCase();
}
function senderAllowed_(from, allow) {
  const a = senderAddress_(from);
  if (allow[a]) return true;
  const at = a.indexOf("@");
  return at >= 0 && !!allow[a.slice(at)];      // a whole domain, written as @example.com
}
function collectEmailedLayers_(rescan) {
  const folder = layerFolder_();
  const out = { ok: true, saved: 0, skipped: 0, names: [], refused: [], skippedNames: [],
                threads: 0, messages: 0, attachments: 0, owner: "" };
  try { out.owner = Session.getEffectiveUser().getEmail() || ""; } catch (e) {}

  /* rescan drops the "already filed" exclusion. Needed because a thread could
     previously be labelled without anything being filed from it — see below — and
     once labelled it never appeared in a search again. */
  const q = LAYER_MAIL_QUERY + (rescan ? "" : " -label:tree-layer-filed");
  out.query = q;
  let threads = [];
  try { threads = GmailApp.search(q, 0, 20); }
  catch (err) { return { ok: false, error: String(err).slice(0, 200), query: q }; }
  out.threads = threads.length;
  if (!threads.length) return out;

  let label = GmailApp.getUserLabelByName("tree-layer-filed");
  if (!label) label = GmailApp.createLabel("tree-layer-filed");
  const allow = allowedSenders_();
  out.allowed = Object.keys(allow);

  threads.forEach(function (th) {
    let savedHere = 0;
    th.getMessages().forEach(function (m) {
      out.messages++;
      if (!senderAllowed_(m.getFrom(), allow)) {
        const a = senderAddress_(m.getFrom());
        if (out.refused.indexOf(a) < 0) out.refused.push(a);
        return;
      }
      m.getAttachments().forEach(function (att) {
        out.attachments++;
        const name = att.getName();
        if (layerKindOf_(name) === "file") {
          out.skipped++;
          if (out.skippedNames.indexOf(name) < 0) out.skippedNames.push(name);
          return;
        }
        const old = folder.getFilesByName(name);
        while (old.hasNext()) old.next().setTrashed(true);
        folder.createFile(att.copyBlob().setName(name));
        out.saved++; savedHere++; out.names.push(name);
      });
    });
    /* LABELLED ONLY IF SOMETHING WAS ACTUALLY FILED FROM IT.

       This used to label every thread it looked at, whether or not anything came
       out of it. A message from a sender not yet on the list, or one whose
       attachment was the wrong type, was marked "filed" and then excluded from
       every later search — so fixing the list or resending changed nothing and the
       mail appeared to vanish. A thread is only done when a file came out of it. */
    if (savedHere) th.addLabel(label);
  });
  if (out.saved) ensureAuditSheet_().appendRow([new Date(), "Layers emailed in", "", out.saved, 0,
                                                "gmail", out.names.join(", ").slice(0, 200), ""]);
  return out;
}

function collectEmailedLayersMenu_() { collectMailReport_(false); }
function rescanEmailedLayersMenu_() { collectMailReport_(true); }

/* Says what it found at every stage, because "nothing new" on its own gives no way
   to tell a mailbox with no mail in it from a search, a sender check or a file-type
   check quietly rejecting everything. */
function collectMailReport_(rescan) {
  const ui = SpreadsheetApp.getUi();
  const r = collectEmailedLayers_(rescan);
  if (!r.ok) {
    ui.alert("Could not read the mailbox.\n\n" + r.error +
             "\n\nIf this mentions authorisation, run this once from the Apps Script editor to grant Gmail access.");
    return;
  }
  const lines = [];
  lines.push("Searched: " + r.query);
  lines.push("");
  lines.push("Threads matching:      " + r.threads);
  lines.push("Messages examined:     " + r.messages);
  lines.push("Attachments seen:      " + r.attachments);
  lines.push("Filed:                 " + r.saved);
  if (r.names.length)        lines.push("   " + r.names.join("\n   "));
  if (r.skipped)             lines.push("Wrong file type:       " + r.skipped + "  (" + r.skippedNames.join(", ") + ")");
  if (r.refused.length)      lines.push("Sender not on the list: " + r.refused.join(", "));
  lines.push("");
  lines.push("Allowed senders: " + ((r.allowed && r.allowed.length) ? r.allowed.join(", ") : "(none — this account is " + (r.owner || "unknown") + ")"));
  if (!r.threads) {
    lines.push("");
    lines.push("No thread matched. Check that the subject contains TREE LAYER, that the");
    lines.push("message has an attachment, and that it is less than 30 days old.");
    if (!rescan) lines.push("If you have collected this message before, use \"Rescan all mail\".");
  }
  ui.alert("Layers emailed in", lines.join("\n"), ui.ButtonSet.OK);
}
/* NO TRAILING UNDERSCORE, deliberately. Apps Script hides functions ending in "_"
   from the trigger dropdown — that underscore is the convention for private
   helpers — so a trigger target must not have one. */
function hourlyLayerMail() { try { collectEmailedLayers_(); } catch (e) {} }

function openSendersMenu_() {
  const sh = ensureSenderSheet_();
  SpreadsheetApp.getActiveSpreadsheet().setActiveSheet(sh);
  SpreadsheetApp.getUi().alert("Who may email layers in",
    "Put one address per row in column A of this tab. Only those senders can email a " +
    "layer into the shared folder; anything else is left in the mailbox untouched.\n\n" +
    "A whole firm can be allowed by writing just the domain, as @example.com.\n\n" +
    "Your own address is always allowed. An empty tab therefore means only you.",
    SpreadsheetApp.getUi().ButtonSet.OK);
}

/* ------------------------------------------------------------------ *
 *  TOOLS THE APP CAN RUN ITSELF
 *
 *  Crews have no access to the Sheet — only the owner does — so anything they need
 *  during a job has to be reachable from the phone.
 *
 *  These are driven ONE BATCH PER REQUEST, with the app looping and showing progress.
 *  A single long request would hit Apps Script's 6-minute ceiling on a big inventory
 *  and the phone could not tell whether it had worked. Batch-at-a-time means no
 *  execution-limit problem, a real progress bar, and the crew can stop half way.
 *
 *  Destructive tools are deliberately NOT here: archiving a project, restoring
 *  comments, clearing data, seeding species and setting the key stay in the Sheet,
 *  where only the owner can reach them.
 * ------------------------------------------------------------------ */

// Rows with a comment that has not been tidied yet.
/* Every tool is scoped to a project (and optionally a recorder). A crew working one
   job should not be spending quota, or waiting, on the other 700 trees in the sheet —
   which is exactly what happened: three trees in view and "698 to go". */
function scopeFilter_(cols, project, cruiser) {
  const iP = cols.indexOf("PROJECT"), iC = cols.indexOf("CRUISER");
  const p = String(project || "").trim().toLowerCase();
  const c = String(cruiser || "").trim().toLowerCase();
  return function (row) {
    if (p && !(iP >= 0 && String(row[iP] || "").trim().toLowerCase() === p)) return false;
    if (c && !(iC >= 0 && String(row[iC] || "").trim().toLowerCase() === c)) return false;
    return true;
  };
}

/* ------------------------------------------------------------------ *
 *  v167 — REPORT STYLE, AND ONE COMMENT AT A TIME
 *
 *  Chris: "Do we have an option to use Gemini to improve wording of the comments?"
 *  — then "Do both": a stronger rewrite into report style for the whole job, and a
 *  ✨ button on the tree form that improves the one comment in front of him.
 *
 *  The tidy fixes spelling and punctuation and leaves the voice alone. Report style
 *  goes further — complete sentences, third person, the defects before the site
 *  conflicts — but under the SAME rule: nothing added, nothing removed. A rewrite
 *  that invents a cause or a recommendation is worse than a note with typos, because
 *  it reads as the arborist's own finding.
 *
 *  The original dictation is kept in CMNT_RAW the first time anything touches a
 *  comment (tidy, report style or ✨) and "Put the original wording back" restores it.
 * ------------------------------------------------------------------ */
const AI_TERMS_ = "co-dominant, epicormic, deadwood, chlorotic, necrosis, girdling, included bark, " +
  "canker, dieback, root flare, scaffold, leader, sapsucker, diplodia, nectria, Ganoderma, EAB";
function reportPrompt_(items) {
  const numbered = items.map(function (t, i) { return (i + 1) + ". " + t; }).join("\n");
  return "You are editing field notes about individual trees for a consulting arborist's report. " +
    "Rewrite each numbered note in concise, professional report style.\n\n" +
    "Rules:\n" +
    "- Complete sentences, third person, present tense, plain professional arboricultural wording " +
    "(for example: \"The tree has co-dominant stems with included bark at 2 m.\").\n" +
    "- Put condition, structure and defects first, then site conflicts, then any work the note already states.\n" +
    "- Fix spelling, punctuation and misheard terms: " + AI_TERMS_ + ".\n" +
    "- Keep every measurement, percentage, count, height, direction and species name exactly as given.\n" +
    "- DO NOT add observations, causes, diagnoses, risk ratings or recommendations that are not in the note.\n" +
    "- DO NOT remove information. No headings, no bullet points, no quotation marks. About the same length or shorter.\n" +
    "- If a note is already in report style, return it unchanged. If it is empty or meaningless, return it unchanged.\n\n" +
    "Return ONLY a JSON array of " + items.length + " strings, in the same order, no other text.\n\n" +
    "Notes:\n" + numbered;
}
/* Same contract as geminiTidyBatch_: an array the same length as the input, or null
   (a reply that does not line up is thrown away rather than risk a note landing on
   the wrong tree), or { error }. */
function geminiReportBatch_(items, key) {
  const chars = items.join("").length;
  const maxTok = Math.min(16000, Math.max(2000, Math.round(chars / 1.6) + 1200));
  let txt;
  try { txt = geminiCall_(reportPrompt_(items), key, maxTok); }
  catch (e) { return { error: String(e).slice(0, 200) }; }
  let out;
  try { out = JSON.parse(String(txt).replace(/^```(?:json)?/i, "").replace(/```$/, "").trim()); }
  catch (e) { return null; }
  if (!Array.isArray(out) || out.length !== items.length) return null;
  return out.map(function (x) { return String(x == null ? "" : x).trim(); });
}

/* The rows report style works through: every comment in scope, in sheet order. A
   comment is not marked once rewritten, so the run is walked with a CURSOR (the last
   row done) rather than a "still to do" test — a second run simply goes again, and a
   note already in report style comes back unchanged. */
function reportRows_(project, cruiser) {
  const sh = ensureTreeSheet_();
  const cols = sheetCols_();
  const iC = cols.indexOf("COMMENTS"), iR = cols.indexOf("CMNT_RAW"), iT = cols.indexOf("CMNT_TIDY");
  if (sh.getLastRow() < 2) return { sh: sh, cols: cols, rows: [], todo: [], iC: iC, iR: iR, iT: iT };
  const n = sh.getLastRow() - 1;
  const vals = sh.getRange(2, 1, n, cols.length).getValues();
  const inScope = scopeFilter_(cols, project, cruiser);
  const todo = [];
  if (iC >= 0) for (let r = 0; r < n; r++) if (inScope(vals[r]) && String(vals[r][iC] || "").trim()) todo.push(r);
  return { sh: sh, cols: cols, rows: vals, todo: todo, iC: iC, iR: iR, iT: iT };
}
/* One batch after row `after` (-1 to start), then return; the app waits and asks for
   the next, exactly as the tidy does. */
function reportOneBatch_(project, cruiser, after) {
  const key = geminiKey_();
  if (!key) return { ok: false, error: "no key set on the Sheet" };
  const st = reportRows_(project, cruiser);
  if (st.iC < 0 || st.iR < 0) return { ok: false, error: "no COMMENTS / CMNT_RAW columns" };
  const from = isFinite(Number(after)) ? Number(after) : -1;
  const left = st.todo.filter(function (r) { return r > from; });
  if (!left.length) return { ok: true, done: 0, edited: 0, remaining: 0, finished: true, next: from };
  const idx = [], texts = [];
  let chars = 0;
  for (let i = 0; i < left.length && idx.length < GEMINI_BATCH; i++) {
    const t = String(st.rows[left[i]][st.iC] || "");
    if (idx.length && chars + t.length > GEMINI_MAX_CH) break;
    idx.push(left[i]); texts.push(t); chars += t.length;
  }
  const fixed = geminiReportBatch_(texts, key);
  if (!fixed || fixed.error) {
    const err = (fixed && fixed.error) ? String(fixed.error) : "the reply did not line up and was discarded";
    return { ok: false, error: err.slice(0, 160), daily: /429/.test(err) && /billing/i.test(err), remaining: left.length, next: from };
  }
  let edited = 0;
  idx.forEach(function (rowIdx, k) {
    const was = String(st.rows[rowIdx][st.iC] == null ? "" : st.rows[rowIdx][st.iC]);
    if (!String(st.rows[rowIdx][st.iR] || "").trim()) st.rows[rowIdx][st.iR] = was;   // the first wording, once
    st.rows[rowIdx][st.iC] = fixed[k];
    if (st.iT >= 0) st.rows[rowIdx][st.iT] = fixed[k];   // v171: so the tidy does not send it again
    if (String(fixed[k]).trim() !== was.trim()) edited++;
  });
  st.sh.getRange(2, 1, st.rows.length, st.cols.length).setValues(st.rows);
  SpreadsheetApp.flush();
  const rem = left.length - idx.length;
  return { ok: true, done: idx.length, edited: edited, remaining: rem, finished: rem === 0,
           next: idx[idx.length - 1], model: geminiModel_() };
}

/* ✨ ONE COMMENT, NOTHING WRITTEN. The phone sends the text, gets the suggestion back
   and shows it beside the original; only the person decides whether it is saved. */
function improveComment_(text, style) {
  const key = geminiKey_();
  if (!key) return { ok: false, error: "nokey" };
  const t = String(text || "").trim().slice(0, 1500);
  if (!t) return { ok: false, error: "empty" };
  const r = style === "tidy" ? geminiTidyBatch_([t], key) : geminiReportBatch_([t], key);
  if (!r || r.error) {
    const err = r && r.error ? String(r.error) : "the reply could not be read";
    return { ok: false, error: err.slice(0, 160), daily: /429/.test(err) && /billing/i.test(err) };
  }
  const out = String(r[0] || "").trim();
  return { ok: true, text: out || t, style: style === "tidy" ? "tidy" : "report", model: geminiModel_() };
}

function reportCommentsMenu_() {
  const ui = SpreadsheetApp.getUi();
  if (!geminiKey_()) { ui.alert("No AI key saved.\n\nTree Tools > Dictated comments > Set the AI key first."); return; }
  const props = PropertiesService.getScriptProperties();
  let after = Number(props.getProperty("REPORT_CURSOR"));
  if (!isFinite(after)) after = -1;
  const st = reportRows_("", "");
  const left = st.todo.filter(function (r) { return r > after; });
  if (!left.length) { props.deleteProperty("REPORT_CURSOR"); ui.alert("No comments to rewrite."); return; }
  if (ui.alert("Rewrite comments in report style",
      left.length + " comment(s), in about " + Math.ceil(left.length / GEMINI_BATCH) + " request(s)" +
      (after >= 0 ? " — carrying on where the last run stopped" : "") + ".\n\n" +
      "Complete sentences, third person, nothing added or removed. The original dictation is kept " +
      "in CMNT_RAW, and Put the original wording back restores it.\n\nContinue?", ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
  const started = Date.now();
  let done = 0, edited = 0, fails = 0, stopped = false, quota = false;
  while (true) {
    if (Date.now() - started > GEMINI_BUDGET) { stopped = true; break; }
    const r = reportOneBatch_("", "", after);
    if (!r.ok) { if (r.daily) { quota = true; break; } if (++fails >= 3) break; Utilities.sleep(GEMINI_GAP_MS); continue; }
    fails = 0; done += r.done; edited += r.edited; after = r.next;
    if (r.finished) break;
    Utilities.sleep(GEMINI_GAP_MS);
  }
  if (stopped || quota || fails) props.setProperty("REPORT_CURSOR", String(after)); else props.deleteProperty("REPORT_CURSOR");
  ensureAuditSheet_().appendRow([new Date(), "Comments in report style (AI)", "", done, edited,
                                 Session.getActiveUser().getEmail() || "unknown", geminiModel_(), ""]);
  ui.alert("Report style: " + done + " comment(s) checked, " + edited + " rewritten." +
    (quota ? "\n\nStopped: the free daily allowance is spent. It resets at midnight Pacific — run it again to carry on." : "") +
    (stopped ? "\n\nStopped at the time limit — run it again to carry on from here." : "") +
    (fails ? "\n\nStopped after repeated failed requests — Test the AI connection, then run it again." : "") +
    "\n\nThe original dictation is in CMNT_RAW.");
}

/* v171 — WHICH COMMENTS STILL NEED THE AI.

   Chris: "I don't want it to do all trees each time if already done unless they were
   edited." Two cases, and nothing else:
     - never tidied: CMNT_RAW is blank (the rule since v160);
     - tidied, then EDITED: CMNT_TIDY holds the words as the AI left them and COMMENTS
       no longer matches. Spacing is ignored, so a re-save that only moves a space is
       not an edit.
   A row tidied before v171 is given its CMNT_TIDY once, by tidyBaseline_ below. A row
   with CMNT_RAW but still no CMNT_TIDY is left alone, as before. */
function cmntSame_(a, b) {
  const f = function (x) { return String(x == null ? "" : x).replace(/\s+/g, " ").trim(); };
  return f(a) === f(b);
}
function tidyNeeded_(row, iC, iR, iT) {
  if (!String(row[iC] == null ? "" : row[iC]).trim()) return false;
  if (iR < 0 || !String(row[iR] == null ? "" : row[iR]).trim()) return true;
  const last = iT >= 0 ? String(row[iT] == null ? "" : row[iT]).trim() : "";
  return !!last && !cmntSame_(last, row[iC]);
}
function tidyEdited_(row, iR, iT) {
  return iR >= 0 && !!String(row[iR] == null ? "" : row[iR]).trim() && iT >= 0 && !!String(row[iT] == null ? "" : row[iT]).trim();
}
/* The first dictation stays in CMNT_RAW for good — an edit and a second tidy never
   replace it — and CMNT_TIDY takes the new wording, so the row is quiet again. */
function tidyMark_(row, iC, iR, iT, fixed) {
  if (!String(row[iR] == null ? "" : row[iR]).trim()) row[iR] = row[iC];
  row[iC] = fixed;
  if (iT >= 0) row[iT] = fixed;
}

/* ONCE, the first time v171 looks: every comment tidied before CMNT_TIDY existed is
   taken as it stands now. Without this, those rows (all of a finished job) could never
   be told apart from an edit, and an edit to any of them would never be tidied. Edits
   made before today are not caught; every edit from here on is. */
function tidyBaseline_(sh, vals, iC, iR, iT) {
  if (iT < 0 || iR < 0 || !vals.length) return 0;
  let props = null;
  try { props = PropertiesService.getScriptProperties(); if (props.getProperty("CMNT_TIDY_BASE")) return 0; } catch (e) { return 0; }
  let n = 0;
  const col = vals.map(function (row) {
    if (String(row[iR] == null ? "" : row[iR]).trim() && !String(row[iT] == null ? "" : row[iT]).trim() &&
        String(row[iC] == null ? "" : row[iC]).trim()) { row[iT] = row[iC]; n++; }
    return [row[iT]];
  });
  if (n) sh.getRange(2, iT + 1, col.length, 1).setValues(col);
  try { props.setProperty("CMNT_TIDY_BASE", new Date().toISOString() + " · " + n); } catch (e) {}
  return n;
}

function tidyPending_(project, cruiser) {
  const sh = ensureTreeSheet_();
  const cols = sheetCols_();
  const iC = cols.indexOf("COMMENTS"), iR = cols.indexOf("CMNT_RAW"), iT = cols.indexOf("CMNT_TIDY");
  if (sh.getLastRow() < 2) return { sh: sh, cols: cols, rows: [], todo: [], edits: 0, iC: iC, iR: iR, iT: iT };
  const n = sh.getLastRow() - 1;
  const vals = sh.getRange(2, 1, n, cols.length).getValues();
  tidyBaseline_(sh, vals, iC, iR, iT);
  const inScope = scopeFilter_(cols, project, cruiser);
  const todo = [];
  let edits = 0;
  if (iC >= 0 && iR >= 0) {
    for (let r = 0; r < n; r++) {
      if (!inScope(vals[r])) continue;
      if (tidyNeeded_(vals[r], iC, iR, iT)) { todo.push(r); if (tidyEdited_(vals[r], iR, iT)) edits++; }
    }
  }
  return { sh: sh, cols: cols, rows: vals, todo: todo, edits: edits, iC: iC, iR: iR, iT: iT, noRawCol: iR < 0 };
}

/* One batch, then return. The app waits 6.5 s and asks again, which is the same
   pacing the menu version uses and keeps the free tier happy. */
function tidyOneBatch_(project, cruiser) {
  const key = geminiKey_();
  if (!key) return { ok: false, error: "no key set on the Sheet" };
  const st = tidyPending_(project, cruiser);
  if (st.iC < 0 || st.iR < 0) return { ok: false, error: "no COMMENTS / CMNT_RAW columns" };
  if (!st.todo.length) return { ok: true, done: 0, remaining: 0, finished: true };

  const idx = [], texts = [];
  let chars = 0;
  for (let i = 0; i < st.todo.length && idx.length < GEMINI_BATCH; i++) {
    const t = String(st.rows[st.todo[i]][st.iC] || "");
    if (idx.length && chars + t.length > GEMINI_MAX_CH) break;
    idx.push(st.todo[i]); texts.push(t); chars += t.length;
  }

  const fixed = geminiTidyBatch_(texts, key);
  if (!fixed || fixed.error) {
    const err = (fixed && fixed.error) ? String(fixed.error) : "the reply did not line up and was discarded";
    const daily = /429/.test(err) && /billing/i.test(err);
    return { ok: false, error: err.slice(0, 160), daily: daily,
             remaining: st.todo.length, skipped: idx.length };
  }

  /* COUNT WHAT ACTUALLY CHANGED, not just what was processed. The prompt tells the
     model to return an already-correct note unchanged, so a run can legitimately edit
     nothing — and a run where the model is answering uselessly looks identical unless
     the two are counted apart. Once CMNT_RAW is written the row is never reconsidered
     (tidyPending_ wants it blank), so this is the only moment the difference is
     visible. */
  var edited = 0;
  idx.forEach(function (rowIdx, k) {
    var was = String(st.rows[rowIdx][st.iC] == null ? "" : st.rows[rowIdx][st.iC]);
    tidyMark_(st.rows[rowIdx], st.iC, st.iR, st.iT, fixed[k]);    // keeps the first dictation
    if (String(fixed[k]).trim() !== was.trim()) edited++;
  });
  st.sh.getRange(2, 1, st.rows.length, st.cols.length).setValues(st.rows);
  SpreadsheetApp.flush();
  return { ok: true, done: idx.length, edited: edited,
           remaining: st.todo.length - idx.length,
           finished: st.todo.length - idx.length === 0, model: geminiModel_() };
}

// Addresses, also one batch per request so a long fill cannot time the request out.
function addressOneBatch_(limit, project, cruiser) {
  const sh = ensureTreeSheet_();
  if (sh.getLastRow() < 2) return { ok: true, filled: 0, remaining: 0, finished: true };
  const cols = sheetCols_();
  const iA = cols.indexOf("ADDRESS"), iLa = cols.indexOf("LAT"), iLo = cols.indexOf("LON");
  if (iA < 0) return { ok: false, error: "no ADDRESS column" };
  const n = sh.getLastRow() - 1;
  const vals = sh.getRange(2, 1, n, cols.length).getValues();
  const inScope = scopeFilter_(cols, project, cruiser);
  const todo = [];
  for (let r = 0; r < n; r++) {
    if (!inScope(vals[r])) continue;
    if (!String(vals[r][iA] || "").trim() && vals[r][iLa] && vals[r][iLo]) todo.push(r);
  }
  if (!todo.length) return { ok: true, filled: 0, remaining: 0, finished: true };

  const take = Math.min(todo.length, parseInt(limit, 10) || 25);
  let filled = 0;
  for (let i = 0; i < take; i++) {
    const r = todo[i];
    const a = reverseGeocode_(vals[r][iLa], vals[r][iLo]);
    if (a) { vals[r][iA] = a; filled++; }
  }
  sh.getRange(2, 1, n, cols.length).setValues(vals);
  SpreadsheetApp.flush();
  return { ok: true, filled: filled, remaining: todo.length - take,
           finished: todo.length - take === 0 };
}

/* Everything a crew needs at the end of a job, put in Drive and handed back as links
   the phone can open: the workbook, the trees as CSV, a shapefile, GeoJSON, the photo
   match table, and the photos themselves zipped. */
function bundleForApp_(project, cruiser) {
  const proj = String(project || "").trim(), cru = String(cruiser || "").trim();
  const tag = ([proj || "AllProjects", cru].filter(String).join("_") || "AllTrees")
                .replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd_HHmm");
  const out = exportFolder_();
  const data = treeRowsFor_(proj, cru);
  if (!data.rows.length) return { ok: false, error: "no trees for that project" };

  const links = [];
  const put = function (blob, label) {
    const f = out.createFile(blob);
    f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    links.push({ name: label, url: f.getUrl(), mb: Math.round(blob.getBytes().length / 104857.6) / 10 });
  };

  try { rebuildCoordSheet_(); } catch (e) {}
  const dupNo = duplicateTreeNos_(data);
  const rpt = reportTableBlob_(data, tag);
  if (rpt) put(rpt, "Report table (.xlsx)" +
    (dupNo.pairs ? " — WARNING: " + dupNo.trees + " trees share a number with another tree"
                 : " — the report's own columns, formatted"));
  put(filteredWorkbookBlob_(data, tag), "All data (.xlsx) — every column, this project only");
  put(treesCsvBlob_(proj, cru), "All data (.csv) — the same columns");
  const shp = shapefileBlobs_(data, tag);
  /* v175: named for what is in it. Chris: "I think we should call that zipped file street
     trees instead of shapefile." */
  if (shp) put(Utilities.zip(shp, zipName_("StreetTrees", tag, data.crs, stamp)), "Street trees, points (.zip)");
  /* The protection zones and the canopy as DRAWN POLYGONS, not just a radius in a
     column — a zone that exists only as a number cannot be intersected with a
     grading limit, which is most of what a zone is for. */
  const tpzShp = bufferShapeBlobs_(data, tag, "tpz");
  if (tpzShp) put(Utilities.zip(tpzShp, zipName_("TPZ", tag, data.crs, stamp)),
                  "Tree protection zones, polygons (.zip)");
  const canShp = bufferShapeBlobs_(data, tag, "canopy");
  if (canShp) put(Utilities.zip(canShp, zipName_("Canopy", tag, data.crs, stamp)),
                  "Canopy, polygons (.zip)");
  put(geojsonBlob_(data, tag), "GeoJSON");
  /* v173: the protection works and plantings, a layer each — in the package already,
     now here too, so they can be downloaded without an email. */
  try {
    const works = featShapefileBlobs_(proj, tag, data.crs);
    if (works) put(Utilities.zip(works, zipName_("ProtectionWorks", tag, data.crs, stamp)),
                   "Protection works & plantings, a layer each (.zip)");
  } catch (e) {}
  put(attachTableBlob_(data, tag), "Photo attachment table (.csv)");

  const p = zipPhotos_(stamp, photoNamesFor_(data), tag);
  (p.zips || []).forEach(function (z) {
    links.push({ name: "Photos — " + z.name + " (" + z.count + ")", url: z.url, mb: z.mb });
  });

  ensureAuditSheet_().appendRow([new Date(), "Download bundle", proj, data.rows.length,
                                 (p.total || 0), cru || "app", "", ""]);
  return { ok: true, trees: data.rows.length, photos: p.total || 0, links: links };
}

/* ------------------------------------------------------------------ *
 *  Derived fields, recalculated on the Sheet
 *
 *  The app works these out as you record a tree, but the Sheet only STORED them.
 *  Type a DBH straight into a cell, paste in rows, or correct a diameter here, and
 *  crown, height, TPZ, replacements and risk kept their old values — or stayed
 *  blank — with nothing to say so. These are the same formulas the app uses.
 * ------------------------------------------------------------------ */

// Pretzsch et al. (2015) 95% quantile, ln(cr) = a + alpha*ln(d). Species-specific
// values where the study measured them, otherwise the allometric type by genus.
const ALLOM_TYPE_GS = { T1:[-0.3512,0.5812,"type 1 large/moderate"], T2:[-1.0065,0.6575,"type 2 medium/medium"],
                        T3:[-1.4936,0.7985,"type 3 medium/steep"],
                        T4:[-0.3947,0.4821,"type 4 medium/flat"], T5:[-0.6754,0.3899,"type 5 small/flat"] };
/* The labels are the app's, word for word, so a crown recalculated here writes the
   same CROWN_BAS text the phone would have written. A basis line that changed
   wording on every recalculation would be worse than none. */
const ALLOM_RULES_GS = [
  [/sycamore maple|acer pseudoplatanus/i,-0.4446,0.5339,"Acer pseudoplatanus (measured)"],
  [/english oak|pedunculate oak/i,-1.4370,0.8157,"Quercus robur (measured)"],
  [/european beech/i,0.0111,0.4710,"Fagus sylvatica (measured)"],
  [/littleleaf linden|small.?leaf(ed)? lime/i,-0.3375,0.5728,"Tilia cordata (measured)"],
  [/wych elm|scotch elm/i,-0.2066,0.5763,"Ulmus glabra (measured)"],
  [/european ash\b/i,-0.8089,0.6052,"Fraxinus excelsior (measured)"],
  [/european white birch|silver birch/i,-0.9688,0.6483,"Betula pendula (measured)"],
  [/european hornbeam/i,-0.1744,0.5470,"Carpinus betulus (measured)"],
  [/horse.?chestnut/i,-0.5481,0.6011,"Aesculus hippocastanum (measured)"],
  [/london plane/i,-0.5540,0.6532,"Platanus x hispanica (measured)"],
  [/black locust/i,-0.4345,0.5822,"Robinia pseudoacacia (measured)"],
  [/european mountain ash|european rowan/i,-0.3534,0.4621,"Sorbus aucuparia (measured)"],
  [/norway spruce/i,-0.6713,0.5083,"Picea abies (measured)"],
  [/white spruce/i,-1.7910,0.8276,"Picea glauca (measured)"],
  [/scots pine|scotch pine/i,-1.0345,0.6381,"Pinus sylvestris (measured)"],
  [/douglas.?fir/i,-1.2808,0.7522,"Pseudotsuga menziesii (measured)"],
  [/silver fir/i,-0.1366,0.4239,"Abies alba (measured)"],
  [/european larch/i,-1.2919,0.7131,"Larix decidua (measured)"],
  [/\balder\b/i,-0.8563,0.6507,"Alnus (measured)"],
  /* THESE FOUR REGEXES ARE THE APP'S, CHARACTER FOR CHARACTER. They had drifted: the
     app had gained "nettle tree", "hop ?hornbeam", "hardy rubber", "euyonomous",
     "beauty ?bush", "buffalo ?berry", "buttonbush" and "columnar" and this copy had
     not, so six of the 605 species on the list were assigned a different allometric
     type here than on the phone — European Nettle Tree read 55% wider on the Sheet,
     and Beauty Bush, Buffalo Berry, Common Buttonbush and Euyonomous 32% narrower.
     If you edit one table, edit the other and re-run the crown comparison. */
  ["T1",/elm|linden|basswood|lime\b|beech|hornbeam|plane|sycamore|chestnut|buckeye|locust|hackberry|nettle tree|walnut|butternut|catalpa|mulberry|coffee ?tree|tulip ?tree|sweet ?gum|zelkova|corktree|yellowwood|pagoda|poplar|cottonwood|aspen|willow|wingnut|silver ?maple/i],
  ["T3",/\boak\b/i],
  ["T4",/maple|spruce|\bfir\b|hemlock|box ?elder/i],
  ["T2",/ash\b|birch|pine\b|larch|tamarack|crab ?apple|\bapple\b|cherry|plum|apricot|peach|almond|\bpear\b|hawthorn|serviceberry|juneberry|magnolia|redbud|dogwood|ironwood|hop ?hornbeam|hickory|pecan|honey ?locust|ginkgo|katsura|black ?gum|tupelo|mountain ?ash|whitebeam|rowan|goldenchain|fringe ?tree|hardy rubber|persimmon|sassafras|birch/i],
  ["T5",/cedar|arborvitae|juniper|yew|cypress|thuja|columnar|hazelnut|corylus|lilac|spirea|spiraea|euonymus|euyonomous|spindle|viburnum|honeysuckle|privet|barberry|\brose\b|ninebark|hydrangea|cotoneaster|sumac|elder|buckthorn|witch ?hazel|smoke ?tree|beauty ?bush|buffalo ?berry|buttonbush|shrub/i]
];
const COMPACT_GS = /fastigiat|columnar|column\b|pyramidal|obelisk|sentry|spire|skyrocket|pencil|upright|narrow|slender|sentinel|tower|stately/i;
const DWARF_GS   = /dwarf|globe|globosum|globosa|compact|nana|\bmini|bush form|umbrella/i;
const WEEP_GS    = /weeping|pendula|pendulous|cascade|cascading/i;

/* Returns { r, why } rather than a bare number, mirroring the app's estimateCrown,
   so a crown recalculated on the Sheet can write the same CROWN_BAS the phone would.
   The "why" matters: CROWN_BAS exists so nothing in the export is mistaken for a
   field measurement, and a basis line is only worth having if it is true. */
function crownRadiusGs_(species, dbh, stems) {
  const d = parseFloat(dbh);
  if (!isFinite(d) || d <= 0) return null;
  const nm = String(species || "");
  let a = null, al = null, why = "";
  for (let i = 0; i < ALLOM_RULES_GS.length; i++) {
    const r = ALLOM_RULES_GS[i];
    if (typeof r[0] === "string") {
      if (r[1].test(nm)) { const t = ALLOM_TYPE_GS[r[0]]; a = t[0]; al = t[1]; why = t[2]; break; }
    }
    else if (r[0].test(nm)) { a = r[1]; al = r[2]; why = r[3]; break; }
  }
  if (a == null) { const t = ALLOM_TYPE_GS.T2; a = t[0]; al = t[1]; why = "unmatched, " + t[2]; }
  let k = 1, fwhy = "";
  if (COMPACT_GS.test(nm))   { k = 0.45; fwhy = "columnar form"; }
  else if (DWARF_GS.test(nm)){ k = 0.55; fwhy = "dwarf/globe form"; }
  else if (WEEP_GS.test(nm)) { k = 0.80; fwhy = "weeping form"; }
  let cr = Math.exp(a) * Math.pow(d, al) * k;
  const n = parseInt(stems, 10) || 1;
  if (n > 1) cr *= Math.min(1.6, Math.pow(n, 0.18));
  const parts = [why, fwhy, n > 1 ? n + " stems" : ""].filter(function (x) { return x; });
  return { r: Math.round(cr * 10) / 10, why: parts.join(", ") };
}
/* The Town of Aurora ArcPad crown equation, species-independent, ported verbatim from
   Sub calculate in STRTREES.VBS — the same equation the app uses when the phone is set
   to the Aurora crown method. Without it here the Sheet could not reproduce that
   method at all, and a recalculation silently rewrote those crowns with the Pretzsch
   species allometry while leaving CROWN_BAS still claiming the Aurora equation. */
function auroraCrownDiaGs_(dbh) {
  const d = parseFloat(dbh);
  if (!isFinite(d) || d <= 0) return null;
  if (d < 3) return 1;
  return Math.round(-0.0011*d*d + 0.2705*d + 1);
}
// The Town of Aurora ArcPad equations, unchanged.
function auroraHeightGs_(dbh) {
  const d = parseFloat(dbh);
  if (!isFinite(d) || d <= 0) return null;
  if (d < 2) return 1;
  if (d > 54) return 26;
  return Math.round(0.0003*d*d*d - 0.0226*d*d + 0.771*d + 0.6769);
}
function tpzGs_(dbh) {
  const d = parseFloat(dbh);
  if (!isFinite(d) || d <= 0) return null;
  return Math.round(Math.max(2.4, d/10) * 10) / 10;
}
function replGs_(dbh) {
  const d = parseFloat(dbh);
  if (!isFinite(d) || d <= 0) return null;
  if (d <= 20) return 0;
  if (d <= 30) return 1;
  if (d <= 40) return 2;
  if (d <= 50) return 3;
  if (d <= 100) return 4;
  return 5;
}
const LOF_IMPACT_GS = {
  Improbable:{ "Very low":"Unlikely", Low:"Unlikely", Medium:"Unlikely", High:"Unlikely" },
  Possible:  { "Very low":"Unlikely", Low:"Unlikely", Medium:"Unlikely", High:"Somewhat likely" },
  Probable:  { "Very low":"Unlikely", Low:"Unlikely", Medium:"Somewhat likely", High:"Likely" },
  Imminent:  { "Very low":"Unlikely", Low:"Somewhat likely", Medium:"Likely", High:"Very likely" }
};
const RISK_MATRIX_GS = {
  "Unlikely":        { Negligible:"Low", Minor:"Low", Significant:"Low", Severe:"Low" },
  "Somewhat likely": { Negligible:"Low", Minor:"Low", Significant:"Moderate", Severe:"Moderate" },
  "Likely":          { Negligible:"Low", Minor:"Moderate", Significant:"High", Severe:"High" },
  "Very likely":     { Negligible:"Low", Minor:"Moderate", Significant:"High", Severe:"Extreme" }
};
function riskGs_(lof, failpote, health, impact, target, conseq) {
  let L = String(lof || "").trim();
  if (!L) {
    const h = String(health || "");
    L = (h === "Dead" || h === "Death imminent") ? "Imminent"
      : ({ Low:"Improbable", Medium:"Possible", High:"Probable" })[String(failpote || "")] || "";
  }
  let I = String(impact || "").trim();
  if (!I) I = ({ Rare:"Very low", Occasional:"Low", Frequent:"Medium", Constant:"High" })[String(target || "")] || "";
  const C = String(conseq || "").trim();
  if (!L || !I || !C) return "";
  const comb = (LOF_IMPACT_GS[L] || {})[I] || "";
  return (RISK_MATRIX_GS[comb] || {})[C] || "";
}

/* ------------------------------------------------------------------ *
 *  DERIVED FIGURES FILLED ON THE WAY OUT
 *
 *  THE EXPORTED EXCEL WAS SHIPPING AN EMPTY TREE PROTECTION ZONE COLUMN. The
 *  Sheet only ever STORES these figures: they are written when a tree is saved in
 *  the form on the phone, so a tree that was imported from a client's shapefile
 *  and never opened carries a DBH and nothing else. On the job this came from that
 *  was 231 rows of 735 with a TPZ and 504 without, and filteredWorkbookBlob_ dumps
 *  data.rows verbatim — a blank cell in the Sheet is a blank cell in the Excel.
 *  A tree protection plan whose protection-zone column is two-thirds empty is not
 *  a tree protection plan.
 *
 *  None of these are judgement calls: each follows from the DBH by a published
 *  rule, and the app has filled them on its own exports since v118 (derivedFor /
 *  DERIVED_ON_EXPORT in index.html). This is the same treatment for the exports
 *  that are built here, so the two paths agree.
 *
 *  TWO RULES MAKE THIS SAFE:
 *
 *  1. ONLY BLANKS ARE FILLED. Anything already in the Sheet is somebody's
 *     measurement or somebody's correction and is never overwritten — that is what
 *     separates this from recalcDerivedMenu_, which deliberately recomputes
 *     everything and takes a backup first because it can.
 *  2. NOTHING IS WRITTEN BACK. This works on a copy of the rows. An export must
 *     not edit the data it is exporting, or a download quietly becomes an edit and
 *     the audit trail stops meaning anything.
 *
 *  The basis columns come with the numbers. A figure that arrived from an equation
 *  must say so, or the next reader takes it for a field measurement.
 * ------------------------------------------------------------------ */

/* A shrub is named as one — the recorder's judgement, not a DBH threshold, which
   cannot separate a 1 cm juniper from a 5 cm pear that does get a zone. Matches
   isShrubTree in index.html. */
function isShrubGs_(species) { return /^\s*shrub\b/i.test(String(species || "")); }

/* `taxa` maps a common name to [botanical, family, genus] and `itree` to its i-Tree
   type — the same two lookups recalcDerived_ uses, passed in rather than read here so
   this stays a pure function the suite can drive. Both are optional.

   THE BOTANICAL NAME WAS BLANK ON 552 OF 735 ROWS in the first real report table,
   while the Species tab held it for most of them and a handful of rows of the SAME
   species carried it. That is the shape of a lookup that is applied when a tree is
   saved and never again: an imported tree, or one recorded before the species was
   added to the list, keeps the gap forever unless somebody runs Recalculate. A
   report table with an empty Botanical Name column is not a report table, and the
   name is not a judgement — it follows from the common name by the Sheet's own
   species list. So the export fills it, like every other derived column, and writes
   nothing back. */
function fillDerivedForExport_(data, taxa, itree) {
  const cols = data.cols || [];
  const i = {}; cols.forEach(function (c, k) { i[c] = k; });
  const raw   = function (row, k) { return i[k] == null ? "" : (row[i[k]] == null ? "" : row[i[k]]); };
  const blank = function (row, k) { return String(raw(row, k)).trim() === ""; };
  const put   = function (row, k, v) { if (i[k] != null && v != null && v !== "") row[i[k]] = v; };
  /* A basis cell claiming "measured" over an EMPTY number is not a measurement to
     protect — there is no number it could be describing — so it is replaced along
     with the figure it would otherwise misdescribe. */
  const putBasis = function (row, k, v) {
    if (blank(row, k) || /^measured$/i.test(String(raw(row, k)).trim())) put(row, k, v);
  };

  const rows = (data.rows || []).map(function (r) {
    const row = r.slice();
    const sp0 = String(raw(row, "SPECIES") || "").trim();

    /* The taxonomy first, because it does NOT depend on a DBH: a stump, a garden bed
       and a tree with no diameter recorded still have a species name, and still
       belong in the report under their botanical name. */
    if (sp0) {
      const tx = taxa && taxa[sp0];
      if (tx) {
        if (blank(row, "BOTANICAL")) put(row, "BOTANICAL", tx[0]);
        if (blank(row, "FAMILY"))    put(row, "FAMILY",    tx[1]);
        if (blank(row, "GENUS"))     put(row, "GENUS",     tx[2]);
      }
      if (itree && itree[sp0] && blank(row, "ITREE")) put(row, "ITREE", itree[sp0]);
    }

    const dbh = parseFloat(raw(row, "DBH"));
    if (!isFinite(dbh) || dbh <= 0) return row;
    const sp = sp0;

    if (blank(row, "TPZ_M") && !isShrubGs_(sp)) put(row, "TPZ_M", tpzGs_(dbh));

    if (blank(row, "HEIGHT")) {
      const h = auroraHeightGs_(dbh);
      if (h != null) { put(row, "HEIGHT", h); putBasis(row, "HGT_BAS", "estimated: Aurora equation"); }
    }

    if (blank(row, "CROWN_RAD") || blank(row, "CROWN_DIA")) {
      /* The crown is estimated with THE METHOD THIS TREE WAS COLLECTED WITH, which
         is what CROWN_BAS records — filling an Aurora-method tree with the Pretzsch
         species allometry would put a number from a different method in the middle
         of a column of Aurora ones. */
      const bas = String(raw(row, "CROWN_BAS") || "").trim();
      let rad = null, why = "";
      if (/aurora/i.test(bas)) {
        const d = auroraCrownDiaGs_(dbh);
        if (d != null) { rad = Math.round(d / 2 * 10) / 10; why = "estimated: Aurora equation"; }
      } else {
        const cr = crownRadiusGs_(sp, dbh, raw(row, "STEMS"));
        if (cr) { rad = cr.r; why = ("estimated: " + cr.why).slice(0, 30); }
      }
      if (rad != null) {
        if (blank(row, "CROWN_RAD")) put(row, "CROWN_RAD", rad);
        if (blank(row, "CROWN_DIA")) put(row, "CROWN_DIA", Math.round(rad * 20) / 10);
        putBasis(row, "CROWN_BAS", why);
      }
    }

    if (blank(row, "REPL_REQ")) {
      const removing = /^Removal/i.test(String(raw(row, "RECOTREA") || "")) ||
                       /^(Removed|Stump removed)$/i.test(String(raw(row, "ACTIVITY") || ""));
      const rp = replGs_(dbh);
      /* A tree that is staying requires no replacements, and 0 is the answer rather
         than a blank — a blank reads as "not worked out yet" and gets chased. */
      if (rp != null && i["REPL_REQ"] != null) row[i["REPL_REQ"]] = removing ? rp : 0;
    }

    if (blank(row, "RISK")) {
      put(row, "RISK", riskGs_(raw(row, "LOF"), raw(row, "FAILPOTE"), raw(row, "HEALTH"),
                               raw(row, "IMPACT"), raw(row, "TARGET"), raw(row, "CONSEQ")));
    }
    return row;
  });

  return { cols: cols, rows: rows };
}

/* ==================================================================== *
 *  THE PROJECT'S FRAME AND THE VALUATION, KEPT ON THE SHEET
 *
 *  X, Y and TREE_VAL reached the exports the APP builds and not the ones the
 *  SHEET builds, for one reason: the two things they need — the .prj the project's
 *  data arrived in, and the appraisal parameters — lived only in localStorage on
 *  whichever phone did the import. A Sheet cannot project a coordinate without
 *  knowing the frame, and it cannot value a tree without the replacement cost.
 *
 *  So both now live on the Sheet, where they are also VISIBLE AND EDITABLE. That
 *  second part is worth as much as the first: the replacement cost is a number the
 *  Region reviews, and a .prj can now be pasted in for a project that was set up on
 *  a device which never saw the client's shapefile.
 *
 *  WHICH COPY WINS: the Sheet's, for anything the Sheet builds. The app pushes its
 *  own settings up whenever they are changed there, so a change made in the app
 *  replaces what is here. Edit the Sheet and it holds until someone changes the same
 *  setting in the app. There is no merge and there should not be one — a silent
 *  merge of two replacement costs is how a report goes out at the wrong rate.
 * ==================================================================== */

/* ==================================================================== *
 *  THE PROJECT SETUP, SHARED BETWEEN DEVICES
 *
 *  Chris: "Can we make this work so the uploads and entered information from one
 *  device for a project are available for all to use on other devices, so two or
 *  more users can continue assembling the project on different devices?"
 *
 *  The trees, the fences, the plantings and the detail-drawing library already
 *  travel. What did not was everything that makes a DOCUMENT out of them: the
 *  title block, the section list, the label settings, the layer symbology. Two
 *  people could hold the same 158 trees and produce two plans that look nothing
 *  alike.
 *
 *  ONE ROW PER PROJECT, carrying a JSON blob and a REVISION NUMBER. The revision is
 *  the whole safety mechanism: a device says which revision it is editing from, and
 *  a write against a stale one is REFUSED rather than applied. That is what turns
 *  "last save wins silently" — which is how ten minutes of somebody's title block
 *  disappears — into a question the app can put on screen.
 *
 *  A cell holds 50,000 characters, so the blob is split across four of them. Past
 *  that the write is refused with the size named, because a silent truncation of a
 *  settings blob is a corrupted setup nobody can account for.
 * ==================================================================== */
const KIT_SHEET = "Project setup";
const KIT_CHUNKS = 4, KIT_CHUNK = 45000;
const KIT_HEAD = ["Project", "Rev", "UpdatedAt", "UpdatedBy", "Device",
                  "Setup 1", "Setup 2", "Setup 3", "Setup 4"];

function ensureKitSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(KIT_SHEET);
  if (!sh) {
    sh = ss.insertSheet(KIT_SHEET);
    sh.getRange(1, 1, 1, KIT_HEAD.length).setValues([KIT_HEAD]).setFontWeight("bold");
    sh.setFrozenRows(1);
    sh.setColumnWidth(1, 240);
    /* Nobody edits this tab by hand — it is a machine record, and a half-typed brace
       in it is a project setup that will not parse on anybody's phone. */
    sh.getRange(1, 1).setNote("Written by the app. Do not edit by hand.");
  }
  return sh;
}
function kitRowFor_(sh, project) {
  const want = String(project || "").trim().toLowerCase();
  if (!want || sh.getLastRow() < 2) return 0;
  const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
  for (let i = 0; i < vals.length; i++) {
    if (String(vals[i][0] || "").trim().toLowerCase() === want) return i + 2;
  }
  return 0;
}
function kitGet_(project) {
  const sh = ensureKitSheet_();
  const r = kitRowFor_(sh, project);
  if (!r) return { ok: true, rev: 0, kit: "" };
  const v = sh.getRange(r, 1, 1, KIT_HEAD.length).getValues()[0];
  let blob = "";
  for (let i = 0; i < KIT_CHUNKS; i++) blob += String(v[5 + i] == null ? "" : v[5 + i]);
  return { ok: true, rev: Number(v[1]) || 0, kit: blob,
           at: v[2] ? String(v[2]) : "", by: String(v[3] || ""), device: String(v[4] || "") };
}
/* baseRev is the revision the device believes it is editing. A mismatch means
   somebody else wrote in between, and the CURRENT setup comes back with the refusal
   so the app can show what differs without a second request. */
function kitPut_(project, kit, baseRev, by, device) {
  const name = String(project || "").trim();
  if (!name) return { ok: false, error: "no project named" };
  const blob = String(kit == null ? "" : kit);
  if (blob.length > KIT_CHUNKS * KIT_CHUNK) {
    return { ok: false, error: "the project setup is " + Math.round(blob.length / 1024) +
             " KB, over the " + Math.round(KIT_CHUNKS * KIT_CHUNK / 1024) + " KB a row holds" };
  }
  const lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e) { return { ok: false, error: "the Sheet was busy" }; }
  try {
    const sh = ensureKitSheet_();
    let r = kitRowFor_(sh, name);
    const have = r ? Number(sh.getRange(r, 2).getValue()) || 0 : 0;
    const base = Number(baseRev) || 0;
    if (have !== base) {
      const cur = kitGet_(name);
      cur.ok = false; cur.conflict = true;
      return cur;
    }
    if (!r) { r = sh.getLastRow() + 1; sh.getRange(r, 1).setValue(name); }
    const parts = [];
    for (let i = 0; i < KIT_CHUNKS; i++) parts.push(blob.substr(i * KIT_CHUNK, KIT_CHUNK));
    sh.getRange(r, 2, 1, 8).setValues([[have + 1, new Date(), String(by || ""),
                                        String(device || "")].concat(parts)]);
    return { ok: true, rev: have + 1 };
  } finally { try { lock.releaseLock(); } catch (e) {} }
}

const SETTINGS_SHEET = "Settings";

/* Column A is a KEY and is matched on. Column C is for the reader. Renaming a key
   loses that setting back to its default rather than breaking the export, which is
   the right way round. */
const APPR_KEYS_ = [
  ["appr.hard", 1290,  "Replacement cost of one hardwood tree, in dollars."],
  ["appr.con",  1290,  "Replacement cost of one coniferous tree, in dollars."],
  ["appr.cal",  5,     "Caliper of that replacement tree, in cm. The trunk formula's unit cost is this tree's cost divided by its trunk area."],
  ["appr.sp",   0.75,  "Species factor, 0 to 1."],
  ["appr.loc",  0.75,  "Location factor, 0 to 1."],
  ["cond.Good",              0.9,  "Condition factor for a tree rated Good."],
  ["cond.Satisfactory",      0.75, "Condition factor for a tree rated Satisfactory."],
  ["cond.Potential trouble", 0.6,  "Condition factor for a tree rated Potential trouble."],
  ["cond.Declining",         0.35, "Condition factor for a tree rated Declining."],
  ["cond.Death imminent",    0.1,  "Condition factor for a tree rated Death imminent."],
  ["cond.Dead",              0,    "Condition factor for a dead tree."],
  /* THE THREE THAT ARE NOT CONDITIONS AT ALL. Removed, Stump and Stump carving are
     states, not health classes, and the trunk formula has nothing to say about them
     — so they had no factor, and "no factor" means "no figure", which put 73 BLANK
     cells in the value column of the first real report table. A blank there reads as
     "not worked out yet" and gets chased. A tree that is gone has no standing value,
     and nought is the answer rather than the absence of one. */
  ["cond.Removed",         0, "A tree already removed has no standing value. Not a condition class — a state."],
  ["cond.Stump",           0, "A stump has no standing value."],
  ["cond.Stump carving",   0, "A stump carving has no standing value."]
];

function ensureSettingsSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SETTINGS_SHEET);
  if (!sh) {
    sh = ss.insertSheet(SETTINGS_SHEET);
    sh.appendRow(["Setting", "Value", "What it is"]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 3).setFontWeight("bold");
    sh.setColumnWidth(1, 200); sh.setColumnWidth(2, 90); sh.setColumnWidth(3, 520);
    sh.getRange("A1").setNote(
      "Used by everything this Sheet exports: the Excel, the CSV, the shapefile and the GeoJSON.\n\n" +
      "EDIT COLUMN B, not column A — the name in column A is what the code looks for.\n\n" +
      "The app pushes its own settings here whenever they are changed on a device, " +
      "which replaces what is in this tab.");
  }
  // Append any key this build knows about and the tab does not. Never reorder.
  const have = {};
  if (sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues()
      .forEach(function (r) { have[String(r[0] || "").trim()] = 1; });
  }
  const add = APPR_KEYS_.filter(function (k) { return !have[k[0]]; });
  if (add.length) {
    sh.getRange(sh.getLastRow() + 1, 1, add.length, 3)
      .setValues(add.map(function (k) { return [k[0], k[1], k[2]]; }));
  }
  return sh;
}

/* The appraisal parameters as the trunk formula wants them. Always returns a
   complete set: a blank or nonsense cell falls back to that key's default rather
   than producing a value column of blanks nobody can explain. */
function apprSettings_() {
  const out = { hard:1290, con:1290, cal:5, sp:0.75, loc:0.75, f:{} };
  APPR_KEYS_.forEach(function (k) {
    if (k[0].indexOf("cond.") === 0) out.f[k[0].slice(5)] = k[1];
  });
  let vals = [];
  try {
    const sh = ensureSettingsSheet_();
    if (sh.getLastRow() > 1) vals = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
  } catch (e) { return out; }
  vals.forEach(function (r) {
    const key = String(r[0] || "").trim();
    const v = parseFloat(r[1]);
    if (!key || !isFinite(v)) return;
    if (key.indexOf("cond.") === 0) { out.f[key.slice(5)] = v; return; }
    const short = key.replace(/^appr\./, "");
    if (["hard","con","cal","sp","loc"].indexOf(short) >= 0) out[short] = v;
  });
  return out;
}

function writeApprSettings_(o) {
  o = o || {};
  const sh = ensureSettingsSheet_();
  const n = sh.getLastRow() - 1;
  if (n < 1) return { ok: true, written: 0 };
  const rows = sh.getRange(2, 1, n, 2).getValues();
  const want = {};
  ["hard","con","cal","sp","loc"].forEach(function (k) {
    if (isFinite(parseFloat(o[k]))) want["appr." + k] = parseFloat(o[k]);
  });
  if (o.f && typeof o.f === "object") {
    Object.keys(o.f).forEach(function (h) {
      if (isFinite(parseFloat(o.f[h]))) want["cond." + h] = parseFloat(o.f[h]);
    });
  }
  let written = 0;
  const seen = {};
  rows.forEach(function (r) {
    const key = String(r[0] || "").trim();
    if (key) seen[key] = 1;
    if (want[key] !== undefined && String(r[1]) !== String(want[key])) { r[1] = want[key]; written++; }
  });
  if (written) sh.getRange(2, 1, n, 2).setValues(rows);

  /* A condition class this build has never heard of — one the crew added, or one
     from a later revision of the table — gets its own row rather than being dropped
     on the floor. Silently discarding a factor would leave those trees valued at
     nothing with no sign of why. */
  const extra = Object.keys(want).filter(function (k) { return !seen[k]; });
  if (extra.length) {
    sh.getRange(sh.getLastRow() + 1, 1, extra.length, 3).setValues(extra.map(function (k) {
      return [k, want[k], k.indexOf("cond.") === 0
        ? ("Condition factor for a tree rated " + k.slice(5) + ", added from the app.")
        : "Added from the app."];
    }));
    written += extra.length;
  }
  return { ok: true, written: written };
}

/* ---- the project's coordinate system, on the Projects tab ----------------- */

/* APPENDED, never inserted — listProjects_ reads columns 1 to 3 and the tree count
   is written to column 6, and both must stay where they are. */
function projectsPrjCol_(sh) {
  const head = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0]
                 .map(function (x) { return String(x || "").trim(); });
  let i = head.indexOf("Coordinate system (.prj)");
  if (i >= 0) return i + 1;
  const c = Math.max(sh.getLastColumn(), 6) + 1;
  sh.getRange(1, c).setValue("Coordinate system (.prj)").setFontWeight("bold");
  sh.setColumnWidth(c, 320);
  sh.getRange(1, c).setNote(
    "The .prj text from the shapefile this project's data came in on. The app fills " +
    "it in when a zipped shapefile is imported.\n\n" +
    "It is what the exported X and Y columns are in, and what goes in the exported " +
    "shapefile's own .prj — so the file drops onto your air photo where it belongs " +
    "rather than a metre off it.\n\n" +
    "Safe to paste one in by hand for a project set up on a device that never saw " +
    "the client's file. Leave it empty and the export falls back to longitude and " +
    "latitude on WGS84.");
  return c;
}

function projectPrjMap_() {
  const out = {};
  try {
    const sh = ensureProjectsSheet_();
    if (sh.getLastRow() < 2) return out;
    const c = projectsPrjCol_(sh);
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, c).getValues();
    vals.forEach(function (r) {
      const name = String(r[0] || "").trim();
      const wkt = String(r[c - 1] || "").trim();
      if (name && wkt) out[name.toLowerCase()] = wkt;
    });
  } catch (e) {}
  return out;
}

function setProjectPrj_(project, wkt) {
  const name = String(project || "").trim();
  const txt = String(wkt || "").trim();
  if (!name || !txt) return { ok: false, error: "project and prj required" };
  const sh = ensureProjectsSheet_();
  const c = projectsPrjCol_(sh);
  let row = -1;
  if (sh.getLastRow() > 1) {
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    for (let r = 0; r < vals.length; r++) {
      if (String(vals[r][0]).trim().toLowerCase() === name.toLowerCase()) { row = r + 2; break; }
    }
  }
  /* A project the crew created on a phone may not be on the Projects tab yet, and
     losing the frame because of a bookkeeping gap would be daft. */
  if (row < 0) { sh.appendRow([name, "", "", new Date(), new Date(), 0]); row = sh.getLastRow(); }
  sh.getRange(row, c).setValue(txt);
  return { ok: true, project: name };
}

/* ---- Transverse Mercator, forward only ------------------------------------ *
 *  Ported from index.html so the Sheet puts a tree at the same X and Y the phone
 *  does. The inverse is not needed here — nothing on this side reads a projected
 *  file — and the suite checks the two forwards against each other over Chris's own
 *  survey points rather than against their own arithmetic.
 * --------------------------------------------------------------------------- */

function parsePrjGs_(wkt) {
  if (!wkt) return null;
  const txt = String(wkt);
  const numOf = function (name) {
    const m = new RegExp('PARAMETER\\s*\\[\\s*"' + name + '"\\s*,\\s*(-?[\\d.eE+]+)', "i").exec(txt);
    return m ? parseFloat(m[1]) : null;
  };
  const sph = /SPHEROID\s*\[\s*"[^"]*"\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(txt);
  const a    = sph ? parseFloat(sph[1]) : 6378137.0;
  const invf = sph ? parseFloat(sph[2]) : 298.257222101;
  const nameM = /^\s*(?:PROJCS|GEOGCS)\s*\[\s*"([^"]*)"/i.exec(txt);
  const name = nameM ? nameM[1] : "";

  if (!/PROJCS/i.test(txt)) return { kind:"geo", wkt:txt, name:name };
  if (!/PROJECTION\s*\[\s*"Transverse_Mercator"/i.test(txt))
    return { kind:"other", wkt:txt, name:name };

  const lon0 = numOf("Central_Meridian"), k0 = numOf("Scale_Factor");
  if (lon0 === null || k0 === null) return { kind:"other", wkt:txt, name:name };
  return { kind:"tm", wkt:txt, name:name, a:a, invf:invf, k0:k0, lon0:lon0,
           lat0:(numOf("Latitude_Of_Origin") || 0),
           fe:(numOf("False_Easting") || 0),
           fn:(numOf("False_Northing") || 0) };
}

function tmForwardGs_(lat, lon, P) {
  const a = P.a, f = 1 / P.invf, e2 = f * (2 - f), ep2 = e2 / (1 - e2), k0 = P.k0;
  const rad = Math.PI / 180;
  const phi = lat * rad, lam = lon * rad, lam0 = P.lon0 * rad, phi0 = (P.lat0 || 0) * rad;
  const N = a / Math.sqrt(1 - e2 * Math.pow(Math.sin(phi), 2));
  const T = Math.pow(Math.tan(phi), 2), C = ep2 * Math.pow(Math.cos(phi), 2);
  let A = (lam - lam0);
  while (A >  Math.PI) A -= 2 * Math.PI;
  while (A < -Math.PI) A += 2 * Math.PI;
  A *= Math.cos(phi);
  const mOf = function (p) {
    return a * ((1 - e2/4 - 3*e2*e2/64 - 5*e2*e2*e2/256) * p
      - (3*e2/8 + 3*e2*e2/32 + 45*e2*e2*e2/1024) * Math.sin(2*p)
      + (15*e2*e2/256 + 45*e2*e2*e2/1024) * Math.sin(4*p)
      - (35*e2*e2*e2/3072) * Math.sin(6*p));
  };
  const M = mOf(phi), M0 = mOf(phi0);
  const x = k0 * N * (A + (1 - T + C) * Math.pow(A,3) / 6
            + (5 - 18*T + T*T + 72*C - 58*ep2) * Math.pow(A,5) / 120) + P.fe;
  const y = k0 * (M - M0 + N * Math.tan(phi) * (A*A/2 + (5 - T + 9*C + 4*C*C) * Math.pow(A,4) / 24
            + (61 - 58*T + T*T + 600*C - 330*ep2) * Math.pow(A,6) / 720)) + P.fn;
  return { x:x, y:y };
}

const WGS84_PRJ_GS = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],' +
                     'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';

/* One place that answers "where does this tree go in the output file", mirroring
   outXY in index.html, so the X/Y columns, the GeoJSON and the shapefile cannot
   disagree about a tree. */
function outXYGs_(lat, lon, crs) {
  const la = parseFloat(lat), lo = parseFloat(lon);
  if (!isFinite(la) || !isFinite(lo)) return null;
  if (crs && crs.kind === "tm") {
    const p = tmForwardGs_(la, lo, crs);
    return { x: Math.round(p.x * 1000) / 1000, y: Math.round(p.y * 1000) / 1000, projected: true };
  }
  return { x: lo, y: la, projected: false };
}

/* The frame a set of rows should be written in. Kept pure — the lookup is passed in
   — so the suite can drive it without a Spreadsheet.

   ACROSS SEVERAL PROJECTS IT IS USED ONLY WHEN THEY ALL AGREE. One file carries one
   projection, and silently writing a Richmond Hill job's trees into an Aurora job's
   MTM zone would put them kilometres out with nothing on the face of the file to
   say so. Longitude and latitude is the honest fallback. */
function exportCrsGs_(data, prjMap) {
  const iP = (data.cols || []).indexOf("PROJECT");
  if (iP < 0) return null;
  const seen = {};
  (data.rows || []).forEach(function (r) {
    const p = String(r[iP] || "").trim().toLowerCase();
    if (p) seen[p] = 1;
  });
  const names = Object.keys(seen);
  if (!names.length) return null;
  const first = parsePrjGs_((prjMap || {})[names[0]]);
  if (!first) return null;
  for (let i = 1; i < names.length; i++) {
    const c = parsePrjGs_((prjMap || {})[names[i]]);
    if (!c || c.wkt !== first.wkt) return null;      // mixed projects, no common frame
  }
  return first;
}

/* ---- the trunk formula, ported ------------------------------------------- */

const CONIFER_RX_GS = /spruce|pine|fir|cedar|hemlock|juniper|yew|larch|tamarack|cypress|thuja|picea|pinus|abies|tsuga|juniperus|taxus|larix/i;

function yrIsConiferGs_(species, botanical, itree) {
  const code = String(itree || "");
  if (code) return code.charAt(0) === "C";
  return CONIFER_RX_GS.test(String(species || "") + " " + String(botanical || ""));
}

function apprFactorGs_(health, factors) {
  const k = String(health || "").trim();
  if (!k) return null;
  const hit = Object.keys(factors || {}).filter(function (n) {
    return n.toLowerCase() === k.toLowerCase();
  })[0];
  if (hit === undefined) return null;
  const v = parseFloat(factors[hit]);
  return isFinite(v) ? v : null;
}

/* value = replacement cost × (DBH / caliper)² × condition × species × location.
   The circle constant in the published unit-cost formula cancels against the trunk
   area, which is why it does not appear here — see the note on apprValue in
   index.html. A shrub is not appraised; a condition with no factor yields no figure
   rather than a zero, because zero is a real appraisal answer for a dead tree and
   must not also mean "no answer". */
function apprValueGs_(species, botanical, itree, dbh, health, A) {
  if (isShrubGs_(species)) return 0;
  const d = parseFloat(dbh);
  if (!isFinite(d) || d <= 0) return null;
  if (!(A && A.cal > 0)) return null;
  const f = apprFactorGs_(health, A.f);
  if (f === null) return null;
  const rc = yrIsConiferGs_(species, botanical, itree) ? A.con : A.hard;
  return Math.round(rc * Math.pow(d / A.cal, 2) * f * A.sp * A.loc * 100) / 100;
}

/* ---- X, Y and TREE_VAL, appended to the exported rows -------------------- *
 *
 *  THEY ARE NOT SHEET COLUMNS, deliberately, exactly as in the app. X and Y are LAT
 *  and LON expressed in whatever frame the project works in, so they change if the
 *  frame does and there would be nothing to keep in step; TREE_VAL moves whenever
 *  the replacement cost is reviewed. Storing either would guarantee a stale column.
 *  They are worked out at the moment the file is written and appear only in it.
 * -------------------------------------------------------------------------- */

const EXPORT_EXTRA_GS = [["X","N",14,3], ["Y","N",14,3], ["TREE_VAL","N",12,2],
  /* v163: what the Inspections tab says about each tree, so a GIS can map "not
     inspected since" without joining a second table. The phone works these out by the
     same rule (visitSummary in index.html) so its exports and these agree. */
  ["VISITS","N",6,0], ["LAST_INSP","C",10,0], ["LAST_WORK","C",20,0], ["LAST_WK_DT","C",10,0]];

/* v163: the visit summary rule, kept beside the columns it fills (see VISITS FOR
   EXPORT at the end of this file for the reading of the Inspections tab). */
function visitDay_(v) {
  if (v instanceof Date) return (typeof Utilities !== "undefined")
    ? Utilities.formatDate(v, Session.getScriptTimeZone(), "yyyy-MM-dd") : v.toISOString().slice(0, 10);
  const m = String(v || "").match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : "";
}
function visitWhen_(v) {
  if (v instanceof Date) return (typeof Utilities !== "undefined")
    ? Utilities.formatDate(v, Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm") : v.toISOString().slice(0, 16).replace("T", " ");
  return String(v || "");
}
function visitSummaryGs_(by, id, treeDate) {
  const list = (by && by[id]) || [];
  let insp = "", work = "", workDt = "", workWhen = "", inspWhen = "";
  list.forEach(function (v) {
    const isInsp = !v.act || /^inspection$/i.test(v.act) || !!v.health;
    if (isInsp && v.when >= inspWhen) { inspWhen = v.when; insp = v.day; }
    if (v.act && !/^inspection$/i.test(v.act) && v.when >= workWhen) { workWhen = v.when; work = v.act; workDt = v.day; }
  });
  if (!insp) insp = visitDay_(treeDate);
  return { visits: list.length, lastInsp: insp, lastWork: work, lastWorkDt: workDt };
}
function addExportColumns_(data, crs, appr) {
  const cols = (data.cols || []).slice();
  const names = EXPORT_EXTRA_GS.map(function (f) { return f[0]; });
  const already = names.filter(function (n) { return cols.indexOf(n) >= 0; });
  if (already.length) return data;                     // never append twice
  const i = {}; (data.cols || []).forEach(function (c, k) { i[c] = k; });
  const at = function (r, k) { return i[k] == null ? "" : r[i[k]]; };
  const vis = (typeof visitsByTree_ === "function" && typeof SpreadsheetApp !== "undefined") ? visitsByTree_() : {};

  const rows = (data.rows || []).map(function (r) {
    const xy = outXYGs_(at(r, "LAT"), at(r, "LON"), crs);
    const v  = apprValueGs_(at(r, "SPECIES"), at(r, "BOTANICAL"), at(r, "ITREE"),
                            at(r, "DBH"), at(r, "HEALTH"), appr);
    const vs = visitSummaryGs_(vis, String(at(r, "TREE_ID") || "").trim(), at(r, "DATE"));
    return r.concat([ xy ? xy.x : "", xy ? xy.y : "", v === null ? "" : v,
                      vs.visits, vs.lastInsp, vs.lastWork, vs.lastWorkDt ]);
  });
  return { cols: cols.concat(names), rows: rows, crs: crs || null };
}

/* ------------------------------------------------------------------ *
 *  ONE-TIME BACKFILL: heights measured before HGT_BAS existed
 *
 *  Until v100 the "measured" flag on a height lived only in memory on the phone —
 *  it was in neither FIELDS nor treeHeader(). So every height already in this Sheet
 *  arrives with HGT_BAS blank, which reads as "not measured", and the first
 *  recalculation after deploying would replace it with the equation just as before.
 *
 *  The flag was never stored, so it cannot be recovered directly. It can be
 *  INFERRED: a height that does not match auroraHeightGs_(DBH) was almost certainly
 *  typed by hand, because nothing else writes that column.
 *
 *  THAT IS A SOUND ONE-TIME BACKFILL AND A BAD PERMANENT RULE. A DBH corrected in
 *  the Sheet produces exactly the same mismatch, and correcting those is the whole
 *  point of the recalculation — so this is a menu item you run once, before the
 *  first recalculation, not a test inside recalcDerived_.
 *
 *  It writes "measured" exactly, not "measured (backfilled)": both the Sheet guard
 *  and the app's refreshHeight test for that precise string, and a second spelling
 *  is a second thing to get wrong. The provenance goes to the Audit tab instead.
 * ------------------------------------------------------------------ */
function markMeasuredHeightsMenu_() {
  const ui = SpreadsheetApp.getUi();
  const sh = ensureTreeSheet_();
  if (sh.getLastRow() < 2) { ui.alert("No trees recorded yet."); return; }
  const cols = sheetCols_();
  const idx = {}; cols.forEach(function (c, i) { idx[c] = i; });
  if (idx.HGT_BAS == null) {
    ui.alert("This Sheet has no HGT_BAS column yet.\n\nDeploy the current Code.gs first — " +
             "ensureTreeSheet_ appends the column the next time a tree is written.");
    return;
  }
  const n = sh.getLastRow() - 1;
  const vals = sh.getRange(2, 1, n, cols.length).getValues();

  const hits = [];
  vals.forEach(function (row, i) {
    if (String(row[idx.HGT_BAS] || "").trim()) return;          // already answered for
    const hv = parseFloat(row[idx.HEIGHT]);
    if (!isFinite(hv) || hv <= 0) return;                        // no height to protect
    const eq = auroraHeightGs_(row[idx.DBH]);
    // No DBH means nothing could have derived it, so it was typed.
    if (eq == null || Math.abs(hv - eq) > 0.051) hits.push(i);
  });

  if (!hits.length) {
    ui.alert("Nothing to mark.\n\nEvery height with a blank HGT_BAS matches what the " +
             "Aurora equation gives for its DBH, so none of them look hand-measured. " +
             "Recalculating is safe.");
    return;
  }
  const sample = hits.slice(0, 5).map(function (i) {
    return "  " + vals[i][idx.TREE_ID] + "  " + (vals[i][idx.DBH] || "?") + " cm  ->  " +
           vals[i][idx.HEIGHT] + " m  (equation: " + auroraHeightGs_(vals[i][idx.DBH]) + " m)";
  }).join("\n");

  const r = ui.alert("Mark measured heights",
    hits.length + " of " + n + " rows have a height that does not match the equation for " +
    "their DBH, and no HGT_BAS. They were almost certainly measured by hand.\n\n" + sample +
    (hits.length > 5 ? "\n  ...and " + (hits.length - 5) + " more" : "") +
    "\n\nMarking them \"measured\" stops the recalculation overwriting them.\n\n" +
    "RUN THIS ONCE, BEFORE the first recalculation. A DBH you corrected in the Sheet " +
    "looks identical to a measured height from here, and marking it would stop the " +
    "recalculation ever fixing that row.\n\nA backup is taken first. Continue?",
    ui.ButtonSet.OK_CANCEL);
  if (r !== ui.Button.OK) return;

  const backup = autoBackup_("mark-measured-heights");
  hits.forEach(function (i) { vals[i][idx.HGT_BAS] = "measured"; });
  sh.getRange(2, 1, n, cols.length).setValues(vals);
  ensureAuditSheet_().appendRow([new Date(), "Mark measured heights (backfill)", "", hits.length, 0,
                                 Session.getActiveUser().getEmail() || "app", "", backup]);
  ui.alert("Marked " + hits.length + " height(s) as measured.\n\nBackup: " + backup);
}

function recalcDerivedMenu_() {
  const ui = SpreadsheetApp.getUi();
  const sh = ensureTreeSheet_();
  if (sh.getLastRow() < 2) { ui.alert("No trees recorded yet."); return; }
  const r = ui.alert("Recalculate derived fields",
    "Recomputes CROWN_RAD, CROWN_DIA, HEIGHT, TPZ_M, REPL_REQ, RISK and ITREE from " +
    "DBH, species and the risk inputs, for every tree.\n\n" +
    "MEASURED VALUES ARE KEPT: a crown whose CROWN_BAS says \"measured\", and a height " +
    "whose HGT_BAS says \"measured\", are left alone.\n\n" +
    "The crown is recomputed with the method it was collected with, which CROWN_BAS " +
    "records — the Aurora equation stays the Aurora equation.\n\n" +
    "IF YOU HAVE HEIGHTS MEASURED BEFORE HGT_BAS EXISTED, run \"Mark measured heights\" " +
    "first; this cannot tell them apart on its own and will overwrite them.\n\n" +
    "A backup is taken first. Continue?",
    ui.ButtonSet.OK_CANCEL);
  if (r !== ui.Button.OK) return;

  const res = recalcDerived_("", "");
  ui.alert("Recalculated.\n\nRows changed: " + res.changed +
           "\nLeft alone because the crown is measured: " + res.keptMeasured +
           "\nLeft alone because the height is measured: " + res.keptMeasuredHgt +
           "\n\nBackup: " + res.backup);
}

/* The work, without the dialogs, so the app can call it too. */
function recalcDerived_(project, cruiser) {
  const sh = ensureTreeSheet_();
  if (sh.getLastRow() < 2) return { ok: true, changed: 0, keptMeasured: 0, keptMeasuredHgt: 0, backup: "" };
  const backup = autoBackup_("recalc");
  const cols = sheetCols_();
  const idx = {}; cols.forEach(function (c, i) { idx[c] = i; });
  const n = sh.getLastRow() - 1;
  const vals = sh.getRange(2, 1, n, cols.length).getValues();
  const itree = itreeMap_(), taxa = botanicalMap_();
  let changed = 0, keptMeasured = 0, keptMeasuredHgt = 0;

  const get = function (row, k) { return idx[k] == null ? "" : row[idx[k]]; };
  const set = function (row, k, v) { if (idx[k] != null && String(row[idx[k]]) !== String(v)) { row[idx[k]] = v; return true; } return false; };

  const inScope = scopeFilter_(cols, project, cruiser);
  vals.forEach(function (row) {
    if (!inScope(row)) return;
    let hit = false;
    const dbh = get(row, "DBH"), sp = String(get(row, "SPECIES") || "").trim();

    /* THE CROWN IS RECOMPUTED WITH THE METHOD THE TREE WAS COLLECTED WITH, which is
       what CROWN_BAS records. This used to run the Pretzsch species allometry over
       every row that did not say "measured" — so a crown collected with the Aurora
       equation came back as a number from a different method, and because the basis
       was only written when the cell was blank, CROWN_BAS was left still claiming the
       Aurora equation over it. THE BASIS IS NOW REWRITTEN WHENEVER THE NUMBER IS: a
       basis line is worth having only if it is true. */
    const basWas = String(get(row, "CROWN_BAS") || "").trim();
    if (basWas.toLowerCase() === "measured") { keptMeasured++; }
    else if (/aurora/i.test(basWas)) {
      const dia = auroraCrownDiaGs_(dbh);
      if (dia != null) {
        const rad = Math.round(dia / 2 * 10) / 10;
        hit = set(row, "CROWN_RAD", rad) || hit;
        hit = set(row, "CROWN_DIA", Math.round(rad * 20) / 10) || hit;
        hit = set(row, "CROWN_BAS", "estimated: Aurora equation") || hit;
      }
    } else {
      const cr = crownRadiusGs_(sp, dbh, get(row, "STEMS"));
      if (cr != null) {
        hit = set(row, "CROWN_RAD", cr.r) || hit;
        hit = set(row, "CROWN_DIA", Math.round(cr.r * 20) / 10) || hit;
        hit = set(row, "CROWN_BAS", ("estimated: " + cr.why).slice(0, 30)) || hit;
      }
    }

    /* HGT_BAS IS NOW A REAL COLUMN, so this guard can actually fire. It was in
       neither FIELDS nor treeHeader(), so idx["HGT_BAS"] was null, get() returned "",
       the test passed on every row, and every hand-measured height was quietly
       replaced by the equation with nothing to say so. */
    const h = auroraHeightGs_(dbh);
    if (String(get(row, "HGT_BAS") || "").trim().toLowerCase() === "measured") { keptMeasuredHgt++; }
    else if (h != null) {
      hit = set(row, "HEIGHT", h) || hit;
      hit = set(row, "HGT_BAS", "estimated: Aurora equation") || hit;
    }
    const tp = tpzGs_(dbh);   if (tp != null) hit = set(row, "TPZ_M", tp) || hit;

    const rec = String(get(row, "RECOTREA") || ""), act = String(get(row, "ACTIVITY") || "");
    const removing = /^Removal/i.test(rec) || /^(Removed|Stump removed)$/i.test(act);
    const rp = replGs_(dbh);
    if (rp != null) hit = set(row, "REPL_REQ", removing ? rp : 0) || hit;

    hit = set(row, "RISK", riskGs_(get(row,"LOF"), get(row,"FAILPOTE"), get(row,"HEALTH"),
                                   get(row,"IMPACT"), get(row,"TARGET"), get(row,"CONSEQ"))) || hit;

    if (sp) {
      if (itree[sp]) hit = set(row, "ITREE", itree[sp]) || hit;
      const tx = taxa[sp];
      if (tx) {
        if (tx[0]) hit = set(row, "BOTANICAL", tx[0]) || hit;
        if (tx[1]) hit = set(row, "FAMILY", tx[1]) || hit;
        if (tx[2]) hit = set(row, "GENUS", tx[2]) || hit;
      }
    }
    if (hit) changed++;
  });

  sh.getRange(2, 1, n, cols.length).setValues(vals);
  try { rebuildSummary(); } catch (_) {}
  ensureAuditSheet_().appendRow([new Date(), "Recalculate derived", "", changed, 0,
                                 Session.getActiveUser().getEmail() || "app", "", backup]);
  return { ok: true, changed: changed, keptMeasured: keptMeasured,
           keptMeasuredHgt: keptMeasuredHgt, backup: backup };
}

/* ------------------------------------------------------------------ *
 *  Inspection history
 *
 *  The TREES tab holds each tree's CURRENT state, which is what a field crew and
 *  a map need. This tab holds every visit, so a re-survey adds to the record
 *  instead of erasing it: mortality between surveys, growth, whether recommended
 *  work was actually done, how a pest front moved. That history is most of the
 *  long-term value of an inventory and it cannot be reconstructed later.
 * ------------------------------------------------------------------ */

function inspectCols_() {
  return ["When", "TREE_ID", "PROJECT", "ACTIVITY", "HEALTH", "DBH", "HEIGHT",
          "RECOTREA", "RISK", "PESTDISEAS", "REMOVAL_REASON", "By", "Comments", "Photos"];
}

function ensureInspectSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(INSPECT_SHEET);
  if (!sh) {
    sh = ss.insertSheet(INSPECT_SHEET);
    const c = inspectCols_();
    sh.appendRow(c);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, c.length).setFontWeight("bold");
    sh.setColumnWidth(1, 150); sh.setColumnWidth(2, 130);
    sh.getRange("A2").setNote("One row per VISIT. Never edited by the app after it is written - " +
      "this is the audit trail. The TREES tab holds each tree's current state.");
  }
  return sh;
}

function addInspection_(d) {
  const id = String(d.TREE_ID || "").trim();
  if (!id) return json_({ ok: false, error: "TREE_ID required" });
  const sh = ensureInspectSheet_();
  sh.appendRow([
    d.WHEN || new Date(), id, d.PROJECT || "", d.ACTIVITY || "Inspection",
    d.HEALTH || "", d.DBH || "", d.HEIGHT || "", d.RECOTREA || "", d.RISK || "",
    d.PESTDISEAS || "", d.REMOVAL_REASON || "", d.CRUISER || "",
    d.COMMENTS || "", d.PHOTOS || ""
  ]);
  return json_({ ok: true });
}

// Every visit to one tree, newest first.
function historyFor_(treeId) {
  const sh = ensureInspectSheet_();
  if (sh.getLastRow() < 2) return [];
  const cols = inspectCols_();
  const want = String(treeId || "").trim();
  const tp = ACC_ && !ACC_.owner ? paTreeProjects_() : null;
  return sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues()
    .filter(r => String(r[1] || "").trim() === want)
    .filter(r => !tp || paCan_(tp[want] !== undefined ? tp[want] : r[2]))
    .map(r => { const o = {}; cols.forEach((c, i) => {
        o[c] = (r[i] instanceof Date)
          ? Utilities.formatDate(r[i], Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm")
          : r[i]; });
      return o; })
    .reverse();
}

/* Change between the first and latest visit to each tree — the report a client
   actually wants at re-survey time. */
function changeReportMenu_() {
  const ui = SpreadsheetApp.getUi();
  const sh = ensureInspectSheet_();
  if (sh.getLastRow() < 2) { ui.alert("No inspections recorded yet."); return; }
  const cols = inspectCols_();
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues();

  const byTree = {};
  rows.forEach(r => {
    const id = String(r[1] || "").trim(); if (!id) return;
    (byTree[id] = byTree[id] || []).push(r);
  });

  const out = [["TREE_ID", "Visits", "First seen", "Last seen", "Health then", "Health now",
                "DBH then", "DBH now", "DBH change", "Treatment then", "Treatment now", "Change"]];
  let declined = 0, improved = 0, gone = 0;
  Object.keys(byTree).forEach(id => {
    const v = byTree[id];
    if (v.length < 2) return;                       // nothing to compare yet
    const a = v[0], b = v[v.length - 1];
    const h1 = String(a[4] || ""), h2 = String(b[4] || "");
    const d1 = parseFloat(a[5]), d2 = parseFloat(b[5]);
    const i1 = HEALTH_CLASSES.indexOf(h1), i2 = HEALTH_CLASSES.indexOf(h2);
    let change = "no change";
    if (i1 >= 0 && i2 >= 0 && i2 > i1) { change = "declined"; declined++; }
    else if (i1 >= 0 && i2 >= 0 && i2 < i1) { change = "improved"; improved++; }
    if (/^(Dead|Removed|Stump)/.test(h2) && !/^(Dead|Removed|Stump)/.test(h1)) { change = "lost"; gone++; }
    out.push([id, v.length,
      a[0] instanceof Date ? Utilities.formatDate(a[0], Session.getScriptTimeZone(), "yyyy-MM-dd") : a[0],
      b[0] instanceof Date ? Utilities.formatDate(b[0], Session.getScriptTimeZone(), "yyyy-MM-dd") : b[0],
      h1, h2, a[5] || "", b[5] || "",
      (isFinite(d1) && isFinite(d2)) ? Math.round((d2 - d1) * 10) / 10 : "",
      a[7] || "", b[7] || "", change]);
  });

  if (out.length < 2) { ui.alert("No tree has been visited twice yet, so there is nothing to compare."); return; }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let tab = ss.getSheetByName("Change report");
  if (!tab) tab = ss.insertSheet("Change report");
  tab.clear();
  tab.getRange(1, 1, out.length, out[0].length).setValues(out);
  tab.getRange(1, 1, 1, out[0].length).setFontWeight("bold");
  tab.setFrozenRows(1);
  ui.alert("Change report written.\n\n" + (out.length - 1) + " trees visited more than once\n" +
           declined + " declined   " + improved + " improved   " + gone + " lost since the first visit");
}

/* ------------------------------------------------------------------ *
 *  Projects — the shared job list
 * ------------------------------------------------------------------ */

function ensureProjectsSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(PROJECTS_SHEET);
  if (!sh) {
    sh = ss.insertSheet(PROJECTS_SHEET);
    sh.appendRow(["Project", "Client", "Notes", "Added", "Last used", "Trees"]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 6).setFontWeight("bold");
    sh.setColumnWidth(1, 220); sh.setColumnWidth(2, 180); sh.setColumnWidth(3, 240);
  }
  return sh;
}

// Matched case-insensitively so "aurora" cannot become a second project alongside
// "Aurora" — the whole point of a shared list.
function addProject_(data, user) {
  const name = paAlias_(String(data.name || "").trim());
  if (!name) return json_({ ok: false, error: "name required" });
  if (ACC_ && paKnown_(name) && !paCan_(name)) return json_({ ok: false, error: "project", project: name });
  const client = String(data.client || "").trim();
  const sh = ensureProjectsSheet_();

  let row = -1;
  if (sh.getLastRow() > 1) {
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    for (let r = 0; r < vals.length; r++) {
      if (String(vals[r][0]).trim().toLowerCase() === name.toLowerCase()) { row = r + 2; break; }
    }
  }
  if (row < 0) {
    sh.appendRow([name, client, "", new Date(), new Date(), 0]);
    /* v164: who started it — from the sign-in, never from what the phone says. */
    if (user && user.name) sh.getRange(sh.getLastRow(), paProjCol_(sh, PA_ADDEDBY)).setValue(user.name);
    paBump_();
    return json_({ ok: true, added: true });
  }
  if (client) sh.getRange(row, 2).setValue(client);
  sh.getRange(row, 5).setValue(new Date());
  return json_({ ok: true, added: false });
}

function listProjects_() {
  const sh = ensureProjectsSheet_();
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues()
    .map(r => ({ name: String(r[0] || "").trim(), client: String(r[1] || "").trim(), notes: String(r[2] || "").trim() }))
    .filter(p => p.name);
}

// Every distinct PROJECT value actually present in TREES.
function projectsInUse_() {
  const sh = ensureTreeSheet_();
  if (sh.getLastRow() < 2) return [];
  const cols = sheetCols_(), iP = cols.indexOf("PROJECT");
  if (iP < 0) return [];
  const seen = {};
  sh.getRange(2, iP + 1, sh.getLastRow() - 1, 1).getValues()
    .forEach(r => { const v = String(r[0] || "").trim() || "(unassigned)"; seen[v] = (seen[v] || 0) + 1; });
  return Object.keys(seen).map(k => ({ name: k, trees: seen[k] })).sort((a, b) => b.trees - a.trees);
}

function refreshProjectCounts_() {
  const ps = ensureProjectsSheet_();
  if (ps.getLastRow() < 2) return;
  const counts = {};
  projectsInUse_().forEach(p => counts[p.name.toLowerCase()] = p.trees);
  const names = ps.getRange(2, 1, ps.getLastRow() - 1, 1).getValues();
  const out = names.map(r => [counts[String(r[0] || "").trim().toLowerCase()] || 0]);
  if (out.length) ps.getRange(2, 6, out.length, 1).setValues(out);
}

function refreshProjectCountsMenu_() {
  refreshProjectCounts_();
  const inUse = projectsInUse_();
  SpreadsheetApp.getUi().alert("Project tree counts refreshed.\n\n" +
    (inUse.length ? inUse.map(p => "  " + p.name + ": " + p.trees).join("\n") : "No trees recorded yet."));
}

/* ------------------------------------------------------------------ *
 *  Custom pick-list values
 *  Aurora's own app lets the crew add pest/disease, impediment and treatment
 *  values in the field. These are the equivalent, shared through the Sheet.
 * ------------------------------------------------------------------ */

const CUSTOM_DOMAINS = ["PESTDISEAS", "IMPEDMNT", "RECOTREA"];

function ensureDomainsSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(DOMAINS_SHEET);
  if (!sh) {
    sh = ss.insertSheet(DOMAINS_SHEET);
    sh.appendRow(["Field", "Value", "Added by", "Added"]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 4).setFontWeight("bold");
    sh.setColumnWidth(1, 130); sh.setColumnWidth(2, 300);
    sh.getRange("A2").setNote("Field must be one of: " + CUSTOM_DOMAINS.join(", ") +
      "\nValues added here appear in the app's drop-downs for the whole crew.");
  }
  return sh;
}

function addDomain_(data) {
  const field = String(data.field || "").trim().toUpperCase();
  const value = String(data.value || "").trim();
  if (CUSTOM_DOMAINS.indexOf(field) < 0) return json_({ ok: false, error: "unknown field: " + field });
  if (!value) return json_({ ok: false, error: "value required" });

  const sh = ensureDomainsSheet_();
  if (sh.getLastRow() > 1) {
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
    for (let r = 0; r < vals.length; r++) {
      if (String(vals[r][0]).trim().toUpperCase() === field &&
          String(vals[r][1]).trim().toLowerCase() === value.toLowerCase()) {
        return json_({ ok: true, added: false });   // already there
      }
    }
  }
  sh.appendRow([field, value, String(data.cruiser || ""), new Date()]);
  return json_({ ok: true, added: true });
}

function listDomains_() {
  const sh = ensureDomainsSheet_();
  const out = {};
  CUSTOM_DOMAINS.forEach(f => out[f] = []);
  if (sh.getLastRow() < 2) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(r => {
    const f = String(r[0] || "").trim().toUpperCase(), v = String(r[1] || "").trim();
    if (out[f] && v && out[f].indexOf(v) < 0) out[f].push(v);
  });
  return out;
}

/* ------------------------------------------------------------------ *
 *  Summary
 * ------------------------------------------------------------------ */

const DBH_CLASSES = [
  ["< 10 cm", 0, 10], ["10–20", 10, 20], ["20–30", 20, 30], ["30–40", 30, 40],
  ["40–50", 40, 50], ["50–60", 50, 60], ["60–70", 60, 70], ["70–80", 70, 80], ["80+ cm", 80, 1e9]
];

// Summary is rebuilt lazily: on every submit it just flags itself stale, so a crew
// of three flushing a queue does not trigger dozens of full rebuilds.
function touchSummary_() {
  try { PropertiesService.getScriptProperties().setProperty("summaryStale", "1"); } catch (_) {}
}

function rebuildSummary(project) {
  try { refreshUserCounts_(); refreshProjectCounts_(); } catch (_) {}
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ensureTreeSheet_();
  const only = String(project || "").trim();
  const tab = only ? ("Summary — " + only).slice(0, 95) : SUMMARY_SHEET;
  let out = ss.getSheetByName(tab);
  if (!out) out = ss.insertSheet(tab);
  out.clear();

  if (sh.getLastRow() < 2) { out.getRange(1, 1).setValue("No trees recorded yet."); return; }

  const cols = sheetCols_();
  const iProj = cols.indexOf("PROJECT");
  let vals = sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues();
  if (only && iProj >= 0) {
    vals = vals.filter(v => String(v[iProj] || "").trim().toLowerCase() === only.toLowerCase());
  }
  const n = vals.length;
  if (!n) { out.getRange(1, 1).setValue("No trees recorded for project: " + only); return; }
  const iSp = cols.indexOf("SPECIES"), iH = cols.indexOf("HEALTH"),
        iD = cols.indexOf("DBH"), iC = cols.indexOf("CRUISER"), iSt = cols.indexOf("STEMS");

  const bySpecies = {}, byHealth = {}, byCruiser = {}, byClass = {};
  let dbhSum = 0, dbhN = 0, multi = 0;

  vals.forEach(v => {
    const sp = String(v[iSp] || "(blank)").trim() || "(blank)";
    bySpecies[sp] = (bySpecies[sp] || 0) + 1;
    const h = String(v[iH] || "(blank)").trim() || "(blank)";
    byHealth[h] = (byHealth[h] || 0) + 1;
    const c = String(v[iC] || "(blank)").trim() || "(blank)";
    byCruiser[c] = (byCruiser[c] || 0) + 1;
    const d = parseFloat(v[iD]);
    if (isFinite(d) && d > 0) {
      dbhSum += d; dbhN++;
      const cls = DBH_CLASSES.find(k => d >= k[1] && d < k[2]);
      if (cls) byClass[cls[0]] = (byClass[cls[0]] || 0) + 1;
    }
    if (parseFloat(v[iSt]) > 1) multi++;
  });

  let r = 1;
  const put = (row, bold) => {
    out.getRange(r, 1, 1, row.length).setValues([row]);
    if (bold) out.getRange(r, 1, 1, row.length).setFontWeight("bold");
    r++;
  };

  put([only ? ("STREET TREE INVENTORY — " + only.toUpperCase()) : "STREET TREE INVENTORY — ALL PROJECTS"], true);
  put(["Generated", Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm")]);
  r++;
  put(["Total trees", n]);
  put(["Mean DBH (cm)", dbhN ? Math.round(dbhSum / dbhN * 10) / 10 : ""]);
  put(["Multi-stem trees", multi]);
  put(["Species recorded", Object.keys(bySpecies).length]);
  r++;

  put(["HEALTH", "Trees", "% of total"], true);
  HEALTH_CLASSES.concat(["(blank)"]).forEach(h => {
    if (byHealth[h]) put([h, byHealth[h], Math.round(byHealth[h] / n * 1000) / 10 + "%"]);
  });
  r++;

  put(["DBH CLASS", "Trees", "% of measured"], true);
  DBH_CLASSES.forEach(k => {
    if (byClass[k[0]]) put([k[0], byClass[k[0]], Math.round(byClass[k[0]] / dbhN * 1000) / 10 + "%"]);
  });
  r++;

  if (!only) {
    const byProj = {};
    if (iProj >= 0) vals.forEach(v => { const p = String(v[iProj] || "").trim() || "(unassigned)"; byProj[p] = (byProj[p] || 0) + 1; });
    if (Object.keys(byProj).length) {
      put(["PROJECT", "Trees", "% of total"], true);
      Object.keys(byProj).sort((a, b) => byProj[b] - byProj[a])
        .forEach(p => put([p, byProj[p], Math.round(byProj[p] / n * 1000) / 10 + "%"]));
      r++;
    }
  }

  put(["CREW", "Trees"], true);
  Object.keys(byCruiser).sort().forEach(c => put([c, byCruiser[c]]));
  r++;

  const byTreat = {};
  const iT = cols.indexOf("RECOTREA");
  if (iT >= 0) vals.forEach(v => { const t = String(v[iT] || "").trim(); if (t) byTreat[t] = (byTreat[t] || 0) + 1; });
  if (Object.keys(byTreat).length) {
    put(["RECOMMENDED TREATMENT", "Trees", "% of total"], true);
    Object.keys(byTreat).sort((a, b) => byTreat[b] - byTreat[a])
      .forEach(t => put([t, byTreat[t], Math.round(byTreat[t] / n * 1000) / 10 + "%"]));
    r++;
  }

  put(["SPECIES", "Trees", "% of total"], true);
  Object.keys(bySpecies).sort((a, b) => bySpecies[b] - bySpecies[a] || a.localeCompare(b))
    .forEach(s => put([s, bySpecies[s], Math.round(bySpecies[s] / n * 1000) / 10 + "%"]));

  out.setColumnWidth(1, 240);
  out.setFrozenRows(1);
  try { PropertiesService.getScriptProperties().deleteProperty("summaryStale"); } catch (_) {}
}

// Flags trees that will cause trouble downstream: duplicate ids, missing coordinates,
// missing species. Worth running before any export or handover.
function summaryForProjectMenu_() {
  const ui = SpreadsheetApp.getUi();
  const inUse = projectsInUse_();
  if (!inUse.length) { ui.alert("No trees recorded yet."); return; }
  const r = ui.prompt("Summary for one project",
    "Which project?\n\n" + inUse.map(p => "  " + p.name + " (" + p.trees + ")").join("\n"),
    ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const name = (r.getResponseText() || "").trim();
  if (!name) return;
  rebuildSummary(name);
  ui.alert('Written to the tab "Summary — ' + name + '".');
}

function refreshUserCountsMenu_() {
  refreshUserCounts_();
  SpreadsheetApp.getUi().alert("Crew tree counts refreshed on the Users tab.");
}

function auditTrees() {
  const sh = ensureTreeSheet_();
  const ui = SpreadsheetApp.getUi();
  if (sh.getLastRow() < 2) { ui.alert("No trees yet."); return; }
  const cols = sheetCols_();
  const n = sh.getLastRow() - 1;
  const vals = sh.getRange(2, 1, n, cols.length).getValues();
  const iSp = cols.indexOf("SPECIES"), iLat = cols.indexOf("LAT"), iLon = cols.indexOf("LON");

  const seen = {}, dupes = [], noCoord = [], noSpecies = [];
  vals.forEach((v, k) => {
    const id = String(v[0] || "").trim();
    if (!id) { dupes.push("row " + (k + 2) + ": blank id"); }
    else if (seen[id]) dupes.push(id); else seen[id] = 1;
    if (!isFinite(parseFloat(v[iLat])) || !isFinite(parseFloat(v[iLon]))) noCoord.push(id || ("row " + (k + 2)));
    if (!String(v[iSp] || "").trim()) noSpecies.push(id || ("row " + (k + 2)));
  });

  const cap = a => a.slice(0, 20).join(", ") + (a.length > 20 ? " … (+" + (a.length - 20) + ")" : "");
  ui.alert(
    "Audit of " + n + " trees\n\n" +
    "Duplicate / blank ids: " + dupes.length + (dupes.length ? "\n  " + cap(dupes) : "") + "\n\n" +
    "Missing coordinates: " + noCoord.length + (noCoord.length ? "\n  " + cap(noCoord) : "") + "\n\n" +
    "Missing species: " + noSpecies.length + (noSpecies.length ? "\n  " + cap(noSpecies) : "")
  );
}

/* ------------------------------------------------------------------ *
 *  Export builders, server side
 *  The app can write a shapefile and GeoJSON on the phone, but the email package
 *  is assembled here, so the same writers are needed on this side. Field order and
 *  widths are kept identical to the app's so the two produce the same file.
 * ------------------------------------------------------------------ */

/* Field types and widths for the shapefile writer, by column name.

   The list itself is DERIVED FROM treeHeader() rather than written out again. It was
   written out again, and it drifted: fourteen columns — every tree-protection and
   compensation field, TREE_NO, TAG_NO, TPZ_M — existed in the sheet but never
   reached the emailed shapefile or GeoJSON, because adding a column to treeHeader()
   did not add it here. Now a new column appears in both automatically. */
const FIELD_SPEC_ = {
  TREE_ID:["C",20], PROJECT:["C",40], EXT_ID:["C",24], SPECIES:["C",40],
  BOTANICAL:["C",60], FAMILY:["C",24], GENUS:["C",24], ITREE:["C",4],
  TREE_NO:["N",5,0], TAG_NO:["C",12], LOCATION:["C",40], PROP_ACT:["C",254],
  LT_IMPACT:["C",60], COMP_INCL:["C",3],
  HEIGHT:["N",4,1], HGT_BAS:["C",30], TPZ_M:["N",5,1], REPL_REQ:["N",2,0],
  CROWN_RAD:["N",5,1], CROWN_DIA:["N",6,1], CROWN_BAS:["C",30],
  DBH:["N",6,1], STEMS:["N",3,0], HEALTH:["C",20], HLTH_CODE:["N",1,0],
  SITELOCA:["C",22], STRUDEFE:["C",16], FAILPOTE:["C",8], WOUNCANK:["C",16],
  DEADDECAY:["C",32], PESTDISEAS:["C",28], IMPEDMNT:["C",14], RECOTREA:["C",40],
  LOF:["C",12], TARGET:["C",12], IMPACT:["C",10], CONSEQ:["C",12], RISK:["C",10],
  COND_PCT:["N",4,2], YR_EXEMPT:["C",3], YR_REPL:["N",7,2], YR_REPL_R:["N",4,0],
  YR_VALUE:["N",10,2],
  ACTIVITY:["C",16], REMOV_RSN:["C",26],
  COMMENTS:["C",180], CMNT_RAW:["C",180],
  LAT:["N",12,6], LON:["N",13,6], ADDRESS:["C",80], ADDR_DIST:["N",6,1],
  STREET:["C",40], STREET_M:["N",6,1], PARK:["C",40],
  PHOTOS:["C",180], PHOTO_LINKS:["C",254], CRUISER:["C",24], EMAIL:["C",40],
  DATE:["C",19], SOURCE:["C",10], ACCURACY:["N",6,1]
};
/* [name, type, width, decimals] in sheet order, skipping SubmittedAt, with the
   three export-only columns last — so the shapefile's DBF and the GeoJSON's
   properties carry X, Y and TREE_VAL alongside the Excel and the CSV. */
function exportFields_(crs) {
  const out = [];
  sheetCols_().forEach(function (c) {
    if (c === "SubmittedAt") return;
    const spec = FIELD_SPEC_[c];
    // A column the spec does not know about still goes out, as text.
    out.push(spec ? [c, spec[0], spec[1], spec[2] || 0] : [c, "C", 60, 0]);
  });
  /* THE NUMBER OF DECIMALS ON X AND Y DEPENDS ON WHAT THEY ARE.

     Three decimals is a millimetre in metres and ABOUT 110 METRES IN DEGREES. The
     DBF writes a fixed number of decimals, so on a project with no .prj recorded —
     where X and Y fall back to longitude and latitude — every tree's X came out as
     -79.428 and its Y as 43.878. The geometry in the .shp was full precision the
     whole time, so the map looked right and the ATTRIBUTE TABLE was nonsense, which
     is the worst way for a number to be wrong. Found in a real handover. */
  const geo = !(crs && crs.kind === "tm");
  return out.concat(EXPORT_EXTRA_GS.map(function (f) {
    const g = f.slice();
    if ((g[0] === "X" || g[0] === "Y") && geo) g[3] = 8;   // 8 decimals ≈ 1 mm of arc
    return g;
  }));
}

/* Rows for one project and/or one recorder. Both optional; blank means everything.

   THIS IS THE ONE PLACE EVERY EXPORT BUILT HERE GETS ITS ROWS — the Excel, the CSV,
   the shapefile, the GeoJSON and the photo attachment table — so the derived figures
   are filled here, once, and all five agree. They are filled on the copy that is
   handed back; the Sheet is not touched.

   X, Y and TREE_VAL are appended here for the same reason, and the frame they are in
   rides along on data.crs so the shapefile's .prj and the GeoJSON's named CRS match
   the numbers in the columns. */
function treeRowsFor_(project, cruiser) {
  const sh = ensureTreeSheet_();
  if (sh.getLastRow() < 2) return { cols: sheetCols_(), rows: [], crs: null };
  const cols = sheetCols_();
  const iP = cols.indexOf("PROJECT"), iC = cols.indexOf("CRUISER");
  const p = String(project || "").trim().toLowerCase();
  const c = String(cruiser || "").trim().toLowerCase();
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues().filter(function (r) {
    if (p && String(r[iP] || "").trim().toLowerCase() !== p) return false;
    if (c && String(r[iC] || "").trim().toLowerCase() !== c) return false;
    if (!paCan_(r[iP])) return false;                 // v164: only projects this person may see
    return true;
  });
  const data = fillDerivedForExport_({ cols: cols, rows: rows }, botanicalMap_(), itreeMap_());
  return addExportColumns_(data, exportCrsGs_(data, projectPrjMap_()), apprSettings_());
}

function cellOf_(cols, row, name) {
  const i = cols.indexOf(name);
  if (i < 0) return "";
  const v = row[i];
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm:ss");
  return v == null ? "" : v;
}

function geojsonBlob_(data, tag) {
  const flds = exportFields_(data.crs || null);
  const crs = data.crs || null;
  const useTM = !!(crs && crs.kind === "tm");
  const feats = [];
  data.rows.forEach(function (r) {
    const lat = parseFloat(cellOf_(data.cols, r, "LAT")), lon = parseFloat(cellOf_(data.cols, r, "LON"));
    if (!isFinite(lat) || !isFinite(lon)) return;
    const p = {};
    flds.forEach(function (f) {
      const v = cellOf_(data.cols, r, f[0]);
      if (v === "" || v == null) { p[f[0]] = null; return; }      // a real null, which a shapefile cannot hold
      p[f[0]] = (f[1] === "N") ? (isFinite(parseFloat(v)) ? parseFloat(v) : null) : String(v);
    });
    const x = parseFloat(cellOf_(data.cols, r, "X")), y = parseFloat(cellOf_(data.cols, r, "Y"));
    const cx = (useTM && isFinite(x)) ? x : lon;
    const cy = (useTM && isFinite(y)) ? y : lat;
    feats.push({ type: "Feature", geometry: { type: "Point", coordinates: [cx, cy] }, properties: p });
  });
  /* GeoJSON's own spec says CRS84 and nothing else, so a projected file is written
     with a NAMED crs — which is what every GIS actually reads — and the geographic
     case keeps the spec wording. Same treatment as the app's export. */
  const fc = { type: "FeatureCollection", name: tag,
               crs: useTM
                 ? { type: "name", properties: { name: crs.name || "projected" }, wkt: crs.wkt }
                 : { type: "name", properties: { name: "urn:ogc:def:crs:OGC:1.3:CRS84" } },
               features: feats };
  return Utilities.newBlob(JSON.stringify(fc), "application/geo+json", "StreetTrees_" + tag + ".geojson");
}

/* ------------------------------------------------------------------ *
 *  FENCES AND PLANTINGS IN THE HANDOVER
 *
 *  They used to reach the emailed package only inside the FULL workbook, as the
 *  Fences and Plantings tabs — and not even that once a project or recorder scope was
 *  given, because a scoped package builds a throwaway sheet of filtered TREES and
 *  nothing else. So the commonest case, a client handover for one job, sent the trees
 *  and left the tree protection fence and the proposed plantings behind entirely.
 *
 *  Now the package carries them as their own GeoJSON and their own shapefiles,
 *  filtered to the same project as everything else in it.
 * ------------------------------------------------------------------ */

// Rows of one feature tab as objects, filtered to a project (blank = all).
function featRows_(kind, project) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(featTab_(kind));
  if (!sh || sh.getLastRow() < 2) return { cols: [], rows: [] };
  const cols = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0]
                 .map(function (v) { return String(v == null ? "" : v).trim(); });
  const iP = cols.indexOf("PROJECT");
  const want = String(project || "").trim();
  const all = sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues();
  const rows = all.filter(function (r) {
    if (iP >= 0 && !paCan_(r[iP])) return false;
    if (!want || iP < 0) return true;
    return String(r[iP] == null ? "" : r[iP]).trim() === want;
  });
  return { cols: cols, rows: rows };
}

/* ================================================================== *
 *  FENCES AND PLANTINGS, BACK DOWN TO THE APP
 * ================================================================== *
 *
 *  Chris: "When a user makes an edit to the tree protection layers, such as fencing,
 *  root sensitive excavation, plantings — are these edits available for other users
 *  to see?"
 *
 *  They were not. saveFeats_ has written them to the Sheet since the beginning and
 *  featRows_ has read them back — but only ever to BUILD SOMETHING: a GeoJSON, a
 *  shapefile, the emailed package. Nothing ever handed them to the app. So the
 *  fences, the root-sensitive excavation lines and the proposed plantings were
 *  upload-only: they reached the Sheet and stopped there, and a second device drew
 *  a tree protection plan with no protection on it.
 *
 *  This is the same route the notes got in v155, in the shape the app already holds
 *  these records in, so nothing has to be translated on arrival.
 */
function featList_(project) {
  const out = [];
  FEAT_KINDS_.forEach(function (kind) {
    const t = featRows_(kind, project);
    if (!t.rows.length) return;
    const i = {}; t.cols.forEach(function (c, k) { i[c] = k; });
    const g = function (r, c) { return i[c] == null ? "" : (r[i[c]] == null ? "" : r[i[c]]); };
    t.rows.forEach(function (r) {
      const id = String(g(r, "ID")).trim();
      if (!id) return;
      let pts = [];
      if (kind === "fence") {
        pts = fencePts_(g(r, "POINTS"));
      } else {
        const la = parseFloat(g(r, "LAT")), lo = parseFloat(g(r, "LON"));
        if (isFinite(la) && isFinite(lo)) pts = [[la, lo]];
      }
      /* A record with no geometry cannot be drawn and cannot be measured; returning
         it would put an invisible row in somebody's fence list. */
      if (!pts.length) return;
      const base = { id: id, kind: kind, project: String(g(r, "PROJECT")).trim(),
                     pts: pts, address: String(g(r, "ADDRESS")), notes: String(g(r, "NOTES")),
                     by: String(g(r, "BY")), date: String(g(r, "DATE")) };
      if (kind === "site") {
        base.no = String(g(r, "SITE_NO")); base.status = String(g(r, "STATUS")) || "Vacant";
        base.stype = String(g(r, "SITE_TYPE")); base.width_m = String(g(r, "WIDTH_M"));
        base.wires = String(g(r, "WIRES")); base.conflicts = String(g(r, "CONFLICTS"));
        base.size = String(g(r, "SIZE_FIT")); base.species = String(g(r, "SPECIES"));
        base.priority = String(g(r, "PRIORITY")); base.season = String(g(r, "SEASON"));
        base.from = String(g(r, "FROM_TREE")); base.planted_id = String(g(r, "PLANTED_ID"));
      } else if (kind === "fence") {
        base.type = String(g(r, "TYPE"));
        base.length_m = parseFloat(g(r, "LENGTH_M")) || 0;
      } else {
        base.species = String(g(r, "SPECIES"));
        base.stock   = String(g(r, "STOCK"));
        base.pclass  = String(g(r, "PCLASS"));
      }
      out.push(base);
    });
  });
  /* kinds: tells the app this script keeps planting sites (v165), so it sends them. */
  return { ok: true, feats: out, kinds: FEAT_KINDS_ };
}

// The fence geometry is stored as a JSON array of [lat, lon] pairs in POINTS.
function fencePts_(v) {
  try {
    const a = JSON.parse(String(v || "[]"));
    return Array.isArray(a) ? a.filter(function (p) {
      return p && isFinite(parseFloat(p[0])) && isFinite(parseFloat(p[1]));
    }) : [];
  } catch (e) { return []; }
}

/* v173 — ONE LAYER PER KIND OF PROTECTION WORK, IN THE PACKAGE TOO. Chris: "In the
   deliverable package … the root sensitive excavation was not shown as a layer. I think
   it might have been built into the fencing layer." It was: the app's own download was
   split in v295, but the package is built here, from the Fences tab, and still wrote
   one Fences layer. The same split as the app (featLayerOf): the fence (every barrier
   type), root-sensitive excavation, root zone compaction protection, any type of the
   user's own under its own name; a line drawn back to its start (ends within 0.5 m) is
   an AREA and goes to a polygon layer of the same kind, with its area. */
function featLayerOfGs_(type) {
  const t = String(type || "").trim();
  if (/root[- ]sensitive|excavat|hydro ?dig/i.test(t)) return "Root_sensitive_excavation";
  if (/compaction|ground protection|root zone protect/i.test(t)) return "Root_zone_compaction_protection";
  if (!t || /fence|hoard|barrier|silt|paige|snow/i.test(t)) return "Tree_protection_fence";
  const own = t.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").substring(0, 40);
  return own || "Tree_protection_fence";
}
function featClosedGs_(pts) {                       // pts: [[lat, lon], …]
  if (!pts || pts.length < 4) return false;
  const a = pts[0], b = pts[pts.length - 1];
  const kx = 111320 * Math.cos(+a[0] * Math.PI / 180), ky = 110540;
  return Math.hypot((+a[1] - +b[1]) * kx, (+a[0] - +b[0]) * ky) < 0.5;
}
function featAreaM2Gs_(pts) {                       // pts: [[lat, lon], …]
  if (!pts || pts.length < 3) return 0;
  const la0 = +pts[0][0], kx = 111320 * Math.cos(la0 * Math.PI / 180), ky = 110540;
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++)
    a += (+pts[j][1] * kx) * (+pts[i][0] * ky) - (+pts[i][1] * kx) * (+pts[j][0] * ky);
  return Math.abs(a / 2);
}
/* A shapefile ring is closed and runs clockwise. pts: [[y, x], …] as the writer takes them. */
function featRingGs_(pts) {
  const r = pts.slice();
  const f = r[0], l = r[r.length - 1];
  if (+f[0] !== +l[0] || +f[1] !== +l[1]) r.push([f[0], f[1]]);
  let s = 0;
  for (let i = 1; i < r.length; i++) s += (+r[i][1] - +r[i - 1][1]) * (+r[i][0] + +r[i - 1][0]);
  return s > 0 ? r : r.reverse();
}

function featGeoJsonBlob_(project, tag) {
  const F = featRows_("fence", project), P = featRows_("planting", project);
  const feats = [];
  const props = function (cols, r, skip) {
    const o = {};
    cols.forEach(function (c, i) {
      if (!c || skip.indexOf(c) >= 0) return;
      const v = r[i];
      o[c] = (v === "" || v == null) ? null
           : (Object.prototype.toString.call(v) === "[object Date]") ? v.toISOString() : v;
    });
    return o;
  };
  F.rows.forEach(function (r) {
    const pts = fencePts_(r[F.cols.indexOf("POINTS")]);
    if (pts.length < 2) return;
    /* v173: each line says which layer it is, and a closed one is a Polygon */
    const closed = featClosedGs_(pts);
    const ring = pts.map(function (p) { return [+p[1], +p[0]]; });
    if (closed && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) ring.push(ring[0].slice());
    const tI = F.cols.indexOf("TYPE");
    feats.push({ type: "Feature",
                 geometry: closed ? { type: "Polygon", coordinates: [ring] }
                                  : { type: "LineString", coordinates: ring },
                 properties: Object.assign({ KIND: "fence",
                   LAYER: featLayerOfGs_(tI >= 0 ? r[tI] : "") + (closed ? "_areas" : ""),
                   AREA_M2: closed ? Math.round(featAreaM2Gs_(pts) * 10) / 10 : null }, props(F.cols, r, ["POINTS"])) });
  });
  P.rows.forEach(function (r) {
    const la = parseFloat(r[P.cols.indexOf("LAT")]), lo = parseFloat(r[P.cols.indexOf("LON")]);
    if (!isFinite(la) || !isFinite(lo)) return;
    feats.push({ type: "Feature",
                 geometry: { type: "Point", coordinates: [lo, la] },
                 properties: Object.assign({ KIND: "planting" }, props(P.cols, r, [])) });
  });
  const S = featRows_("site", project);           // v165: planting sites ride along
  S.rows.forEach(function (r) {
    const la = parseFloat(r[S.cols.indexOf("LAT")]), lo = parseFloat(r[S.cols.indexOf("LON")]);
    if (!isFinite(la) || !isFinite(lo)) return;
    feats.push({ type: "Feature",
                 geometry: { type: "Point", coordinates: [lo, la] },
                 properties: Object.assign({ KIND: "site" }, props(S.cols, r, [])) });
  });
  if (!feats.length) return null;
  const fc = { type: "FeatureCollection", name: "FencesAndPlantings_" + tag,
               crs: { type: "name", properties: { name: "urn:ogc:def:crs:OGC:1.3:CRS84" } },
               features: feats };
  return Utilities.newBlob(JSON.stringify(fc), "application/geo+json",
                           "FencesAndPlantings_" + tag + ".geojson");
}

/* One shapefile set. `type` is 1 for a point, 3 for a polyline or 5 for a polygon;
   `recs` is [{pts:[[y,x],…], vals:[…]}] against `flds` of [name, "C"|"N", width, dec].
   A shapefile holds ONE geometry type, so a fence, a planting and a protection zone
   cannot share a file — this is called once for each.

   POLYLINE AND POLYGON RECORDS ARE BYTE-IDENTICAL IN LAYOUT: box, part count, point
   count, part offsets, points. Only the shape-type word differs, which is why type 5
   needs no new writing code — and why the ring winding below is the only thing that
   separates a polygon from a hole.

   `prj` is the .prj text. It defaults to WGS84 because that is what the coordinates
   are when no project frame is known, but a caller working in a projected frame MUST
   pass its own — a file whose .prj disagrees with its coordinates is worse than one
   with no .prj at all, because the GIS silently "corrects" it. */
function featShapeBlobs_(base, type, recs, flds, prj) {
  if (!recs.length) return null;
  let xmin=Infinity, ymin=Infinity, xmax=-Infinity, ymax=-Infinity;
  recs.forEach(function (rc) { rc.pts.forEach(function (p) {
    const y=+p[0], x=+p[1];
    if(x<xmin)xmin=x; if(x>xmax)xmax=x; if(y<ymin)ymin=y; if(y>ymax)ymax=y; }); });

  const shp = [], shx = [];
  const clen = function (rc) { return type === 1 ? 20 : (44 + 4 + 16*rc.pts.length); };
  let total = 0; recs.forEach(function (rc) { total += 8 + clen(rc); });

  const head = function (a, words) {
    wI32BE_(a, 9994); for (let i=0;i<5;i++) wI32BE_(a, 0);
    wI32BE_(a, words); wI32LE_(a, 1000); wI32LE_(a, type);
    wF64LE_(a, xmin); wF64LE_(a, ymin); wF64LE_(a, xmax); wF64LE_(a, ymax);
    for (let i=0;i<4;i++) wF64LE_(a, 0);
  };
  head(shp, (100 + total)/2);
  head(shx, (100 + recs.length*8)/2);

  let off = 100;
  recs.forEach(function (rc, i) {
    const cl = clen(rc);
    wI32BE_(shp, i+1); wI32BE_(shp, cl/2);
    wI32LE_(shp, type);
    if (type === 1) {
      wF64LE_(shp, +rc.pts[0][1]); wF64LE_(shp, +rc.pts[0][0]);
    } else {
      let ax=Infinity, ay=Infinity, bx=-Infinity, by=-Infinity;
      rc.pts.forEach(function (p) { const y=+p[0], x=+p[1];
        if(x<ax)ax=x; if(x>bx)bx=x; if(y<ay)ay=y; if(y>by)by=y; });
      wF64LE_(shp, ax); wF64LE_(shp, ay); wF64LE_(shp, bx); wF64LE_(shp, by);
      wI32LE_(shp, 1);                 // one part
      wI32LE_(shp, rc.pts.length);
      wI32LE_(shp, 0);                 // that part starts at vertex 0
      rc.pts.forEach(function (p) { wF64LE_(shp, +p[1]); wF64LE_(shp, +p[0]); });
    }
    wI32BE_(shx, off/2); wI32BE_(shx, cl/2);
    off += 8 + cl;
  });

  const N = recs.length;
  const hLen = 32 + 32*flds.length + 1;
  const rLen = 1 + flds.reduce(function (s,f) { return s + f[2]; }, 0);
  const dbf = [];
  const d = new Date();
  dbf.push(3, d.getFullYear()-1900, d.getMonth()+1, d.getDate());
  wI32LE_(dbf, N);
  dbf.push(hLen&255,(hLen>>8)&255, rLen&255,(rLen>>8)&255);
  for (let i=0;i<20;i++) dbf.push(0);
  flds.forEach(function (f) {
    const nm = f[0].substring(0,10);                    // the DBF field-name limit
    for (let i=0;i<11;i++) dbf.push(i<nm.length ? nm.charCodeAt(i) : 0);
    dbf.push(f[1].charCodeAt(0));
    for (let i=0;i<4;i++) dbf.push(0);
    dbf.push(f[2], f[3]);
    for (let i=0;i<14;i++) dbf.push(0);
  });
  dbf.push(0x0D);
  recs.forEach(function (rc) {
    dbf.push(0x20);
    flds.forEach(function (f, k) {
      let v = rc.vals[k], cell;
      if (f[1] === "N") {
        const n = (v === "" || v == null) ? null : parseFloat(v);
        const t = (n == null || !isFinite(n)) ? "" : n.toFixed(f[3]);
        cell = t.length > f[2] ? t.substring(0,f[2]) : Array(f[2]-t.length+1).join(" ") + t;
      } else {
        let t = String(v == null ? "" : v);
        if (t.length > f[2]) t = t.substring(0, f[2]);
        cell = t + Array(f[2]-t.length+1).join(" ");
      }
      wStr_(dbf, cell);
    });
  });
  dbf.push(0x1A);

  const prjTxt = prj || WGS84_PRJ_GS;
  return [
    Utilities.newBlob(shp, "application/octet-stream", base + ".shp"),
    Utilities.newBlob(shx, "application/octet-stream", base + ".shx"),
    Utilities.newBlob(dbf, "application/octet-stream", base + ".dbf"),
    Utilities.newBlob(prjTxt, "text/plain", base + ".prj"),
    Utilities.newBlob("UTF-8", "text/plain", base + ".cpg")
  ];
}

var FEAT_FENCE_FLDS_ = [["ID","C",16,0],["PROJECT","C",40,0],["TYPE","C",80,0],
                        ["LENGTH_M","N",9,1],["ADDRESS","C",80,0],["NOTES","C",180,0],
                        ["BY","C",24,0],["DATE","C",19,0]];
var FEAT_PLANT_FLDS_ = [["ID","C",16,0],["PROJECT","C",40,0],["SPECIES","C",40,0],
                        ["BOTANICAL","C",60,0],["STOCK","C",16,0],["PCLASS","C",10,0],
                        ["ADDRESS","C",80,0],
                        ["NOTES","C",180,0],["LAT","N",12,6],["LON","N",13,6],
                        ["BY","C",24,0],["DATE","C",19,0]];

// Both feature classes as shapefiles, ready to be zipped into the package.
/* THE FENCE AND THE TREES MUST SHARE A FRAME. These were written in longitude and
   latitude with a .prj saying WGS84 whatever the job was in — the same 1.13 m
   NAD83 offset the tree points had. Now that the trees go out projected, leaving
   these behind would be worse than both being wrong together: the hoarding would
   draw a metre off the trees it is protecting, on the same plan. */
function featShapefileBlobs_(project, tag, crs) {
  const out = [];
  const useTM = !!(crs && crs.kind === "tm");
  const xy = function (la, lo) {
    const p = outXYGs_(la, lo, useTM ? crs : null);
    return p ? [p.y, p.x] : null;                      // [y, x], the writer's order
  };
  const prj = useTM ? crs.wkt : WGS84_PRJ_GS;
  const pick = function (cols, r, names) {
    return names.map(function (n) {
      const i = cols.indexOf(n);
      const v = i < 0 ? "" : r[i];
      return (Object.prototype.toString.call(v) === "[object Date]")
             ? Utilities.formatDate(v, Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm:ss") : v;
    });
  };

  /* v173: a layer per kind of work, and closed lines as polygon layers — see featLayerOfGs_ */
  const F = featRows_("fence", project);
  const byLayer = {}, order = [];
  const tI = F.cols.indexOf("TYPE");
  const areaFlds = FEAT_FENCE_FLDS_.concat([["AREA_M2", "N", 11, 1]]);
  F.rows.forEach(function (r) {
    const ll = fencePts_(r[F.cols.indexOf("POINTS")]);
    const pts = ll.map(function (p) { return xy(p[0], p[1]); }).filter(function (p) { return p; });
    if (pts.length < 2) return;                 // never a one-point polyline
    const closed = featClosedGs_(ll) && pts.length >= 3;
    const nm = featLayerOfGs_(tI >= 0 ? r[tI] : "") + (closed ? "_areas" : "");
    if (!byLayer[nm]) { byLayer[nm] = { poly: closed, recs: [] }; order.push(nm); }
    const vals = pick(F.cols, r, FEAT_FENCE_FLDS_.map(function (f) { return f[0]; }));
    if (closed) vals.push(Math.round(featAreaM2Gs_(ll) * 10) / 10);
    byLayer[nm].recs.push({ pts: closed ? featRingGs_(pts) : pts, vals: vals });
  });
  const rank = function (n) {
    const i = ["Tree_protection_fence", "Root_sensitive_excavation", "Root_zone_compaction_protection"].indexOf(n.replace(/_areas$/, ""));
    return (i < 0 ? 50 : i) * 2 + (/_areas$/.test(n) ? 1 : 0);
  };
  order.sort(function (a, b) { return rank(a) - rank(b) || (a < b ? -1 : 1); }).forEach(function (nm) {
    const L = byLayer[nm];
    const fb = featShapeBlobs_(nm, L.poly ? 5 : 3, L.recs, L.poly ? areaFlds : FEAT_FENCE_FLDS_, prj);
    if (fb) out.push.apply(out, fb);
  });

  const P = featRows_("planting", project);
  const pr = [];
  P.rows.forEach(function (r) {
    const la = parseFloat(r[P.cols.indexOf("LAT")]), lo = parseFloat(r[P.cols.indexOf("LON")]);
    if (!isFinite(la) || !isFinite(lo)) return;
    const p = xy(la, lo);
    if (!p) return;
    /* The LAT and LON ATTRIBUTES stay as latitude and longitude whatever the
       geometry is written in — they are the field record, not a second copy of the
       coordinates, and quietly turning them into eastings would make the two
       disagree with every other export. */
    pr.push({ pts: [p], vals: pick(P.cols, r, FEAT_PLANT_FLDS_.map(function(f){return f[0];})) });
  });
  const pb = featShapeBlobs_("Plantings", 1, pr, FEAT_PLANT_FLDS_, prj);
  if (pb) out.push.apply(out, pb);

  return out.length ? out : null;
}

/* ==================================================================== *
 *  THE PROTECTION ZONES AND THE CANOPY, AS POLYGONS
 *
 *  Chris: "With the email output I want the shapefiles of tree points as well as
 *  tree protection zones, and canopy (based on a buffer of the crown radius)."
 *
 *  Both figures were already in the data — TPZ_M and CROWN_RAD, filled on the way
 *  out since v124 — but only ever as a NUMBER IN A COLUMN. A number in a column is
 *  something a GIS technician has to turn into a buffer by hand, once per job, and
 *  get the units right; and a protection zone that exists only as a radius cannot be
 *  intersected with a grading limit or a building envelope, which is the whole
 *  reason for having one.
 *
 *  So they go out drawn. The point layer still carries the radii, so nothing is
 *  lost for anyone who would rather buffer them themselves.
 * ==================================================================== */

/* 64 sides. At the largest zone this data produces — a 150 cm oak, a 15 m radius —
   a 64-sided ring is within 18 mm of a true circle, and a protection zone that looks
   visibly polygonal on a plan invites an argument about where the line really is. */
const BUFFER_SIDES_ = 64;

/* THE DRAWN RING IS SCALED SO ITS AREA IS EXACTLY π r².

   A polygon inscribed in a circle is smaller than the circle: at 64 sides, 0.16%
   smaller. That is nothing on the ground — 0.5 m² on a 300 m² zone — but it means
   the AREA_M2 column and the area the GIS computes from the geometry DISAGREE, and
   the first thing anyone does with a protection-zone layer is total its area. Two
   numbers for the same polygon, differing by half a square metre, is a query.

   Scaling the circumradius by sqrt(2π / (N·sin(2π/N))) makes the polygon's area
   exactly π r², so the column and the geometry agree. The cost is that the drawn
   line sits within ±0.08% of the true circle rather than inside it — 8 mm on a
   10 m zone, a fifth of the chord error already accepted above. */
const BUFFER_EQ_AREA_ = Math.sqrt((2 * Math.PI / BUFFER_SIDES_) /
                                  Math.sin(2 * Math.PI / BUFFER_SIDES_));

/* Metres per degree on WGS84, used only when there is no projected frame to work in.
   The standard series; good to a few centimetres, which is far finer than a
   protection zone needs. */
function mPerDegLat_(lat) {
  const p = lat * Math.PI / 180;
  return 111132.92 - 559.82*Math.cos(2*p) + 1.175*Math.cos(4*p) - 0.0023*Math.cos(6*p);
}
function mPerDegLon_(lat) {
  const p = lat * Math.PI / 180;
  return 111412.84*Math.cos(p) - 93.5*Math.cos(3*p) + 0.118*Math.cos(5*p);
}

/* A circle of `radiusM` metres round one tree, as a closed ring of [y, x] pairs in
   whatever frame the export is being written in.

   THE RING RUNS CLOCKWISE. In the shapefile spec the inside of a polygon is on the
   right of an observer walking the ring, so an outer ring is clockwise and a
   counter-clockwise one is a HOLE. Wind it the GeoJSON way and ArcGIS draws every
   protection zone as a hole punched in nothing — a layer that opens, reports the
   right feature count, and shows you an empty map.

   On a projected frame the circle is drawn in grid units. The grid scale factor
   makes that very slightly not a circle on the ground — at the edge of a UTM zone
   about 4 mm on a 10 m radius — which is three orders of magnitude below anything
   that matters here and keeps the ring exactly concentric with the point. */
function circleRing_(lat, lon, radiusM, crs) {
  const la = parseFloat(lat), lo = parseFloat(lon), R = parseFloat(radiusM);
  if (!isFinite(la) || !isFinite(lo) || !isFinite(R) || R <= 0) return null;
  const tm = !!(crs && crs.kind === "tm");
  let cx, cy, sx, sy;
  if (tm) {
    const c = tmForwardGs_(la, lo, crs);
    cx = c.x; cy = c.y; sx = 1; sy = 1;
  } else {
    cx = lo; cy = la;
    sx = 1 / mPerDegLon_(la); sy = 1 / mPerDegLat_(la);
  }
  const ring = [], Rd = R * BUFFER_EQ_AREA_;
  for (let k = 0; k < BUFFER_SIDES_; k++) {
    const a = -2 * Math.PI * k / BUFFER_SIDES_;        // negative: clockwise
    const x = cx + Rd * Math.cos(a) * sx;
    const y = cy + Rd * Math.sin(a) * sy;
    ring.push([tm ? Math.round(y*1000)/1000 : y, tm ? Math.round(x*1000)/1000 : x]);
  }
  ring.push(ring[0].slice());                          // a ring must close on itself
  return ring;
}

/* The two polygon layers. `kind` is "tpz" or "canopy" — one function because they
   differ only in which radius they read and what they carry, and two near-identical
   functions would drift. */
const TPZ_FLDS_ = [["TREE_ID","C",20,0],["TREE_NO","N",5,0],["PROJECT","C",40,0],
                   ["SPECIES","C",40,0],["DBH","N",6,1],["HEALTH","C",20,0],
                   ["TPZ_M","N",5,1],["AREA_M2","N",10,1],
                   ["RECOTREA","C",40,0],["ACTIVITY","C",16,0],["ADDRESS","C",80,0]];
const CANOPY_FLDS_ = [["TREE_ID","C",20,0],["TREE_NO","N",5,0],["PROJECT","C",40,0],
                      ["SPECIES","C",40,0],["BOTANICAL","C",60,0],["DBH","N",6,1],
                      ["HEALTH","C",20,0],["CROWN_RAD","N",5,1],["CROWN_DIA","N",6,1],
                      ["CROWN_BAS","C",30,0],["AREA_M2","N",10,1],["ADDRESS","C",80,0]];

function bufferShapeBlobs_(data, tag, kind) {
  const canopy = (kind === "canopy");
  const flds = canopy ? CANOPY_FLDS_ : TPZ_FLDS_;
  const radiusCol = canopy ? "CROWN_RAD" : "TPZ_M";
  const crs = data.crs || null;
  const recs = [];

  data.rows.forEach(function (r) {
    const lat = cellOf_(data.cols, r, "LAT"), lon = cellOf_(data.cols, r, "LON");
    const R = parseFloat(cellOf_(data.cols, r, radiusCol));
    /* No radius, no polygon — and that is the right answer, not an omission. A shrub
       carries no protection zone by design, and a tree with no DBH has nothing to
       derive one from. Drawing a default circle round either would put a line on a
       plan that nobody decided on. */
    if (!isFinite(R) || R <= 0) return;
    const ring = circleRing_(lat, lon, R, crs);
    if (!ring) return;
    const vals = flds.map(function (f) {
      if (f[0] === "AREA_M2") return Math.round(Math.PI * R * R * 10) / 10;
      return cellOf_(data.cols, r, f[0]);
    });
    recs.push({ pts: ring, vals: vals });
  });

  if (!recs.length) return null;
  const base = canopy ? "Canopy" : "TreeProtectionZones";   // v176: no project tag inside the zip
  return featShapeBlobs_(base, 5, recs, flds,
                         (crs && crs.kind === "tm") ? crs.wkt : WGS84_PRJ_GS);
}

/* Little-endian and big-endian writers over a plain array of bytes. Apps Script has
   no DataView, so the byte order is done by hand — the same layout the app writes. */
function wI32LE_(a,v){ a.push(v&255,(v>>8)&255,(v>>16)&255,(v>>24)&255); }
function wI32BE_(a,v){ a.push((v>>24)&255,(v>>16)&255,(v>>8)&255,v&255); }
function wF64LE_(a,v){
  const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v, true);
  for (let i=0;i<8;i++) a.push(b[i]);
}
function wStr_(a,s){ for (let i=0;i<s.length;i++){ const c=s.charCodeAt(i); a.push(c>255?63:c); } }

/* IT GOES OUT IN THE FRAME IT CAME IN ON.

   This used to write longitude and latitude with a .prj that said WGS84, whatever
   had been imported. Dropped beside a NAD83 base the GIS then applies a NAD83-to-
   WGS84 transformation, which at Richmond Hill is 0.51 m west and 1.01 m north —
   nothing computed wrongly, the two frames genuinely differ by 1.13 m, but a plan a
   metre off the survey is a plan nobody can use. The app's own export was fixed in
   v118; the one the SHEET builds, which is what a client handover actually uses,
   was not. It is now the same rule and the same arithmetic.

   With no .prj recorded for the project it falls back to longitude and latitude on
   WGS84, which is what it always did and is correct for data that arrived that way. */
function shapefileBlobs_(data, tag) {
  const flds = exportFields_(data.crs || null);
  const crs = data.crs || null;
  const useTM = !!(crs && crs.kind === "tm");
  const pts = [];
  data.rows.forEach(function (r) {
    const lat = parseFloat(cellOf_(data.cols, r, "LAT")), lon = parseFloat(cellOf_(data.cols, r, "LON"));
    if (!isFinite(lat) || !isFinite(lon)) return;
    /* Read back out of the X and Y COLUMNS rather than projecting again here, so a
       tree cannot land in one place in the .dbf and another in the .shp. */
    const x = parseFloat(cellOf_(data.cols, r, "X")), y = parseFloat(cellOf_(data.cols, r, "Y"));
    pts.push({ r: r,
               lat: (useTM && isFinite(y)) ? y : lat,
               lon: (useTM && isFinite(x)) ? x : lon });
  });
  if (!pts.length) return null;

  let xmin=Infinity,ymin=Infinity,xmax=-Infinity,ymax=-Infinity;
  pts.forEach(function(p){ if(p.lon<xmin)xmin=p.lon; if(p.lon>xmax)xmax=p.lon;
                           if(p.lat<ymin)ymin=p.lat; if(p.lat>ymax)ymax=p.lat; });

  const N = pts.length, REC = 28;
  const shp = [], shx = [];
  const head = function(a, words){
    wI32BE_(a, 9994); for (let i=0;i<5;i++) wI32BE_(a, 0);
    wI32BE_(a, words); wI32LE_(a, 1000); wI32LE_(a, 1);
    wF64LE_(a, xmin); wF64LE_(a, ymin); wF64LE_(a, xmax); wF64LE_(a, ymax);
    for (let i=0;i<4;i++) wF64LE_(a, 0);
  };
  head(shp, (100 + N*REC)/2);
  head(shx, (100 + N*8)/2);
  let off = 100;
  pts.forEach(function(p,i){
    wI32BE_(shp, i+1); wI32BE_(shp, 10);
    wI32LE_(shp, 1); wF64LE_(shp, p.lon); wF64LE_(shp, p.lat);
    wI32BE_(shx, off/2); wI32BE_(shx, 10);
    off += REC;
  });

  const hLen = 32 + 32*flds.length + 1;
  const rLen = 1 + flds.reduce(function(s,f){ return s + f[2]; }, 0);
  const dbf = [];
  const d = new Date();
  dbf.push(3, d.getFullYear()-1900, d.getMonth()+1, d.getDate());
  wI32LE_(dbf, N);
  dbf.push(hLen&255,(hLen>>8)&255, rLen&255,(rLen>>8)&255);
  for (let i=0;i<20;i++) dbf.push(0);
  flds.forEach(function(f){
    const nm = f[0].substring(0,10);
    for (let i=0;i<11;i++) dbf.push(i<nm.length ? nm.charCodeAt(i) : 0);
    dbf.push(f[1].charCodeAt(0));
    for (let i=0;i<4;i++) dbf.push(0);
    dbf.push(f[2], f[3]);
    for (let i=0;i<14;i++) dbf.push(0);
  });
  dbf.push(0x0D);
  pts.forEach(function(p){
    dbf.push(0x20);
    flds.forEach(function(f){
      let v = cellOf_(data.cols, p.r, f[0]);
      let cell;
      if (f[1] === "N") {
        const n = (v === "" || v == null) ? null : parseFloat(v);
        const t = (n == null || !isFinite(n)) ? "" : n.toFixed(f[3]);
        cell = t.length > f[2] ? t.substring(0,f[2]) : Array(f[2]-t.length+1).join(" ") + t;
      } else {
        let t = String(v == null ? "" : v);
        if (t.length > f[2]) t = t.substring(0, f[2]);
        cell = t + Array(f[2]-t.length+1).join(" ");
      }
      wStr_(dbf, cell);
    });
  });
  dbf.push(0x1A);

  const prj = useTM ? crs.wkt : WGS84_PRJ_GS;
  /* v176: the files INSIDE a zip carry no project or date — the zip around them already
     does, and twice over made paths Windows could not unzip ("file names too long"). */
  const base = "StreetTrees" + crsFileTag_(crs);
  return [
    Utilities.newBlob(shp, "application/octet-stream", base + ".shp"),
    Utilities.newBlob(shx, "application/octet-stream", base + ".shx"),
    Utilities.newBlob(dbf, "application/octet-stream", base + ".dbf"),
    Utilities.newBlob(prj, "text/plain", base + ".prj"),
    Utilities.newBlob("UTF-8", "text/plain", base + ".cpg")
  ];
}

// TREE_ID to photo file name, for the ArcGIS Add Attachments tool.
function attachTableBlob_(data, tag) {
  const out = [["TREE_ID","PHOTO_NAME","PHOTO_SEQ","PHOTO_LINK"]];
  data.rows.forEach(function (r) {
    const id = cellOf_(data.cols, r, "TREE_ID");
    const names = String(cellOf_(data.cols, r, "PHOTOS") || "").split(/[;,]/).map(function(x){return x.trim();}).filter(String);
    const links = String(cellOf_(data.cols, r, "PHOTO_LINKS") || "").split(/[;,]/).map(function(x){return x.trim();});
    names.forEach(function (n, i) { out.push([id, n, i+1, links[i] || ""]); });
  });
  const csv = out.map(function(r){ return r.map(function(v){
    const s = String(v == null ? "" : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g,'""') + '"' : s;
  }).join(","); }).join("\n");
  return Utilities.newBlob(csv, "text/csv", "Attachments_" + tag + ".csv");
}

function photoNamesFor_(data) {
  const keep = {};
  data.rows.forEach(function (r) {
    String(cellOf_(data.cols, r, "PHOTOS") || "").split(/[;,]/).forEach(function (x) {
      const f = x.trim(); if (f) keep[f] = 1;
    });
  });
  return keep;
}

/* ------------------------------------------------------------------ *
 *  Export package — workbook + zipped photos
 * ------------------------------------------------------------------ */

const EXPORT_FOLDER = "Street Tree Exports";
const ZIP_MAX_BYTES = 40 * 1024 * 1024;   // keep each zip under the Apps Script blob ceiling

function exportFolder_() {
  const it = DriveApp.getFoldersByName(EXPORT_FOLDER);
  return it.hasNext() ? it.next() : DriveApp.createFolder(EXPORT_FOLDER);
}

/* An Excel file of just this project's trees.

   The bundle used to attach the WHOLE workbook — every project and every crew's
   trees — to a download meant for one job. That is both confusing and a quiet
   disclosure: the crew asking for their own data should not receive everyone's.
   A throwaway spreadsheet is built with the filtered rows, exported, and deleted. */
function filteredWorkbookBlob_(data, tag) {
  const name = "StreetTrees_" + (tag || "export");
  const tmp = SpreadsheetApp.create(name);
  try {
    const sh = tmp.getActiveSheet();
    sh.setName("TREES");
    const cols = data.cols;
    const rows = data.rows.map(function (r) {
      return cols.map(function (c, i) {
        const v = r[i];
        return (v instanceof Date)
          ? Utilities.formatDate(v, Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm:ss") : v;
      });
    });
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight("bold");
    if (rows.length) sh.getRange(2, 1, rows.length, cols.length).setValues(rows);
    sh.setFrozenRows(1);
    /* v163: the visits to these trees, one row each — the history the TREES tab's
       one-row-per-tree cannot hold. */
    const vt = visitTable_(idsOf_(data));
    const vsh = tmp.insertSheet("VISITS");
    vsh.getRange(1, 1, 1, vt[0].length).setValues([vt[0]]).setFontWeight("bold");
    if (vt.length > 1) vsh.getRange(2, 1, vt.length - 1, vt[0].length).setValues(vt.slice(1));
    vsh.setFrozenRows(1);
    SpreadsheetApp.flush();
    const url = "https://docs.google.com/spreadsheets/d/" + tmp.getId() + "/export?format=xlsx";
    const blob = UrlFetchApp.fetch(url, { headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() } })
                   .getBlob().setName(name + ".xlsx");
    return blob;
  } finally {
    try { DriveApp.getFileById(tmp.getId()).setTrashed(true); } catch (e) {}
  }
}

/* ==================================================================== *
 *  THE REPORT TABLE
 *
 *  Chris: "I was expecting an excel table in the same format and fields as
 *  attached, to be provided in the email."
 *
 *  Everything the package sent until now was the DATABASE: every column the Sheet
 *  holds, in Sheet order, for a GIS or a spreadsheet to work on. This is the other
 *  thing — the eighteen columns of the Arborist Report's inventory table, in report
 *  order, under their report names, formatted the way the report prints them. The
 *  two are not versions of each other and neither replaces the other: one is what
 *  you analyse, this is what goes in the document.
 *
 *  Column names, order, colours, sizes and number formats are taken from Chris's own
 *  REPORT TABLE workbook, so the file opens looking like the one he already uses:
 *  a black banner across A to O, 16 pt bold headings, the value as whole dollars,
 *  the protection zone to one decimal, and the Page column left blank in yellow
 *  because that is filled in when the document is finally paginated.
 * ==================================================================== */

/* [heading, source column, width in pixels, number format]. A blank source is a
   column the report fills in later by hand. */
const REPORT_COLS_ = [
  ["Tree #",                        "TREE_NO",    84, ""],
  ["Address",                       "ADDRESS",   301, ""],
  ["Common Name",                   "SPECIES",   301, ""],
  ["Botanical Name",                "BOTANICAL", 251, ""],
  ["DBH (cm)",                      "DBH",        86, ""],
  ["Canopy Radius (m)",             "CROWN_RAD", 169, ""],
  ["Condition Rating",              "HEALTH",    151, ""],
  ["Tree Value",                    "TREE_VAL",  166, '"$"#,##0'],
  ["Tree Protection Zone (m)",      "TPZ_M",     269, "0.0"],   // v174: the term the plan and the Town's sign use
  ["Location",                      "LOCATION",  141, ""],
  ["Potential Construction Impact", "IMPACT_POT",301, ""],
  ["Proposed Action",               "PROP_ACT",  324, ""],
  ["Potential long term impact",    "LT_IMPACT", 414, ""],
  ["Notes",                         "COMMENTS",  711, ""],
  ["TPP Page",                      "SHEET_NO",   96, ""],
  /* v175: the yellow "Page" column is gone. Chris: "you'll see that there's a field for
     TPP page and then another field just beside it that says page. Can you only include
     the one that says TPP page?" */
  ["X",                             "X",         127, ""],
  ["Y",                             "Y",         124, ""]
];
/* ---- NAMING THE FRAME THE X AND Y COLUMNS ARE IN ------------------------- *
 *
 *  Two numbers in a column called X and Y say nothing about what they mean. The
 *  first real report table went out in longitude and latitude, looked exactly like
 *  one that had gone out in metres, and there was nothing on the file to tell them
 *  apart — which is a whole afternoon lost in a GIS, or worse, a plan built a metre
 *  out and nobody the wiser.
 *
 *  So every file now says which frame it is in, by name and by EPSG code where the
 *  code is certain, and says what to do with it.
 * -------------------------------------------------------------------------- */

/* An EPSG code is claimed ONLY where the parameters identify one exactly. A wrong
   code is far worse than none: it is a number somebody will type into a GIS without
   checking, and it will place the data confidently in the wrong country. */
function crsLabelGs_(crs) {
  if (!crs) return { label: "Longitude / latitude, WGS84", epsg: "EPSG:4326",
                     geographic: true, utm17nad83: false };
  var wkt = String(crs.wkt || "");
  var nad83 = /D_North_American_1983|NAD[_ ]?83/i.test(wkt);
  var wgs84 = /D_WGS_1984|WGS[_ ]?84/i.test(wkt);
  if (!nad83 && !wgs84) {
    if (/GRS[_ ]?1980/i.test(wkt)) nad83 = true;
    else if (/WGS[_ ]?1984/i.test(wkt)) wgs84 = true;
  }

  if (crs.kind !== "tm") {
    return { label: crs.name || (nad83 ? "Longitude / latitude, NAD83" : "Longitude / latitude, WGS84"),
             epsg: nad83 ? "EPSG:4269" : (wgs84 ? "EPSG:4326" : ""),
             geographic: true, utm17nad83: false };
  }

  /* UTM north is the one shape worth recognising: central meridian on the 6-degree
     grid, scale factor 0.9996, false easting 500000, no false northing. */
  var zone = Math.round((crs.lon0 + 183) / 6);
  var isUTM = Math.abs(crs.k0 - 0.9996) < 1e-9 && Math.abs(crs.fe - 500000) < 1e-6 &&
              Math.abs(crs.fn || 0) < 1e-6 && zone >= 1 && zone <= 60 &&
              Math.abs((zone * 6 - 183) - crs.lon0) < 1e-9;
  if (isUTM && nad83) return { label: "NAD83 / UTM zone " + zone + "N", epsg: "EPSG:" + (26900 + zone),
                               geographic: false, utm17nad83: (zone === 17) };
  if (isUTM && wgs84) return { label: "WGS84 / UTM zone " + zone + "N", epsg: "EPSG:" + (32600 + zone),
                               geographic: false, utm17nad83: false };
  return { label: crs.name || "Projected (see the .prj)", epsg: "", geographic: false, utm17nad83: false };
}

/* A FILE THAT IS NOT IN METRES SAYS SO IN ITS OWN NAME.

   A shapefile of longitude and latitude and a shapefile of eastings and northings
   look identical in an inbox and in a folder, and the difference only shows once it
   is on a map — as about a metre, because ArcGIS quietly applies its own WGS84 to
   NAD83 transformation to the geographic one. That cost three rounds of "the
   shapefiles are still off". The name now carries the answer before the file is
   opened. A projected file is named as it always was. */
/* v176: Chris — "if I try to unzip them … you can't because the file names are too long."
   A zip's name is short: what it holds, the project, and a compact date-time
   (yyMMdd-HHmm). Windows' 260-character path limit counts the Downloads folder, the
   email's folder, the zip's folder and the file inside, so every part has to be lean. */
function zipName_(kind, tag, crs, stamp) {
  const st = String(stamp || "").replace(/^\d\d(\d\d)-(\d\d)-(\d\d)_(\d{4})$/, "$1$2$3-$4");
  return [kind, tag].filter(String).join("_") + (crs === undefined ? "" : crsFileTag_(crs)) + (st ? "_" + st : "") + ".zip";
}
function crsFileTag_(crs) {
  return (crs && crs.kind === "tm") ? "" : "_WGS84-latlong-NOT-UTM";
}

/* What to do with the X and Y columns to get them onto a NAD83 UTM 17N map. The
   wording changes with what the file actually holds, because "reproject to 26917" is
   wrong advice for a file that is already in 26917 and right for one that is not. */
/* ---- HOW THE TREE VALUE COLUMN WAS WORKED OUT ---------------------------- *
 *
 *  Chris: "How was that value calculated? We should note the calculation at the
 *  bottom of the table."
 *
 *  BUILT FROM THE SETTINGS THE COLUMN WAS BUILT FROM, never typed. Change the
 *  replacement cost and this changes with it, so the note cannot go on describing a
 *  calculation the column no longer used — which is the only failure mode that
 *  matters here, because a stale note is worse than none.
 *
 *  Pi is written out even though apprValueGs_ cancels it, because a reviewer
 *  reproducing the figure works through the published formula, and the two agree to
 *  the cent:  unit cost x pi(D/2)^2  =  RC / (pi(c/2)^2) x pi(D/2)^2  =  RC x (D/c)^2
 * -------------------------------------------------------------------------- */
function apprNoteGs_(A) {
  A = A || apprSettings_();
  var money = function (n) {
    return "$" + Number(Math.round(n * 100) / 100).toFixed(2)
                   .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  };
  var area = Math.PI * Math.pow(A.cal / 2, 2);
  var rate = area > 0 ? A.hard / area : 0;
  var fac = Object.keys(A.f || {})
    .filter(function (k) { return isFinite(parseFloat(A.f[k])); })
    .map(function (k) { return k + " " + parseFloat(A.f[k]).toFixed(2); })
    .join(", ");
  /* The parameter is quoted EXACTLY, not to the nearest cent — $873.90125 is a real
     setting, and a note rounding it describes a calculation that is out by a few
     cents on a large tree. The derived rate is still rounded, and says so. */
  var exact = function (n) {
    var v = String(Number(n));
    if (v.indexOf(".") < 0) v += ".00";
    else if (v.split(".")[1].length < 2) v += "0";
    var p = v.split(".");
    return "$" + p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + p[1];
  };
  var rc = (A.hard === A.con)
    ? exact(A.hard) + " per replacement tree"
    : exact(A.hard) + " deciduous / " + exact(A.con) + " coniferous per replacement tree";
  return "TREE VALUE — TRUNK FORMULA METHOD\n" +
    "Unit cost = replacement cost \u00f7 the trunk area of the replacement tree " +
    "(\u03c0 \u00d7 (" + A.cal + " cm \u00f7 2)\u00b2 = " + area.toFixed(2) + " cm\u00b2) = " +
    money(rate) + " per cm\u00b2.\n" +
    "Tree value = unit cost \u00d7 the subject tree's trunk area (\u03c0 \u00d7 (DBH \u00f7 2)\u00b2) " +
    "\u00d7 condition \u00d7 species \u00d7 location.\n" +
    /* The rate above is rounded to the cent for reading, and on an 88 cm tree a cent
       of rate is thirty dollars of value. The closed form is given as well because
       the constant cancels exactly and it is what the column is computed from. */
    "The circle constant cancels, so this column is computed as replacement cost " +
    "\u00d7 (DBH \u00f7 " + A.cal + " cm)\u00b2 \u00d7 condition \u00d7 species \u00d7 location " +
    "\u2014 the same calculation, without the rounding in the rate above.\n" +
    "Replacement cost " + rc + " at " + A.cal + " cm caliper; species factor " + A.sp +
    "; location factor " + A.loc + ".\n" +
    "Condition factors: " + fac + ".\n" +
    "Shrubs are not appraised. A condition rating carrying no factor is left blank " +
    "rather than estimated.";
}

function coordHowTo_(crs) {
  var L = crsLabelGs_(crs);
  var head = "THE X AND Y COLUMNS ARE IN: " + L.label + (L.epsg ? "  (" + L.epsg + ")" : "") + "\n\n";

  if (L.utm17nad83) {
    return head +
      "This is already the frame your maps use, so there is nothing to convert.\n\n" +
      "ArcGIS Pro\n" +
      "  1. Map > Add Data > XY Point Data (or right-click the table > Display XY Data).\n" +
      "  2. X Field = X, Y Field = Y.\n" +
      "  3. Coordinate System = NAD 1983 UTM Zone 17N (EPSG:26917). DO NOT leave this\n" +
      "     on the map's default or on WGS 1984 — the numbers are metres, not degrees.\n" +
      "  4. Export Features to a feature class to make it permanent.\n\n" +
      "QGIS\n" +
      "  1. Layer > Add Layer > Add Delimited Text Layer.\n" +
      "  2. Point coordinates: X field = X, Y field = Y.\n" +
      "  3. Geometry CRS = EPSG:26917 NAD83 / UTM zone 17N.\n\n" +
      "The LAT and LON columns in the full data export are the same points in degrees\n" +
      "on WGS84 (EPSG:4326). Use X and Y, not those, for a UTM map.";
  }

  if (L.geographic) {
    return head +
      "THESE ARE DEGREES, NOT METRES, so they cannot go straight onto a UTM map.\n" +
      "Bring them in as " + (L.epsg || "geographic coordinates") + " and let the GIS\n" +
      "reproject them to NAD83 UTM zone 17N (EPSG:26917).\n\n" +
      "ArcGIS Pro\n" +
      "  1. Map > Add Data > XY Point Data.\n" +
      "  2. X Field = X (longitude, negative here), Y Field = Y (latitude).\n" +
      "  3. Coordinate System = " + (L.epsg === "EPSG:4269" ? "NAD 1983 (EPSG:4269)"
                                                            : "WGS 1984 (EPSG:4326)") + ".\n" +
      "     Getting this one wrong is the whole error: it says what the degrees MEAN.\n" +
      "  4. Set the map's coordinate system to NAD 1983 UTM Zone 17N, or run\n" +
      "     Data Management > Projections and Transformations > Project,\n" +
      "     Output Coordinate System = EPSG:26917.\n" +
      (L.epsg === "EPSG:4326"
        ? "  5. Geographic Transformation: LEAVE IT ON THE DEFAULT (NAD_1983_To_WGS_1984_1,\n" +
          "     which shifts nothing). Do NOT pick WGS_1984_(ITRF00)_To_NAD_1983 here.\n" +
          "     That one moves the points about 1.1 m, and the imported survey trees in\n" +
          "     this same job were NOT shifted — so applying it would pull the trees you\n" +
          "     recorded a metre away from the trees the client supplied, on one plan.\n" +
          "     Consistency within the job beats absolute accuracy inside GPS error.\n"
        : "") +
      "\nQGIS\n" +
      "  1. Layer > Add Layer > Add Delimited Text Layer.\n" +
      "  2. X field = X, Y field = Y, Geometry CRS = " + (L.epsg || "EPSG:4326") + ".\n" +
      "  3. Right-click the layer > Export > Save Features As, CRS = EPSG:26917.\n\n" +
      "THE SHAPEFILE IN THIS PACKAGE IS THE SAME STORY. Its .prj says WGS84, so when it\n" +
      "is added to a NAD83 map ArcGIS applies WGS_1984_(ITRF00)_To_NAD_1983 on its own\n" +
      "and the trees land about 1 m from where the client's survey puts them. Set the\n" +
      "transformation to NAD_1983_To_WGS_1984_1, which shifts nothing, and they land on\n" +
      "it exactly. (Map Properties > Transformation, or the prompt when the layer is\n" +
      "added.) Verified against the client's own Trees_2023 coordinates: no shift\n" +
      "reproduces them to 3 cm, the ITRF00 shift is 1.0 m out.\n\n" +
      "TO GET THEM IN METRES STRAIGHT OUT OF THE APP INSTEAD: put the .prj text from\n" +
      "your own shapefile into the \"Coordinate system (.prj)\" cell for this project on\n" +
      "the Projects tab of the Sheet. Every export after that — this table, the\n" +
      "shapefile, the GeoJSON — comes out in that frame with no conversion at all.";
  }

  return head +
    "This is a projected frame but not NAD83 UTM zone 17N, so it has to be converted.\n\n" +
    "ArcGIS Pro\n" +
    "  1. Map > Add Data > XY Point Data, X Field = X, Y Field = Y.\n" +
    "  2. Coordinate System = the one named above" + (L.epsg ? " (" + L.epsg + ")" : "") +
    " — it is written out in\n     full in the .prj that comes with the shapefile in this package.\n" +
    "  3. Data Management > Projections and Transformations > Project,\n" +
    "     Output Coordinate System = NAD 1983 UTM Zone 17N (EPSG:26917).\n\n" +
    "QGIS\n" +
    "  1. Add Delimited Text Layer with the CRS named above.\n" +
    "  2. Export > Save Features As, CRS = EPSG:26917.";
}

/* ---- the same instructions, on the Sheet itself -------------------------- *
 *
 *  The exported table carries them, but the Sheet is where the question gets asked —
 *  somebody opens it, sees LAT and LON, and has to work out what to do. This tab is
 *  rebuilt from the Projects tab every time a package is built, so it always states
 *  what each project's exports ACTUALLY come out in rather than what they were set up
 *  to come out in once.
 * -------------------------------------------------------------------------- */
const COORD_SHEET = "Read me — coordinates";

function coordSheetMenu_() {
  const sh = rebuildCoordSheet_();
  sh.activate();
  SpreadsheetApp.getUi().alert(
    "Rebuilt from the Projects tab.\n\n" +
    "It lists what every project's X and Y columns come out in, and how to bring them " +
    "into a NAD83 UTM 17N map. A project whose \"Coordinate system (.prj)\" cell is empty " +
    "exports in degrees; paste the .prj in and it exports in metres instead.");
}

function rebuildCoordSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(COORD_SHEET);
  if (!sh) sh = ss.insertSheet(COORD_SHEET);
  sh.clear();

  const prj = projectPrjMap_();
  const rows = [["Project", "Exports come out in", "EPSG", "To map it in NAD83 UTM 17N"]];
  const names = [];
  try {
    const ps = ensureProjectsSheet_();
    if (ps.getLastRow() > 1) {
      ps.getRange(2, 1, ps.getLastRow() - 1, 1).getValues()
        .forEach(function (r) { const n = String(r[0] || "").trim(); if (n) names.push(n); });
    }
  } catch (e) {}

  names.forEach(function (n) {
    const crs = parsePrjGs_(prj[n.toLowerCase()]);
    const L = crsLabelGs_(crs);
    rows.push([n, L.label, L.epsg,
      L.utm17nad83 ? "Nothing to do — already NAD83 UTM 17N."
      : L.geographic ? "Degrees. Bring in as " + (L.epsg || "EPSG:4326") +
                       ", then project to EPSG:26917. Or paste this project's .prj " +
                       "into the Projects tab and the app will do it for you."
      : "Bring in as the system named, then project to EPSG:26917."]);
  });
  if (names.length === 0) rows.push(["(no projects yet)", "", "", ""]);

  sh.getRange(1, 1, rows.length, 4).setValues(rows);
  sh.getRange(1, 1, 1, 4).setFontWeight("bold").setBackground("#000000").setFontColor("#ffffff");
  sh.setFrozenRows(1);
  sh.setColumnWidth(1, 240); sh.setColumnWidth(2, 240);
  sh.setColumnWidth(3, 110); sh.setColumnWidth(4, 620);
  sh.getRange(2, 1, Math.max(rows.length - 1, 1), 4).setWrap(true).setVerticalAlignment("top");

  /* The long-form instructions below the table, written for whichever frame is most
     common across the projects — and both cases spelled out, because a Sheet with
     several jobs on it will have both. */
  const at = rows.length + 2;
  const body = [
    "WHY THIS MATTERS",
    "",
    "Every export carries X and Y columns. They are LAT and LON expressed in whatever frame that",
    "project's data arrived in — so they are metres when a .prj has been recorded for the project on",
    "the Projects tab, and DEGREES when it has not. Two numbers headed X and Y look identical either",
    "way, which is how a plan ends up built a metre out with nothing on the file to say so.",
    "",
    "The LAT and LON columns are always degrees on WGS84 (EPSG:4326) and never change.",
    "",
    "IF THE PROJECT ALREADY COMES OUT IN NAD83 UTM 17N (EPSG:26917)",
    "",
    "  ArcGIS Pro: Map > Add Data > XY Point Data. X Field = X, Y Field = Y,",
    "              Coordinate System = NAD 1983 UTM Zone 17N. Do not leave it on the map default.",
    "  QGIS:       Add Delimited Text Layer, X = X, Y = Y, Geometry CRS = EPSG:26917.",
    "",
    "IF IT COMES OUT IN DEGREES",
    "",
    "  ArcGIS Pro: Map > Add Data > XY Point Data. X Field = X (longitude), Y Field = Y (latitude),",
    "              Coordinate System = WGS 1984 (EPSG:4326) — this says what the degrees MEAN.",
    "              Then Data Management > Projections and Transformations > Project,",
    "              Output = NAD 1983 UTM Zone 17N (EPSG:26917).",
    "              Geographic Transformation: LEAVE IT ON THE DEFAULT, which shifts nothing.",
    "              Do NOT pick WGS_1984_(ITRF00)_To_NAD_1983: it moves the points about 1.1 m,",
    "              and the imported survey trees in the same job were never shifted, so it would",
    "              pull your GPS trees a metre away from the client's on one plan. Being",
    "              consistent within the job beats absolute accuracy well inside GPS error.",
    "  QGIS:       Add Delimited Text Layer with Geometry CRS = EPSG:4326,",
    "              then Export > Save Features As with CRS = EPSG:26917.",
    "",
    "  THE SHAPEFILE IN THE PACKAGE IS THE SAME STORY. Its .prj says WGS84, so ArcGIS applies",
    "  WGS_1984_(ITRF00)_To_NAD_1983 by itself and the trees land about 1 m from the client's",
    "  survey. Set the transformation to NAD_1983_To_WGS_1984_1, which shifts nothing.",
    "  Verified against the client's own Trees_2023 coordinates: no shift reproduces them to",
    "  3 cm, the ITRF00 shift is 1.0 m out.",
    "",
    "THE BETTER FIX: put the .prj text from the client's own shapefile into the",
    "\"Coordinate system (.prj)\" cell for that project on the Projects tab. Every export after that",
    "— the report table, the full data, the shapefile, the GeoJSON, the protection zones and the",
    "canopy — comes out in that frame, with the matching .prj written beside the shapefile, and no",
    "conversion is needed at all. The app fills that cell itself whenever a zipped shapefile is",
    "imported; a project set up before that feature existed needs it pasted in once.",
    "",
    "For NAD83 UTM zone 17N the text to paste is:",
    "",
    'PROJCS["NAD_1983_UTM_Zone_17N",GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",',
    'SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],',
    'UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],',
    'PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],',
    'PARAMETER["Central_Meridian",-81.0],PARAMETER["Scale_Factor",0.9996],',
    'PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]',
    "",
    "(paste it as ONE line, with no line breaks)"
  ].filter(function (x) { return x !== null; });
  sh.getRange(at, 1, body.length, 1).setValues(body.map(function (l) { return [l]; }));
  sh.getRange(at, 1, body.length, 1).setFontFamily("Roboto Mono").setFontSize(10);
  sh.getRange(at, 1).setFontWeight("bold");
  return sh;
}

const REPORT_BANNER_COLS_ = 15;          // the black banner spans A to O, as in his file
const REPORT_PAGE_COL_    = 16;          // "Page", yellow, left blank
const REPORT_FONT_        = "Aptos Narrow";
const REPORT_BLACK_       = "#000000";
const REPORT_WHITE_       = "#FFFFFF";
const REPORT_YELLOW_      = "#FFFF00";

/* Report order: by tree number, and north to south for anything unnumbered — the
   same order the app numbers in and the same order Schedule B's photographs come
   out in, so the table and the photographs match. */
function reportOrder_(data) {
  const iN = data.cols.indexOf("TREE_NO"), iL = data.cols.indexOf("LAT"),
        iId = data.cols.indexOf("TREE_ID");
  return data.rows.slice().sort(function (a, b) {
    const x = parseInt(a[iN], 10), y = parseInt(b[iN], 10);
    const xn = isFinite(x) && x > 0, yn = isFinite(y) && y > 0;
    if (xn && yn) return x - y;
    if (xn) return -1;
    if (yn) return 1;
    const la = parseFloat(b[iL]), lb = parseFloat(a[iL]);
    if (isFinite(la) && isFinite(lb) && la !== lb) return la - lb;
    return String(a[iId]).localeCompare(String(b[iId]));
  });
}

/* HOW MANY TREES SHARE A NUMBER WITH ANOTHER TREE.

   The first real report table had 735 rows and 608 distinct tree numbers: 127 pairs,
   from two numbering runs over one project. A report table with two trees called #5
   cannot be used — the tag, the photograph caption and the table row stop agreeing —
   and nothing about the file says so on its face. The export cannot fix it, because
   renumbering is a decision about somebody's tags, but it can refuse to let it go out
   unnoticed. */
function duplicateTreeNos_(data) {
  const iN = (data.cols || []).indexOf("TREE_NO");
  if (iN < 0) return { pairs: 0, trees: 0, examples: [] };
  const seen = {};
  (data.rows || []).forEach(function (r) {
    const n = parseInt(r[iN], 10);
    if (isFinite(n) && n > 0) seen[n] = (seen[n] || 0) + 1;
  });
  const dup = Object.keys(seen).filter(function (k) { return seen[k] > 1; });
  let trees = 0;
  dup.forEach(function (k) { trees += seen[k]; });
  return { pairs: dup.length, trees: trees,
           examples: dup.map(Number).sort(function (a, b) { return a - b; }).slice(0, 8) };
}

/* ================= THE CATEGORY WORKSHEETS ================================ *
 *
 *  Chris: "in the provided excel workbook that is emailed with the report table,
 *  include worksheets for removals (see attached format), pruning, root sensitive
 *  excavation etc."
 *
 *  His format, from the sheet he sent: a plain sentence above a black-headed table
 *  of seven columns. One worksheet per category, and a tree appears on every one
 *  that applies to it — "root prune for proposed grading, protected by tree
 *  protection fencing" is a root excavation AND a protection, and a contractor
 *  reading either list needs to see it.
 *
 *  CLASSIFIED FROM THE PROPOSED ACTION, which is the field with the data in it and,
 *  from v203, the one the app colours and marks the plan from. These rules are the
 *  same ones `planCats` applies in the app; the harness asserts the two agree, so a
 *  tree cannot be an excavation on the plan and a pruning in the workbook.
 *
 *  A category with no trees is left out rather than printed empty: an empty sheet
 *  headed "List of tree removals" reads as "not done yet", which is the opposite of
 *  what it means. */
const PLAN_SHEET_COLS_ = [
  ["Tree #",           "TREE_NO",   84,  ""],
  ["Address",          "ADDRESS",   301, ""],
  ["Common name",      "SPECIES",   301, ""],
  ["DBH (cm)",         "DBH",        86, ""],
  ["Condition Rating", "HEALTH",    151, ""],
  ["Location",         "LOCATION",  141, ""],
  ["Proposed Action",  "PROP_ACT",  324, ""]
];
const RE_ROOTEXC_GS_ = /root[-\s]*(?:sensitive)?[-\s]*(?:excavat\w*|prun\w*)|hand[-\s]?dig|hydro[-\s]?vac/ig;
const RE_PRUNE_GS_   = /\bprun\w*|dead\s?wood|crown\s+redu\w*|raise\s+(?:the\s+)?canopy|canopy\s+clearance|obstructing\s+limb/i;
const RE_PROTECT_GS_ = /protect\w*|fenc\w*|hoarding/i;
/* A proposed action beginning "Remove" is a removal unless what is being removed is
   part of the tree — deadwood, limbs, a stump. Chris's T31, "Remove deadwood for
   worker safety", was counted as a felling until v201. */
const RE_NOT_TREE_GS_ = /^remove\b[^.;]{0,44}?\b(?:dead\s?wood|limbs?|branch(?:es)?|stubs?|suckers?|sprouts?|stumps?|ivy|vines?|deadfall)\b/i;
function treatOnGs_(v) { return /^(y|yes|true|1|x)$/i.test(String(v == null ? "" : v).trim()); }
function isRemovalRowGs_(cols, r) { return planCatsGs_(cols, r).indexOf("removal") >= 0; }
function planCatsGs_(cols, r) {
  const v  = String(cellOf_(cols, r, "PROP_ACT") || "");
  const on = function (f) { return treatOnGs_(cellOf_(cols, r, f)); };
  /* v172: RECOMMENDED TREATMENT COUNTS TOO, as it does in the app. Chris: "in pruning,
     there's only one tree listed" — the plan marked two. T10's health pruning was set
     as its recommended treatment, which the app reads and this did not. */
  const rec = String(cellOf_(cols, r, "RECOTREA") || "").trim();
  const out = [];
  if ((/^Remove\b/i.test(v.trim()) && !RE_NOT_TREE_GS_.test(v.trim())) || on("TREE_REM") || /^Removal\b/i.test(rec)) out.push("removal");
  RE_ROOTEXC_GS_.lastIndex = 0;
  const rootHit = RE_ROOTEXC_GS_.test(v);
  RE_ROOTEXC_GS_.lastIndex = 0;
  if (rootHit || on("ROOT_EXC")) out.push("rootexc");
  const canopy = v.replace(RE_ROOTEXC_GS_, " ");
  RE_ROOTEXC_GS_.lastIndex = 0;
  if (RE_PRUNE_GS_.test(canopy) || on("CAN_PRUNE") || on("ELV_RISK") ||
      (/prun/i.test(rec) && !/^Removal\b/i.test(rec))) out.push("pruning");
  if (RE_PROTECT_GS_.test(v) || on("TPZ_FENC")) out.push("protect");
  return out;
}
/* ================= RICHMOND HILL'S REPLACEMENT PROCEDURE ================== *
 *
 *  Chris: "add another worksheet to show the number of replacement trees required
 *  to be planted according to Richmond Hill's procedure … I've attached the
 *  calculations and example."
 *
 *  From the Procedure for Calculating Requirements for Replacement of Lost Tree
 *  Cover (2017), as he set it out:
 *
 *    1. ONE replacement for each exotic / non-native tree over 20 cm DBH, in fair
 *       to good condition, that is to be removed.
 *    2. A NATIVE tree is replaced by its DBH class: 0-20 none, 20-30 one, 31-40
 *       two, 41-50 three, 51-100 four, over 100 five.
 *    3. NO replacement for an invasive species the Town encourages removing —
 *       European buckthorn in all circumstances, and Manitoba maple, Scots pine and
 *       Norway maple where the tree is in poor condition and/or is not providing a
 *       community benefit.
 *
 *  THE THREE READINGS HE SETTLED, because the procedure does not say and the
 *  numbers turn on them:
 *
 *    fair to good      Good and Satisfactory. Potential trouble and below are poor.
 *    community benefit public ownership OR a planted setting — boulevard, centre
 *                      median, raised or ground-level planter.
 *    rule 3            read strictly, as the Town wrote it: poor condition OR no
 *                      community benefit. So a sound Manitoba maple on private land
 *                      is exempt, because it is providing no community benefit.
 *
 *  The published DBH bands overlap at 20 and leave 30-31 and 50-51 unstated. Read
 *  as 0-20, 21-30, 31-40, 41-50, 51-100, over 100 — the only reading that is
 *  contiguous and non-overlapping, and the same one the app has always used for
 *  this table. A tree of exactly 20 cm therefore needs none. */
const RH_DBH_BANDS_ = [
  [20,   "0-20 cm",    0],
  [30,   "20-30 cm",   1],
  [40,   "31-40 cm",   2],
  [50,   "41-50 cm",   3],
  [100,  "51-100 cm",  4],
  [1e9,  ">100 cm",    5]
];
function rhBand_(dbh) {
  const d = parseFloat(dbh);
  if (!isFinite(d) || d <= 0) return null;
  for (var i = 0; i < RH_DBH_BANDS_.length; i++) if (d <= RH_DBH_BANDS_[i][0]) return RH_DBH_BANDS_[i];
  return RH_DBH_BANDS_[RH_DBH_BANDS_.length - 1];
}
/* Named in the Town's procedure. European buckthorn is exempt always; the other
   three only when the tree is poor or gives no community benefit. */
const RH_INVASIVE_ALWAYS_ = [/buckthorn/i];
const RH_INVASIVE_IF_     = [/manitoba\s+maple/i, /\bbox\s?elder\b/i, /acer\s+negundo/i,
                             /scots\s+pine/i, /pinus\s+sylvestris/i,
                             /norway\s+maple/i, /acer\s+platanoides/i];
const RH_FAIR_TO_GOOD_    = /^(good|satisfactory)$/i;
const RH_PLANTED_SETTING_ = /^(boulevard|centre median|center median|raised planter|ground level planter)$/i;
function rhMatch_(list, a, b) {
  return list.some(function (re) { return re.test(String(a || "")) || re.test(String(b || "")); });
}
/* The species list, read once: common name (lower case) -> "Y" | "N" | "". */
function nativeMap_() {
  const out = {};
  try {
    const sh = ensureSpeciesSheet_();
    const last = sh.getLastRow();
    if (last < 2) return out;
    sh.getRange(2, 1, last - 1, 7).getValues().forEach(function (r) {
      const k = String(r[0] || "").trim().toLowerCase();
      if (k) out[k] = String(r[6] || "").trim().toUpperCase().slice(0, 1);
    });
  } catch (e) {}
  return out;
}
/* One tree, worked through the procedure. Returns every answer the worksheet
   prints, so the arithmetic and the columns cannot drift apart. */
function rhReplacement_(cols, r, natives) {
  const sp   = String(cellOf_(cols, r, "SPECIES") || "").trim();
  const bot  = String(cellOf_(cols, r, "BOTANICAL") || "").trim();
  const band = rhBand_(cellOf_(cols, r, "DBH"));
  const cond = String(cellOf_(cols, r, "HEALTH") || "").trim();
  const loc  = String(cellOf_(cols, r, "LOCATION") || "").trim();
  const site = String(cellOf_(cols, r, "SITELOCA") || "").trim();

  const benefit = /^public$/i.test(loc) || RH_PLANTED_SETTING_.test(site);
  const poor    = !RH_FAIR_TO_GOOD_.test(cond);
  /* v177: the Invasive column says what the SPECIES is — Chris: T100, a sound public
     Manitoba maple, is "invasive", as his report says. Whether it is EXEMPT from
     replacement is still rule 3 (poor or no community benefit), and only the count
     follows that, so no replacement number changes. */
  const invasiveSp = rhMatch_(RH_INVASIVE_ALWAYS_, sp, bot) || rhMatch_(RH_INVASIVE_IF_, sp, bot);
  const invasive = rhMatch_(RH_INVASIVE_ALWAYS_, sp, bot) ||
                   (rhMatch_(RH_INVASIVE_IF_, sp, bot) && (poor || !benefit));

  const flag = natives[sp.toLowerCase()] || "";
  /* Unknown counts on the NATIVE table — the cautious way round, since that is the
     one that can ask for more than one tree. The worksheet says how many are
     unanswered rather than letting a blank pass as a decision. */
  const exotic  = (flag === "N");
  const unknown = (flag !== "Y" && flag !== "N");

  var n = 0;
  if (invasive)      n = 0;
  else if (exotic)   n = (band && band[2] !== 0 && RH_FAIR_TO_GOOD_.test(cond)) ? 1 : 0;
  else               n = band ? band[2] : 0;

  return { species: sp || "(not recorded)",
           band: band ? band[1] : "(no DBH)",
           exotic: unknown ? "—" : (exotic ? "Y" : "N"),
           invasive: invasiveSp ? "Y" : "N", exempt: invasive,
           benefit: benefit ? "Y" : "N",
           n: n, unknown: unknown };
}
const RH_SHEET_COLS_ = [
  ["Tree #",                                                84],
  ["Species",                                              240],
  ["DBH Class",                                            140],
  ["Exotic/Non-native species (Y/N)",                      170],
  ["Invasive species (Y/N)",                               150],
  ["Community benefit (i.e. boulevard/planted tree) (Y/N)", 210],
  ["# of Replacement Trees",                               150]
];
function writeReplacementSheet_(ss, cols, rows) {
  const natives = nativeMap_();
  const calc = rows.map(function (r) { return rhReplacement_(cols, r, natives); });
  const nc = RH_SHEET_COLS_.length, nr = rows.length;
  const sh = ss.insertSheet("REPLACEMENTS");
  sh.getRange(1, 1, 1, nc).merge()
    .setValue("List of tree removals and their replacement requirements.")
    .setFontFamily(REPORT_FONT_).setFontSize(18).setFontWeight("normal")
    .setHorizontalAlignment("left").setVerticalAlignment("middle");
  sh.getRange(2, 1, 1, nc).setValues([RH_SHEET_COLS_.map(function (c) { return c[0]; })]);
  const body = rows.map(function (r, i) {
    const n = parseInt(cellOf_(cols, r, "TREE_NO"), 10);
    const k = calc[i];
    return [(n > 0) ? n : "", k.species, k.band, k.exotic, k.invasive, k.benefit, k.n];
  });
  if (nr) sh.getRange(3, 1, nr, nc).setValues(body);
  sh.getRange(2, 1, 1, nc)
    .setBackground(REPORT_BLACK_).setFontColor(REPORT_WHITE_)
    .setFontSize(14).setFontWeight("bold");
  sh.getRange(2, 1, nr + 1, nc)
    .setFontFamily(REPORT_FONT_).setWrap(true)
    .setHorizontalAlignment("center").setVerticalAlignment("middle")
    .setBorder(true, true, true, true, true, true);
  if (nr) sh.getRange(3, 1, nr, nc).setFontSize(13);
  /* THE TOTAL, on the row under the table. It is the number the landscaping plan
     has to state, and leaving the reader to add up a column is how a plan goes out
     with a figure nobody checked. */
  const total = calc.reduce(function (a, k) { return a + k.n; }, 0);
  const tRow = nr + 3;
  sh.getRange(tRow, 1, 1, nc - 1).merge()
    .setValue("Total replacement trees required")
    .setFontFamily(REPORT_FONT_).setFontSize(14).setFontWeight("bold")
    .setHorizontalAlignment("right").setVerticalAlignment("middle");
  sh.getRange(tRow, nc).setValue(total)
    .setFontFamily(REPORT_FONT_).setFontSize(14).setFontWeight("bold")
    .setHorizontalAlignment("center").setVerticalAlignment("middle");
  sh.getRange(tRow, 1, 1, nc).setBorder(true, true, true, true, true, true);
  /* WHAT THE FIGURE RESTS ON, under the total. A replacement count is a number a
     municipality checks, and the readings behind it are not in the procedure. */
  const unknown = calc.filter(function (k) { return k.unknown; }).length;
  const note =
    "Calculated under the City of Richmond Hill's Procedure for Calculating Requirements for " +
    "Replacement of Lost Tree Cover (2017).\n" +
    "  · One replacement for each exotic tree over 20 cm DBH in fair to good condition.\n" +
    "  · A native tree is replaced by its DBH class: 0-20 none, 20-30 one, 31-40 two, " +
    "41-50 three, 51-100 four, over 100 five.\n" +
    "  · No replacement for European buckthorn, or for Manitoba maple, Scots pine and Norway " +
    "maple where the tree is in poor condition and/or provides no community benefit.\n" +
    "\n" +
    "Fair to good is read as a condition rating of Good or Satisfactory. Community benefit is " +
    "read as public ownership or a planted setting (boulevard, centre median, raised or " +
    "ground-level planter).\n" +
    "DBH bands are read as 0-20, 21-30, 31-40, 41-50, 51-100 and over 100, which is the only " +
    "contiguous reading of the published table; a tree of exactly 20 cm needs none." +
    (unknown ? ("\n\n" + unknown + " of these trees are of a species whose native status has not " +
                "been set on the Species tab of the workbook, and have been counted on the native " +
                "table. Fill in the \"Native (Y/N)\" column there and rebuild to settle them.") : "");
  const nRow = tRow + 2;
  sh.getRange(nRow, 1, 1, nc).merge()
    .setValue(note)
    .setFontFamily(REPORT_FONT_).setFontSize(10).setFontWeight("normal")
    .setHorizontalAlignment("left").setVerticalAlignment("top").setWrap(true)
    .setBackground("#f3f3f3");
  sh.setRowHeight(1, 34);
  sh.setRowHeight(2, 56);
  sh.setRowHeight(nRow, 16 * (note.split("\n").length + 2));
  RH_SHEET_COLS_.forEach(function (c, i) { sh.setColumnWidth(i + 1, c[1]); });
  if (sh.getMaxColumns() > nc) sh.deleteColumns(nc + 1, sh.getMaxColumns() - nc);
  if (sh.getMaxRows() > nRow) sh.deleteRows(nRow + 1, sh.getMaxRows() - nRow);
  return sh;
}

const PLAN_SHEETS_ = [
  ["removal", "REMOVALS",         "List of tree removals."],
  ["pruning", "PRUNING",          "List of trees to be pruned."],
  ["rootexc", "ROOT EXCAVATION",  "List of trees requiring root-sensitive excavation."],
  ["protect", "PROTECTION",       "List of trees to be protected."]
];
/* One worksheet, in his format: the sentence, then the black header, then the rows. */
function writePlanSheet_(ss, tabName, title, cols, rows, sheetRows) {
  const sh = ss.insertSheet(tabName);
  const nc = PLAN_SHEET_COLS_.length, nr = sheetRows.length;
  sh.getRange(1, 1, 1, nc).merge()
    .setValue(title)
    .setFontFamily(REPORT_FONT_).setFontSize(18).setFontWeight("normal")
    .setHorizontalAlignment("left").setVerticalAlignment("middle");
  sh.getRange(2, 1, 1, nc).setValues([PLAN_SHEET_COLS_.map(function (c) { return c[0]; })]);
  const body = sheetRows.map(function (r, i) {
    return PLAN_SHEET_COLS_.map(function (c) {
      if (c[1] === "TREE_NO") {
        const n = parseInt(cellOf_(cols, r, "TREE_NO"), 10);
        return (n > 0) ? n : "";
      }
      const v = cellOf_(cols, r, c[1]);
      return (v === null || v === undefined) ? "" : v;
    });
  });
  if (nr) sh.getRange(3, 1, nr, nc).setValues(body);
  sh.getRange(2, 1, 1, nc)
    .setBackground(REPORT_BLACK_).setFontColor(REPORT_WHITE_)
    .setFontSize(14).setFontWeight("bold");
  sh.getRange(2, 1, nr + 1, nc)
    .setFontFamily(REPORT_FONT_).setWrap(true)
    .setHorizontalAlignment("center").setVerticalAlignment("middle")
    .setBorder(true, true, true, true, true, true);
  if (nr) sh.getRange(3, 1, nr, nc).setFontSize(13);
  /* The proposed action is a sentence, so it is read rather than scanned. */
  const iAct = PLAN_SHEET_COLS_.map(function (c) { return c[0]; }).indexOf("Proposed Action") + 1;
  PLAN_SHEET_COLS_.forEach(function (c, i) {
    sh.setColumnWidth(i + 1, c[2]);
    if (c[3] && nr) sh.getRange(3, i + 1, nr, 1).setNumberFormat(c[3]);
  });
  sh.setRowHeight(1, 34);
  sh.setRowHeight(2, 40);
  if (sh.getMaxColumns() > nc) sh.deleteColumns(nc + 1, sh.getMaxColumns() - nc);
  const last = nr + 2;
  if (sh.getMaxRows() > last) sh.deleteRows(last + 1, sh.getMaxRows() - last);
  return sh;
}

/* The report table's columns for these rows: all of them once any tree carries a
   TPP sheet number, otherwise without "TPP Page" and "Page". */
function reportColsFor_(cols, rows) {
  const has = (rows || []).some(function (r) { return String(cellOf_(cols, r, "SHEET_NO") || "").trim() !== ""; });
  return has ? REPORT_COLS_.slice()
             : REPORT_COLS_.filter(function (c) { return c[0] !== "TPP Page"; });
}

/* ---- THE VALUATION WORKSHEET (v170) ---------------------------------------- *
 *
 *  Chris: "the valuation provided in the report table should be shown so it can be
 *  confirmed." The Tree Value column is a figure per tree and the report quotes
 *  totals from it — the inventory, municipal and private, and the trees to be
 *  removed. Here each tree is worked through in the open: its replacement cost,
 *  trunk size, condition, species and location factors, and the value as a live
 *  formula, beside the figure the report table printed and a check that they agree.
 *  The parameters sit at the top, and the totals the report quotes are SUMIFs over
 *  the table — change a factor in the workbook and every figure follows, which is
 *  what "confirmed" needs.
 * -------------------------------------------------------------------------- */
const VAL_COLS_ = [
  ["Tree #", 70], ["Species", 200], ["Location", 95], ["To be removed", 95], ["Type", 105],
  ["DBH (cm)", 75], ["Condition", 130], ["Replacement cost ($)", 115], ["Caliper (cm)", 80],
  ["Condition factor", 90], ["Species factor", 80], ["Location factor", 80],
  ["Tree value ($)", 110], ["In the report table ($)", 120], ["Agrees", 70]
];
function writeValuationSheet_(ss, cols, rows, cats) {
  const A = apprSettings_();
  const sh = ss.insertSheet("VALUATION");
  const nc = VAL_COLS_.length;
  const money = '"$"#,##0';
  sh.getRange(1, 1, 1, nc).merge()
    .setValue("Tree valuation — how each figure in the Tree Value column was worked out")
    .setFontFamily(REPORT_FONT_).setFontSize(18).setHorizontalAlignment("left");

  /* the parameters, as cells the formulas read */
  const P = [
    ["Replacement cost, deciduous tree ($)", A.hard],
    ["Replacement cost, coniferous tree ($)", A.con],
    ["Caliper of the replacement tree (cm)", A.cal],
    ["Species factor", A.sp],
    ["Location factor", A.loc]
  ];
  sh.getRange(3, 1).setValue("PARAMETERS").setFontWeight("bold");
  sh.getRange(4, 1, P.length, 2).setValues(P);
  const pHard = "$B$4", pCon = "$B$5", pCal = "$B$6", pSp = "$B$7", pLoc = "$B$8";
  sh.getRange(10, 1).setValue("Value = replacement cost × (DBH ÷ caliper)² × condition × species × location " +
    "(the trunk formula: unit cost per cm² of the replacement tree × the subject tree's trunk area). " +
    "Shrubs are not appraised.").setFontStyle("italic");

  /* the table */
  const top = 20, first = top + 1, nr = rows.length, last = first + nr - 1;
  sh.getRange(top, 1, 1, nc).setValues([VAL_COLS_.map(function (c) { return c[0]; })])
    .setBackground(REPORT_BLACK_).setFontColor(REPORT_WHITE_).setFontWeight("bold").setWrap(true)
    .setHorizontalAlignment("center").setVerticalAlignment("middle");
  const vals = [], forms = [];
  rows.forEach(function (r, i) {
    const k = first + i;
    const sp = cellOf_(cols, r, "SPECIES"), bot = cellOf_(cols, r, "BOTANICAL"), it = cellOf_(cols, r, "ITREE");
    const shrub = isShrubGs_(sp);
    const con = yrIsConiferGs_(sp, bot, it);
    const health = String(cellOf_(cols, r, "HEALTH") || "").trim();
    const f = apprFactorGs_(health, A.f);
    const n = parseInt(cellOf_(cols, r, "TREE_NO"), 10);
    const dbh = parseFloat(cellOf_(cols, r, "DBH"));
    const printed = parseFloat(cellOf_(cols, r, "TREE_VAL"));
    vals.push([(n > 0) ? n : (i + 1), sp || "", String(cellOf_(cols, r, "LOCATION") || "").toUpperCase(),
      (cats && cats[i] && cats[i].indexOf("removal") >= 0) ? "Y" : "N",
      shrub ? "Shrub" : (con ? "Coniferous" : "Deciduous"),
      isFinite(dbh) ? dbh : "", health, "", "", f === null ? "" : f, "", "", "",
      isFinite(printed) ? printed : "", ""]);
    forms.push([
      "=IF(E" + k + "=\"Shrub\",\"\",IF(E" + k + "=\"Coniferous\"," + pCon + "," + pHard + "))",
      "=IF(E" + k + "=\"Shrub\",\"\"," + pCal + ")",
      "=IF(E" + k + "=\"Shrub\",\"\"," + pSp + ")",
      "=IF(E" + k + "=\"Shrub\",\"\"," + pLoc + ")",
      "=IF(E" + k + "=\"Shrub\",0,IF(OR(F" + k + "=\"\",J" + k + "=\"\"),\"\",ROUND(H" + k + "*(F" + k + "/I" + k + ")^2*J" + k + "*K" + k + "*L" + k + ",2)))"
    ]);
  });
  if (nr) {
    sh.getRange(first, 1, nr, nc).setValues(vals);
    sh.getRange(first, 8, nr, 2).setFormulas(forms.map(function (x) { return [x[0], x[1]]; }));
    sh.getRange(first, 11, nr, 3).setFormulas(forms.map(function (x) { return [x[2], x[3], x[4]]; }));
    sh.getRange(first, 15, nr, 1).setFormulas(rows.map(function (r, i) {
      const k = first + i;
      return ["=IF(AND(M" + k + "=\"\",N" + k + "=\"\"),\"\",IF(ABS(N(M" + k + ")-N(N" + k + "))<0.5,\"✓\",\"differs\"))"];
    }));
    sh.getRange(first, 8, nr, 1).setNumberFormat(money);
    sh.getRange(first, 13, nr, 2).setNumberFormat(money);
    sh.getRange(top, 1, nr + 1, nc).setBorder(true, true, true, true, true, true)
      .setFontFamily(REPORT_FONT_);
  }

  /* the totals the report quotes, as SUMIFs over the table */
  const M = "$M$" + first + ":$M$" + last, C = "$C$" + first + ":$C$" + last, D = "$D$" + first + ":$D$" + last,
        T = "$A$" + first + ":$A$" + last;
  const S = [
    ["TOTALS (the figures section 4.0 of the report quotes)", "Trees", "Value"],
    ["All trees in the inventory", "=COUNT(" + T + ")", "=SUM(" + M + ")"],
    ["Municipal (PUBLIC)", "=COUNTIF(" + C + ",\"PUBLIC\")", "=SUMIFS(" + M + "," + C + ",\"PUBLIC\")"],
    ["Private (PRIVATE)", "=COUNTIF(" + C + ",\"PRIVATE\")", "=SUMIFS(" + M + "," + C + ",\"PRIVATE\")"],
    ["Trees to be removed", "=COUNTIF(" + D + ",\"Y\")", "=SUMIFS(" + M + "," + D + ",\"Y\")"],
    ["  of which municipal", "=COUNTIFS(" + D + ",\"Y\"," + C + ",\"PUBLIC\")", "=SUMIFS(" + M + "," + D + ",\"Y\"," + C + ",\"PUBLIC\")"],
    ["  of which private", "=COUNTIFS(" + D + ",\"Y\"," + C + ",\"PRIVATE\")", "=SUMIFS(" + M + "," + D + ",\"Y\"," + C + ",\"PRIVATE\")"]
  ];
  sh.getRange(12, 1, 1, 3).setValues([S[0]]).setFontWeight("bold");
  sh.getRange(13, 1, S.length - 1, 1).setValues(S.slice(1).map(function (x) { return [x[0]]; }));
  sh.getRange(13, 2, S.length - 1, 2).setFormulas(S.slice(1).map(function (x) { return [x[1], x[2]]; }));
  sh.getRange(13, 3, S.length - 1, 1).setNumberFormat(money);
  sh.getRange(12, 1, S.length, 3).setBorder(true, true, true, true, true, true);

  sh.getRange(1, 1, Math.max(last, 19), nc).setFontFamily(REPORT_FONT_);
  sh.setColumnWidth(1, 300);
  VAL_COLS_.forEach(function (c, i) { if (i > 0) sh.setColumnWidth(i + 1, c[1]); });
  sh.setFrozenRows(top);
  if (sh.getMaxColumns() > nc) sh.deleteColumns(nc + 1, sh.getMaxColumns() - nc);
  if (sh.getMaxRows() > Math.max(last, 19)) sh.deleteRows(Math.max(last, 19) + 1, sh.getMaxRows() - Math.max(last, 19));
  return sh;
}

function reportTableBlob_(data, tag) {
  const rows = reportOrder_(data);
  if (!rows.length) return null;
  const crs = data.crs || null;
  const howTo = coordHowTo_(crs);
  const name = "TreeInventory_ReportTable_" + (tag || "export");
  const tmp = SpreadsheetApp.create(name);
  try {
    const sh = tmp.getActiveSheet();
    sh.setName("REPORT TABLE");
    /* v170 — Chris: "Column O and P relate to TPP PAGE. Perhaps this should be left
       out if exported before the plan has been finalized, or at least updated if the
       sheet is exported after the plan has been created." TPP Page is stamped on each
       tree when the document is assembled (stampSheetNos, in the app), so a table
       exported before that has nothing true to put there. Until a tree carries a
       sheet number, both columns are left off; once the plan is built they come back,
       TPP Page filled in. (v175: the yellow Page column was dropped at his request.) */
    const RC = reportColsFor_(data.cols, rows);
    const hasPlan = RC.length === REPORT_COLS_.length;
    const bannerCols = hasPlan ? REPORT_BANNER_COLS_ : RC.length - 2;
    const pageCol = 0;                       // v175: no yellow Page column any more
    const nc = RC.length, nr = rows.length;

    /* ---- the values ---- */
    const body = rows.map(function (r, i) {
      return RC.map(function (c) {
        if (!c[1]) return "";                                  // filled in by hand later
        if (c[1] === "TREE_NO") {
          /* A tree recorded before TREE_NO existed has none. It still needs a
             number in the table, and it must be the SAME number the photographs
             are captioned with — so it falls back to its position in this order,
             exactly as the app's own Schedule A does. */
          const n = parseInt(cellOf_(data.cols, r, "TREE_NO"), 10);
          return (n > 0) ? n : (i + 1);
        }
        /* A TREE BEING REMOVED CANNOT HAVE "NO CONSTRUCTION IMPACT ANTICIPATED".
           "None" is what a new tree is created with, so ten of Chris's twelve
           removals printed "Remove for excavation of sanitary sewar" beside
           "None" — the row contradicting itself on a drawing set going to a
           municipality. A real assessment is never overwritten; only the untouched
           default and a blank are. The same convention the long term impact column
           has always used, where a removal prints a dash. */
        if (c[1] === "IMPACT_POT") {
          const iv = String(cellOf_(data.cols, r, "IMPACT_POT") || "").trim();
          if (isRemovalRowGs_(data.cols, r) && /^(|none|none anticipated|n\/a|na|nil)$/i.test(iv))
            return "Removed";
          return iv;
        }
        /* v174: a shrub reads as a name in the client's table — "Honeysuckle sp. (shrub)" —
           while the record keeps the SHRUB prefix the app uses to know it is one. */
        if (c[1] === "SPECIES") {
          const sp = String(cellOf_(data.cols, r, "SPECIES") || "");
          const m = /^\s*(shrub|hedge)\s+(.+)$/i.exec(sp);
          if (m) { let n = m[2].trim(); n = n.charAt(0).toUpperCase() + n.slice(1); if (/\bsp$/i.test(n)) n += "."; return n + " (" + m[1].toLowerCase() + ")"; }
          return sp;
        }
        if (c[1] === "TPZ_M") {
          /* A shrub has no protection zone and the table says so with a dash. A
             blank reads as "not done yet" and gets queried; a dash says somebody
             looked. This is the convention in Chris's own table. */
          if (isShrubGs_(cellOf_(data.cols, r, "SPECIES"))) return "-";
        }
        const v = cellOf_(data.cols, r, c[1]);
        return (v === null || v === undefined) ? "" : v;
      });
    });

    sh.getRange(2, 1, 1, nc).setValues([RC.map(function (c) { return c[0]; })]);
    sh.getRange(3, 1, nr, nc).setValues(body);

    /* ---- the banner ---- */
    sh.getRange(1, 1, 1, bannerCols).merge()
      .setValue("TREE INVENTORY")
      .setBackground(REPORT_BLACK_).setFontColor(REPORT_WHITE_)
      .setFontSize(30).setFontWeight("bold")
      .setHorizontalAlignment("center").setVerticalAlignment("middle").setWrap(true);
    if (pageCol) sh.getRange(1, pageCol).setBackground(REPORT_YELLOW_);

    /* THE COORDINATE SYSTEM, WRITTEN ON THE FILE, over the two columns it describes.
       Two numbers headed X and Y say nothing about what they are: the first real
       report table went out in degrees, looked exactly like one that had gone out in
       metres, and nothing on it told them apart. The banner says which frame, the
       note on the headings says what to do with it. */
    const L = crsLabelGs_(crs);
    const iX = RC.map(function (c) { return c[0]; }).indexOf("X") + 1;
    if (iX > 0) {
      sh.getRange(1, iX, 1, 2).merge()
        .setValue(L.label + (L.epsg ? "  ·  " + L.epsg : ""))
        .setBackground(L.utm17nad83 ? "#d9ead3" : "#fce5cd")
        .setFontSize(11).setFontWeight("bold")
        .setHorizontalAlignment("center").setVerticalAlignment("middle").setWrap(true)
        .setNote(howTo);
      sh.getRange(2, iX).setNote(howTo);
      sh.getRange(2, iX + 1).setNote(howTo);
    }

    /* ---- headings and body ---- */
    const head = sh.getRange(2, 1, 1, nc);
    head.setFontSize(16).setFontWeight("bold")
        .setHorizontalAlignment("center").setVerticalAlignment("middle").setWrap(true);
    if (pageCol) sh.getRange(2, pageCol).setBackground(REPORT_YELLOW_);

    const all = sh.getRange(3, 1, nr, nc);
    all.setFontSize(16).setHorizontalAlignment("center").setVerticalAlignment("middle").setWrap(true);
    /* The two coordinate columns are a point smaller, as in his file — an easting
       is eleven characters and at 16 pt it wraps. */
    sh.getRange(3, nc - 1, nr, 2).setFontSize(12);

    sh.getRange(1, 1, nr + 2, nc).setFontFamily(REPORT_FONT_)
      .setBorder(true, true, true, true, true, true);

    RC.forEach(function (c, i) {
      sh.setColumnWidth(i + 1, c[2]);
      if (c[3]) sh.getRange(3, i + 1, nr, 1).setNumberFormat(c[3]);
    });
    sh.setRowHeight(1, 40);
    sh.setRowHeight(2, 42);

    /* Notes is the one column read as prose rather than scanned, so it is left
       aligned — a paragraph centred in a 700 px column is unreadable. */
    const iNotes = RC.map(function (c) { return c[0]; }).indexOf("Notes") + 1;
    sh.getRange(2, iNotes, nr + 1, 1).setHorizontalAlignment("left");

    /* AND IN PLAIN SIGHT, TWO ROWS BELOW THE TABLE. A cell note is easy to miss and
       does not print; this is the copy that survives being printed, pasted into the
       report, or opened by somebody who has never seen this file before. Two rows of
       clear air so it cannot be read as another tree. */
    const footRow = nr + 4;
    sh.getRange(footRow, 1, 1, nc).merge()
      .setValue(howTo)
      .setFontSize(10).setFontWeight("normal").setFontFamily(REPORT_FONT_)
      .setHorizontalAlignment("left").setVerticalAlignment("top").setWrap(true)
      .setBackground("#f3f3f3");
    sh.setRowHeight(footRow, 20 * (howTo.split("\n").length + 1));

    /* AND HOW THE TREE VALUE COLUMN WAS WORKED OUT, in its own block under that one.
       A money column in a submitted report that does not say how it was arrived at
       is a column the reviewer has to ask about, and the answer then lives in an
       email rather than on the file. Its own block rather than appended to the
       coordinate note, because they are answers to different questions and a reader
       skimming for one should not have to read the other. */
    /* Read fresh rather than passed in: the value column was appended upstream from
       the same Settings sheet, so the note and the column cannot come from different
       parameter sets. */
    const valNote = apprNoteGs_(apprSettings_());
    const valRow = footRow + 2;
    sh.getRange(valRow, 1, 1, nc).merge()
      .setValue(valNote)
      .setFontSize(10).setFontWeight("normal").setFontFamily(REPORT_FONT_)
      .setHorizontalAlignment("left").setVerticalAlignment("top").setWrap(true)
      .setBackground("#f3f3f3");
    sh.setRowHeight(valRow, 20 * (valNote.split("\n").length + 1));

    if (sh.getMaxColumns() > nc) sh.deleteColumns(nc + 1, sh.getMaxColumns() - nc);
    if (sh.getMaxRows() > valRow) sh.deleteRows(valRow + 1, sh.getMaxRows() - valRow);

    /* ---- one worksheet per category of work, after the report table ---- */
    const cats = rows.map(function (r) { return planCatsGs_(data.cols, r); });
    PLAN_SHEETS_.forEach(function (ps) {
      const mine = rows.filter(function (r, i) { return cats[i].indexOf(ps[0]) >= 0; });
      if (!mine.length) return;                 // an empty list reads as "not done"
      writePlanSheet_(tmp, ps[1], ps[2], data.cols, rows, mine);
    });
    /* ---- and what has to be planted back, under the Town's procedure ---- */
    const removals = rows.filter(function (r, i) { return cats[i].indexOf("removal") >= 0; });
    if (removals.length) writeReplacementSheet_(tmp, data.cols, removals);
    /* ---- and how every figure in the Tree Value column was reached (v170) ---- */
    writeValuationSheet_(tmp, data.cols, rows, cats);

    SpreadsheetApp.flush();
    const url = "https://docs.google.com/spreadsheets/d/" + tmp.getId() + "/export?format=xlsx";
    return UrlFetchApp.fetch(url, { headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() } })
             .getBlob().setName(name + ".xlsx");
  } finally {
    try { DriveApp.getFileById(tmp.getId()).setTrashed(true); } catch (e) {}
  }
}

function workbookBlob_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const url = "https://docs.google.com/spreadsheets/d/" + ss.getId() + "/export?format=xlsx";
  return UrlFetchApp.fetch(url, { headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() } })
    .getBlob().setName(ss.getName() + ".xlsx");
}

/* A CSV of the TREES tab, so the data is usable without opening Excel.

   IT READS THE SHEET THROUGH treeRowsFor_ RATHER THAN DIRECTLY, so it carries the
   same filled-in TPZ, crown and height as the Excel beside it in the same download.
   It used to do its own read and its own filtering, which is how it came to disagree
   with the workbook it ships with — and a CSV and an Excel of the same trees that do
   not match is worse than either problem alone. */
function treesCsvBlob_(project, cruiser) {
  const only = String(project || "").trim().toLowerCase();
  const who  = String(cruiser || "").trim().toLowerCase();
  const data = treeRowsFor_(project, cruiser);
  const vals = [data.cols].concat(data.rows);
  const csv = vals.map(row => row.map(v => {
    let s = (v instanceof Date)
      ? Utilities.formatDate(v, Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm:ss")
      : String(v == null ? "" : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(",")).join("\n");
  const nm = [only ? String(project) : "", who ? String(cruiser) : ""].filter(String).join("_")
               .replace(/[^A-Za-z0-9]+/g, "_");
  return Utilities.newBlob(csv, "text/csv", nm ? ("TREES_" + nm + ".csv") : "TREES.csv");
}

// Photos are zipped in size-bounded batches — a single 6,000-photo zip would blow
// both the blob ceiling and the 6-minute execution limit.
function zipPhotos_(stamp, keep, tag) {
  const folder = photoFolder_();
  const out = exportFolder_();
  const files = folder.getFiles();
  const zips = [];
  let batch = [], bytes = 0, part = 1, total = 0;

  const flush = () => {
    if (!batch.length) return;
    const name = "StreetTreePhotos_" + (tag || "all") + "_" + stamp +
                 (part > 1 || bytes >= ZIP_MAX_BYTES ? "_part" + part : "") + ".zip";
    const z = out.createFile(Utilities.zip(batch, name));
    try { z.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (_) {}
    zips.push({ name: name, url: z.getUrl(), count: batch.length, mb: Math.round(bytes / 1048576 * 10) / 10 });
    batch = []; bytes = 0; part++;
  };

  while (files.hasNext()) {
    const f = files.next();
    if (keep && !keep[f.getName()]) continue;
    const sz = f.getSize();
    if (bytes + sz > ZIP_MAX_BYTES && batch.length) flush();
    batch.push(f.getBlob());
    bytes += sz; total++;
  }
  flush();
  return { zips: zips, total: total };
}

// Emails the workbook (attached — it is small) plus Drive links to the photo zips
// (linked — email attachments cap at 25 MB).
function buildAndSendPackage_(toEmail, withPhotos, project, cruiser) {
  const to = String(toEmail || NOTIFY_EMAIL || "").trim();
  if (!to) return { ok: false, error: "no email address" };
  const proj = String(project || "").trim();
  const cru  = String(cruiser || "").trim();
  const tag  = ([proj || "AllProjects", cru].filter(String).join("_") || "AllTrees")
                 .replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");

  try { rebuildSummary(proj || undefined); } catch (_) {}

  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd_HHmm");
  const data = treeRowsFor_(proj, cru);

  // Everything a GIS handover needs, in one email.
  // Filtered when a scope was given, the full workbook only when it was not.
  /* THE REPORT TABLE FIRST, because it is the one most people open. The workbook
     behind it is the database — every column the Sheet holds — and the two are not
     versions of each other: one is what you analyse, the other is what goes in the
     document. */
  const attachments = [];
  /* The Sheet's own copy of the coordinate instructions, refreshed now so it states
     what these exports actually came out in. */
  try { rebuildCoordSheet_(); } catch (e) {}
  const dupNo = duplicateTreeNos_(data);
  const rpt = reportTableBlob_(data, tag);
  if (rpt) attachments.push(rpt);
  /* v164: the whole workbook only to someone who may see all of it. */
  attachments.push((proj || cru || (ACC_ && !ACC_.owner)) ? filteredWorkbookBlob_(data, tag) : workbookBlob_());
  attachments.push(treesCsvBlob_(proj, cru));
  const shp = shapefileBlobs_(data, tag);
  if (shp) attachments.push(Utilities.zip(shp, zipName_("StreetTrees", tag, data.crs, stamp)));   // v175/v176

  /* THE PROTECTION ZONES AND THE CANOPY, DRAWN. Both radii were already in the
     point layer, but as numbers a technician had to buffer by hand once per job,
     getting the units right each time. A drawn zone can be intersected with a
     grading limit or a building envelope, which is the whole point of having one. */
  const tpzShp = bufferShapeBlobs_(data, tag, "tpz");
  if (tpzShp) attachments.push(Utilities.zip(tpzShp, zipName_("TPZ", tag, data.crs, stamp)));
  const canShp = bufferShapeBlobs_(data, tag, "canopy");
  if (canShp) attachments.push(Utilities.zip(canShp, zipName_("Canopy", tag, data.crs, stamp)));

  attachments.push(geojsonBlob_(data, tag));
  attachments.push(attachTableBlob_(data, tag));
  attachments.push(visitsCsvBlob_(data, tag, stamp));

  /* THE FENCES AND THE PLANTINGS GO IN THE PACKAGE TOO, as their own GeoJSON and
     their own shapefiles. They used to travel only inside the FULL workbook, as the
     Fences and Plantings tabs — and not even that on a scoped package, which builds a
     throwaway sheet of filtered trees and nothing else. So the commonest case, a
     handover for one job, sent the trees and quietly left the tree protection fence
     and the proposed plantings behind. */
  const featGj = featGeoJsonBlob_(proj, tag);
  if (featGj) attachments.push(featGj);
  const featShp = featShapefileBlobs_(proj, tag, data.crs);
  if (featShp) attachments.push(Utilities.zip(featShp, zipName_("ProtectionWorks", tag, data.crs, stamp)));

  let photoNote = "Photos were not included in this run.";
  let zips = [];
  if (withPhotos !== false) {
    const p = zipPhotos_(stamp, photoNamesFor_(data), tag);
    zips = p.zips;
    photoNote = p.total
      ? p.total + " photos, zipped into " + zips.length + ' file(s) in the Drive folder "' + EXPORT_FOLDER + '":\n\n' +
        zips.map(function (z) { return "  " + z.name + "  (" + z.count + " photos, " + z.mb + " MB)\n  " + z.url; }).join("\n\n")
      : "No photos are attached to these trees.";
  }

  const scope = [proj ? "Project: " + proj : "All projects",
                 cru  ? "Recorded by: " + cru : ""].filter(String).join("\n");
  const body = [
    "Street tree inventory export — " + stamp, "", scope, "",
    data.rows.length + " trees.", "",
    "Attached:",
    /* TWO EXCEL FILES, AND THEY ARE NOT VERSIONS OF EACH OTHER. Naming them apart
       here is the whole point: the difference between them was a real question once
       they both arrived in the same email with nothing to tell them apart. */
    dupNo.pairs
      ? "  !! " + dupNo.trees + " trees share a tree number with another tree (" + dupNo.pairs +
        " numbers\n     used twice or more: " + dupNo.examples.join(", ") +
        (dupNo.pairs > dupNo.examples.length ? ", …" : "") + ").\n" +
        "     The report table cannot be submitted like this — the tag, the photograph\n" +
        "     caption and the table row stop agreeing. Renumber the project before\n" +
        "     issuing it.\n"
      : "",
    rpt ? "  · REPORT TABLE (.xlsx) — the Arborist Report's inventory table, in\n" +
          "    report order, under their report names, formatted for the document.\n" +
          "    Sorted by tree number. TPP Page appears once the plan has been assembled\n" +
          "    (the plan sheet each tree is on); before that it is left off. A\n" +
          "    VALUATION worksheet shows how every tree value\n" +
          "    was worked out, with the totals the report quotes."
        : "  · no report table could be built for this selection",
    (proj || cru) ? "  · ALL DATA (.xlsx) — every column the Sheet holds, in Sheet order, this\n" +
                    "    selection only. This is the database, not the report table: it has\n" +
                    "    around sixty columns rather than eighteen, keeps the field names\n" +
                    "    (DBH, TPZ_M, CROWN_RAD) rather than the report's wording, and is\n" +
                    "    unformatted, because it is meant for a GIS or a spreadsheet to work on."
                  : "  · ALL DATA — the full workbook (.xlsx), every tab and every column.\n" +
                    "    This is the database, not the report table.",
    "  · the same data again as CSV, for anything that will not read .xlsx",
    "  · a point shapefile of the trees (.zip), in " +
      (data.crs && data.crs.kind === "tm" ? (data.crs.name || "the project's own projection")
                                          : "longitude and latitude on WGS84"),
    tpzShp ? "  · the TREE PROTECTION ZONES as polygons (.zip), each a circle at that\n" +
             "    tree's own TPZ_M radius, with its area. Trees with no protection zone -\n" +
             "    shrubs, and anything with no DBH to derive one from - are not in it."
           : "  · no tree protection zones could be drawn for this selection",
    canShp ? "  · the CANOPY as polygons (.zip), each a circle at that tree's crown\n" +
             "    radius, with its area and the basis the radius came from"
           : "  · no canopy could be drawn for this selection",
    "  · the same trees as GeoJSON, which keeps true nulls and full-length text",
    "  · an attachment match table for the ArcGIS Add Attachments tool",
    "  · VISITS (.csv) — every inspection and piece of work done on these trees, one row\n" +
    "    per visit; joins to the trees by TREE_ID. Each tree also carries VISITS,\n" +
    "    LAST_INSP, LAST_WORK and LAST_WK_DT.",
    "",
    "COORDINATES: the X and Y columns are in " +
      crsLabelGs_(data.crs).label +
      (crsLabelGs_(data.crs).epsg ? " (" + crsLabelGs_(data.crs).epsg + ")" : "") + ".",
    (crsLabelGs_(data.crs).utm17nad83
      ? "  Add them in ArcGIS Pro with Coordinate System = NAD 1983 UTM Zone 17N and you are done."
      : "  They are NOT NAD83 UTM 17N. The report table spells out how to bring them in and\n" +
        "  reproject them — see the grey block under the last row, and the note on the X heading.\n" +
        "  The Sheet's \"Read me — coordinates\" tab says the same thing for every project."),
    (featGj || featShp)
      ? "  · the tree protection works and proposed plantings, as GeoJSON and as\n" +
        "    shapefiles, a layer each: the protection fence, root-sensitive excavation,\n" +
        "    root zone compaction protection (and any other type drawn); a line drawn\n" +
        "    back to its start is an area, in a polygon layer of the same name ending\n" +
        "    _areas; plantings are points"
      : "  · no fences or plantings recorded for this selection", "",
    photoNote, "",
    "Photo file names match the PHOTOS column, and PHOTO_LINKS holds the Drive link",
    "for each tree.", "", "— Street Tree Inventory"
  ].join("\n");

  MailApp.sendEmail({ to: to,
    subject: "Street tree export — " + (proj || "all projects") + (cru ? " — " + cru : "") + " — " + stamp,   // v176: shorter
    body: body, attachments: attachments });
  return { ok: true, trees: data.rows.length, zips: zips.length, to: to, project: proj, cruiser: cru };
}

function emailPackageMenu_() {
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt("Email data + photos",
    "Send to which address?\n\nLeave as-is to use " + NOTIFY_EMAIL + ".\n\n" +
    "The workbook and CSV are attached; photos are zipped into Drive and linked.",
    ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const to = (r.getResponseText() || "").trim() || NOTIFY_EMAIL;
  const inUse = projectsInUse_();
  let proj = "";
  if (inUse.length > 1) {
    const pr = ui.prompt("Which project?",
      "Leave blank for ALL projects.\n\n" + inUse.map(p => "  " + p.name + " (" + p.trees + ")").join("\n"),
      ui.ButtonSet.OK_CANCEL);
    if (pr.getSelectedButton() !== ui.Button.OK) return;
    proj = (pr.getResponseText() || "").trim();
  }
  const crew = listUsers_();
  let cru = "";
  if (crew.length > 1) {
    const cr = ui.prompt("Which recorder?",
      "Leave blank for EVERYONE.\n\n" + crew.map(u => "  " + u.name).join("\n"),
      ui.ButtonSet.OK_CANCEL);
    if (cr.getSelectedButton() !== ui.Button.OK) return;
    cru = (cr.getResponseText() || "").trim();
  }
  ui.alert("Building the package — this can take a few minutes with many photos. You will get an email when it is done.");
  const res = buildAndSendPackage_(to, true, proj, cru);
  ui.alert(res.ok ? "Sent to " + res.to + "\n\n" + res.trees + " trees · " + res.zips + " photo zip(s)."
                  : "Failed: " + res.error);
}

function emailDataOnlyMenu_() {
  const res = buildAndSendPackage_(NOTIFY_EMAIL, false, "", "");
  SpreadsheetApp.getUi().alert(res.ok ? "Workbook and CSV sent to " + res.to : "Failed: " + res.error);
}

/* ------------------------------------------------------------------ *
 *  Archiving a project
 *
 *  Deliberately NOT reachable from the phone. The web app is deployed to
 *  "Anyone", so anything wired into doPost is reachable by anyone who learns the
 *  URL — fine for adding a tree, unacceptable for removing a season's work.
 *  These run from the Sheet menu, which requires Google access you control.
 *
 *  Nothing is destroyed: rows move to the Archive tab and photos move to an
 *  archive Drive folder, so a mistaken archive is reversible. The working TREES
 *  tab is genuinely emptied of them — no hidden or flagged rows left behind.
 * ------------------------------------------------------------------ */

function ensureArchiveSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(ARCHIVE_SHEET);
  if (!sh) {
    sh = ss.insertSheet(ARCHIVE_SHEET);
    sh.appendRow(["ArchivedAt", "ArchivedBy", "Reason"].concat(sheetCols_()));
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, sheetCols_().length + 3).setFontWeight("bold");
  }
  return sh;
}

function ensureAuditSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(AUDIT_SHEET);
  if (!sh) {
    sh = ss.insertSheet(AUDIT_SHEET);
    sh.appendRow(["When", "Action", "Project", "Trees", "Photos", "By", "Reason", "Backup"]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 8).setFontWeight("bold");
    sh.setColumnWidth(1, 150); sh.setColumnWidth(3, 180); sh.setColumnWidth(8, 240);
  }
  return sh;
}

function archivePhotoFolder_() {
  const it = DriveApp.getFoldersByName(ARCHIVE_PHOTOS);
  return it.hasNext() ? it.next() : DriveApp.createFolder(ARCHIVE_PHOTOS);
}

// Timestamped copy of the whole workbook, taken before anything moves.
function autoBackup_(tag) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const it = DriveApp.getFoldersByName(BACKUP_FOLDER);
  const folder = it.hasNext() ? it.next() : DriveApp.createFolder(BACKUP_FOLDER);
  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd_HHmm");
  const name = ss.getName() + "_before_" + String(tag).replace(/[^A-Za-z0-9]+/g, "_") + "_" + stamp;
  const f = DriveApp.getFileById(ss.getId()).makeCopy(name, folder);
  return f.getUrl();
}

function archiveProjectMenu_() {
  const ui = SpreadsheetApp.getUi();
  const inUse = projectsInUse_();
  if (!inUse.length) { ui.alert("No trees recorded yet."); return; }

  const pick = ui.prompt("Archive a project",
    "Which project should be moved to the Archive?\n\n" +
    inUse.map(p => "  " + p.name + " (" + p.trees + " trees)").join("\n") +
    "\n\nType the project name exactly.", ui.ButtonSet.OK_CANCEL);
  if (pick.getSelectedButton() !== ui.Button.OK) return;
  const name = (pick.getResponseText() || "").trim();
  if (!name) return;

  const match = inUse.filter(p => p.name.toLowerCase() === name.toLowerCase());
  if (!match.length) { ui.alert('No trees found for a project called "' + name + '".'); return; }
  const count = match[0].trees;

  // Typing the name back is the guard against a mis-tap; OK/Cancel is not enough
  // for something that moves hundreds of records.
  const conf = ui.prompt("Confirm archive",
    count + ' tree(s) in "' + match[0].name + '" will be moved to the Archive tab and\n' +
    'removed from TREES. Their photos move to the "' + ARCHIVE_PHOTOS + '" Drive folder.\n\n' +
    "A full backup of this workbook is taken first, and the archive can be restored.\n\n" +
    "Type the project name again to confirm:", ui.ButtonSet.OK_CANCEL);
  if (conf.getSelectedButton() !== ui.Button.OK) return;
  if ((conf.getResponseText() || "").trim().toLowerCase() !== match[0].name.toLowerCase()) {
    ui.alert("Names did not match — nothing was changed."); return;
  }

  const why = ui.prompt("Reason (optional)", "e.g. delivered to client, test data",
                        ui.ButtonSet.OK_CANCEL);
  const reason = (why.getSelectedButton() === ui.Button.OK) ? (why.getResponseText() || "").trim() : "";

  const res = archiveProject_(match[0].name, reason);
  ui.alert("Archived.\n\n" + res.trees + " trees moved to the Archive tab\n" +
           res.photos + " photos moved to " + ARCHIVE_PHOTOS + "\n\n" +
           "Backup: " + res.backup + "\n\nUse Tree Tools > Restore a project to bring it back.");
}

function archiveProject_(project, reason, by) {
  const lock = LockService.getScriptLock();
  lock.waitLock(300000);
  try {
    /* v164: the project itself is marked, so it leaves every phone's list even when
       it has no trees, and nothing more can be sent into it until it is restored. */
    paSetStatus_(project, "archived");
    const backup = autoBackup_(project);
    const sh = ensureTreeSheet_();
    const arc = ensureArchiveSheet_();
    const cols = sheetCols_();
    const iP = cols.indexOf("PROJECT"), iPh = cols.indexOf("PHOTOS");
    const want = String(project).trim().toLowerCase();
    const who = by || Session.getActiveUser().getEmail() || "unknown";
    const now = new Date();

    const rows = sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 0), cols.length).getValues();
    const move = [], moveRowNums = [], photoNames = {};
    rows.forEach((r, i) => {
      if (String(r[iP] || "").trim().toLowerCase() !== want) return;
      move.push([now, who, reason || ""].concat(r));
      moveRowNums.push(i + 2);
      String(r[iPh] || "").split(/[;,]/).forEach(x => { const f = x.trim(); if (f) photoNames[f] = 1; });
    });
    if (!move.length) return { trees: 0, photos: 0, backup: backup };

    // Copy to the archive first, so a failure cannot lose data.
    arc.getRange(arc.getLastRow() + 1, 1, move.length, move[0].length).setValues(move);
    SpreadsheetApp.flush();

    // Then genuinely remove them from the working tab, bottom up so row numbers hold.
    for (let k = moveRowNums.length - 1; k >= 0; k--) sh.deleteRow(moveRowNums[k]);

    const photos = movePhotosToArchive_(photoNames);
    cleanPhotoIndex_(photoNames);

    ensureAuditSheet_().appendRow([now, "Archive project", project, move.length, photos, who, reason || "", backup]);
    try { refreshProjectCounts_(); refreshUserCounts_(); rebuildSummary(); } catch (_) {}
    return { trees: move.length, photos: photos, backup: backup };
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

// Photos move rather than delete — the archive folder keeps them recoverable.
function movePhotosToArchive_(nameMap) {
  const from = photoFolder_(), to = archivePhotoFolder_();
  let n = 0;
  Object.keys(nameMap).forEach(fn => {
    const it = from.getFilesByName(fn);
    while (it.hasNext()) {
      const f = it.next();
      try { f.moveTo(to); n++; } catch (_) {}
    }
  });
  return n;
}

// Keeps the Photos index tab in step with what is actually in the working folder.
function cleanPhotoIndex_(nameMap) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PHOTOS_INDEX);
  if (!sh || sh.getLastRow() < 2) return 0;
  const names = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
  let n = 0;
  for (let r = names.length - 1; r >= 0; r--) {
    if (nameMap[String(names[r][0]).trim()]) { sh.deleteRow(r + 2); n++; }
  }
  return n;
}

function restoreProjectMenu_() {
  const ui = SpreadsheetApp.getUi();
  const arc = ensureArchiveSheet_();
  if (arc.getLastRow() < 2) { ui.alert("The Archive is empty."); return; }

  const cols = sheetCols_();
  const iP = cols.indexOf("PROJECT") + 3;
  const rows = arc.getRange(2, 1, arc.getLastRow() - 1, cols.length + 3).getValues();
  const counts = {};
  rows.forEach(r => { const p = String(r[iP] || "").trim() || "(unassigned)"; counts[p] = (counts[p] || 0) + 1; });

  const r = ui.prompt("Restore a project",
    "Archived projects:\n\n" + Object.keys(counts).map(k => "  " + k + " (" + counts[k] + ")").join("\n") +
    "\n\nType the project name to move it back into TREES.", ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const name = (r.getResponseText() || "").trim();
  if (!name || !Object.keys(counts).some(k => k.toLowerCase() === name.toLowerCase())) { ui.alert("No archived trees for that project."); return; }

  const res = restoreProject_(name, Session.getActiveUser().getEmail() || "unknown");
  ui.alert(res.trees ? "Restored " + res.trees + " trees and " + res.photos + " photos to the working sheet."
                     : "Nothing to restore.");
}

/* v164: the restore itself, for the menu above and for the owner's phone. */
function restoreProject_(name, by) {
  const lock = LockService.getScriptLock();
  lock.waitLock(300000);
  try {
    const cols = sheetCols_();
    const arc = ensureArchiveSheet_();
    const iP = cols.indexOf("PROJECT") + 3;
    const rows = arc.getLastRow() > 1 ? arc.getRange(2, 1, arc.getLastRow() - 1, cols.length + 3).getValues() : [];
    const sh = ensureTreeSheet_();
    const back = [], rowNums = [], photoNames = {};
    const iPh = cols.indexOf("PHOTOS") + 3;
    rows.forEach((row, i) => {
      if (String(row[iP] || "").trim().toLowerCase() !== String(name).trim().toLowerCase()) return;
      back.push(row.slice(3));
      rowNums.push(i + 2);
      String(row[iPh] || "").split(/[;,]/).forEach(x => { const f = x.trim(); if (f) photoNames[f] = 1; });
    });
    paSetStatus_(name, "");
    if (!back.length) return { trees: 0, photos: 0 };

    sh.getRange(sh.getLastRow() + 1, 1, back.length, back[0].length).setValues(back);
    SpreadsheetApp.flush();
    for (let k = rowNums.length - 1; k >= 0; k--) arc.deleteRow(rowNums[k]);

    // photos back to the working folder
    let np = 0;
    try {
      const from = archivePhotoFolder_(), to = photoFolder_();
      Object.keys(photoNames).forEach(fn => {
        const it = from.getFilesByName(fn);
        while (it.hasNext()) { try { it.next().moveTo(to); np++; } catch (_) {} }
      });
    } catch (_) {}

    ensureAuditSheet_().appendRow([new Date(), "Restore project", name, back.length, np, by || "unknown", "", ""]);
    try { rebuildPhotoLinks(); refreshProjectCounts_(); rebuildSummary(); } catch (_) {}
    return { trees: back.length, photos: np };
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

/* ------------------------------------------------------------------ *
 *  GET — the app pulls the species list and existing trees from here
 * ------------------------------------------------------------------ */

function doGet(e) {
  const p = (e && e.parameter) || {};
  const cb = p.callback || "";   // JSONP: ContentService 302-redirects, which breaks a CORS fetch
  const out = o => cb ? jsonp_(cb, o) : json_(o);
  try {
    /* The gate. Refusals go out through jsonpRefused_, which also calls the app's
       one refusal hook so a stale login shows the keypad instead of twenty tools each
       saying "could not reach the Sheet". */
    const gate = authGate_(p.action, p.token);
    if (!gate.ok) return cb ? jsonpRefused_(cb, gate.body) : json_(gate.body);
    /* v164: which projects this person may see. null = no limits (login off, or a
       Sheet menu). Every reader below consults ACC_. */
    PA_SNAP_ = null; PA_TP_ = null; PA_DIRTY_ = false;
    ACC_ = accessFor_(gate.user);
    const r164 = paGet_(p, gate);
    if (r164) return out(r164);
    if (p.action === "authstatus") return out({ ok: true, required: authRequired_(), build: GS_BUILD });
    if (p.action === "login")      return out(authLogin_(p.name, p.pin, p.device, p.app));
    if (p.action === "authcheck")  return out({ ok: true, required: authRequired_(),
                                                 name: gate.user ? gate.user.name : "", build: GS_BUILD,
                                                 role: gate.user ? gate.user.role || "" : "",
                                                 access: paSummary_(gate.user) });
    if (p.action === "logout")     return out(authLogout_(p.old || p.token));
    if (p.action === "species") return out({ ok: true, species: listSpecies_(),
                                             itree: itreeMap_(), botanical: botanicalMap_() });
    if (p.action === "history") return out({ ok: true, history: historyFor_(p.tree || "") });
    if (p.action === "historyall") return out({ ok: true, history: historyAll_(p.project || "") });
    if (p.action === "users")   return out({ ok: true, users: paUsersFeed_(listUsers_()) });
    if (p.action === "projects") return out({ ok: true, projects: listProjects_().filter(x => paCan_(x.name)),
                                              inUse: projectsInUse_().filter(x => paCan_(x.name === "(unassigned)" ? "" : x.name)) });
    if (p.action === "domains")  return out({ ok: true, domains: listDomains_() });

    /* Tools the app runs itself, one batch per request — see the note above
       tidyPending_ for why they are not single long calls. */
    if (p.action === "tidystatus") {
      const st = tidyPending_(p.project, p.cruiser);
      return out({ ok: true, pending: st.todo.length, edits: st.edits || 0, hasKey: !!geminiKey_(),
                   model: geminiModel_(), noRawCol: !!st.noRawCol });
    }
    /* v164: maintenance that edits trees runs on one project this person can see;
       across every project only for the owner. */
    if (/^(tidybatch|fixaddr|recalc|reitree|tidystatus|reportstatus|reportbatch)$/.test(p.action || "") && !paScopeOk_(p.project))
      return out({ ok: false, error: "project", project: String(p.project || "") });
    if (p.action === "tidybatch")  return out(tidyOneBatch_(p.project, p.cruiser));
    /* v167: report style for the job, a batch at a time; and ✨ for one comment. */
    if (p.action === "reportstatus") { const rs = reportRows_(p.project, p.cruiser);
      return out({ ok: true, count: rs.todo.length, hasKey: !!geminiKey_(), model: geminiModel_() }); }
    if (p.action === "reportbatch") return out(reportOneBatch_(p.project, p.cruiser, p.after));
    if (p.action === "improvecomment") return out(improveComment_(p.text, p.style));
    if (p.action === "fixaddr")    return out(addressOneBatch_(p.limit, p.project, p.cruiser));
    if (p.action === "recalc")     return out(recalcDerived_(p.project, p.cruiser));
    if (p.action === "bundle") {
      if (String(p.project || "").trim() && !paCan_(p.project)) return out({ ok: false, error: "project", project: String(p.project) });
      return out(bundleForApp_(p.project, p.cruiser));
    }
    if (p.action === "photo") {
      if (!paPhotoOk_(p.name)) return out({ ok: false, error: "project" });
      return out(photoData_(p.name, { thumb: p.thumb === "1", max: p.max }));
    }
    if (p.action === "photocheck") {
      if (p.name && !paPhotoOk_(p.name)) return out({ ok: false, error: "project" });
      return out(photoCheck_(p.name, { count: p.count === "1" }));
    }
    if (p.action === "version")    return out({ ok: true, build: GS_BUILD });
    if (p.action === "kitget")     return out(paCan_(p.project) ? kitGet_(p.project) : { ok: true, rev: 0, kit: "" });
    if (p.action === "idmarks")    return out(idMarks_());
    if (p.action === "detaillist") return out(detailList_());
    if (p.action === "detailget")  return out(detailGet_(p.id));
    if (p.action === "layerlist")  return out(layerList_());
    if (p.action === "layerget")   return out(layerGet_(p.id));
    if (p.action === "notelist")   return out(noteList_(p.project));
    if (p.action === "risklist")   return out(riskList_(p.project));
    if (p.action === "featlist")   return out(featList_(p.project));
    if (p.action === "pflist")     return out(paCan_(p.project) ? pfList_(p.project) : { ok: true, project: String(p.project || ""), items: [] });
    if (p.action === "pfget")      return out(paPfOk_(p.id) ? pfGet_(p.id) : { ok: false, error: "project" });
    if (p.action === "maillayers") return out(collectEmailedLayers_(p.rescan === "1"));

    /* Set-up and maintenance the crew can run. All of these only fill blanks or
       rebuild derived tabs — nothing here can lose data, which is the line between
       what the app may do and what stays in the Sheet. */
    if (p.action === "filltaxon")  return out(fillTaxonomy_());
    if (p.action === "fillitree")  return out(fillITreeCodes_());
    if (p.action === "reitree")    return out(reapplyITree_(p.project, p.cruiser));
    if (p.action === "rebuild") {
      try { rebuildSummary(p.project || undefined); } catch (e) {}
      try { refreshProjectCounts_(); refreshUserCounts_(); } catch (e) {}
      try { rebuildPhotoLinks(); } catch (e) {}
      return out({ ok: true });
    }
    if (p.action === "backup") {
      if (ACC_ && !ACC_.owner) return out({ ok: false, error: "owner" });
      try { return out({ ok: true, url: autoBackup_("app") }); }
      catch (e) { return out({ ok: false, error: String(e).slice(0, 160) }); }
    }

    if (p.action === "receipt")    return out(syncReceipts_(p.r));
    if (p.action === "photohave")  return out(photoHave_(p.names));

    // Just the TREE_IDs. The app posts in no-cors mode and cannot read the reply, so
    // this is the only way it can prove a tree really landed rather than assuming it.
    if (p.action === "ids") {
      const sh = ensureTreeSheet_();
      if (sh.getLastRow() < 2) return out({ ok: true, ids: [], deleted: deletedIds_({}) });
      const cols = sheetCols_(), iP = cols.indexOf("PROJECT");
      const only = String(p.project || "").trim().toLowerCase();
      const rows = sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues();
      const ids = rows.filter(r => !only || (iP >= 0 && String(r[iP] || "").trim().toLowerCase() === only))
                      .filter(r => paCan_(iP >= 0 ? r[iP] : ""))
                      .map(r => String(r[0] || "").trim()).filter(Boolean);
      const live = {};
      rows.forEach(r => { live[String(r[0] || "").trim()] = 1; });
      return out({ ok: true, ids: ids, count: ids.length, deleted: deletedIds_(live) });
    }

    // filename -> Drive URL, read straight from the Photos index (no Drive calls, so
    // this stays fast). Sent as pairs rather than an object to keep the payload small.
    if (p.action === "photolinks") {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const sh = ss.getSheetByName(PHOTOS_INDEX);
      if (!sh || sh.getLastRow() < 2) return out({ ok: true, links: [] });
      const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues();
      const links = [];
      const tp = ACC_ && !ACC_.owner ? paTreeProjects_() : null;
      vals.forEach(r => {
        const fn = String(r[0] || "").trim(), url = String(r[6] || "").trim();
        if (tp && !paCan_(tp[String(r[1] || "").trim()] !== undefined ? tp[String(r[1] || "").trim()] : null)) return;
        if (fn && url) links.push([fn, url]);
      });
      return out({ ok: true, links: links, count: links.length });
    }

    if (p.action === "trees") {
      const sh = ensureTreeSheet_();
      if (sh.getLastRow() < 2) return out({ ok: true, trees: [] });
      const cols = sheetCols_();
      const iP = cols.indexOf("PROJECT");
      const only = String(p.project || "").trim().toLowerCase();
      let vals = sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues();
      if (only && iP >= 0) vals = vals.filter(v => String(v[iP] || "").trim().toLowerCase() === only);
      vals = vals.filter(v => paCan_(iP >= 0 ? v[iP] : ""));
      const trees = vals.map(v => {
        const o = {};
        cols.forEach((c, i) => {
          if (c === "SubmittedAt") return;
          let x = v[i];
          if (x instanceof Date) x = Utilities.formatDate(x, Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm:ss");
          o[c] = x === null || x === undefined ? "" : x;
        });
        return o;
      });
      return out({ ok: true, trees: trees, count: trees.length });
    }

    if (p.action === "stats") {
      const sh = ensureTreeSheet_();
      if (ACC_ && !ACC_.owner) {
        const tp = paTreeProjects_();
        return out({ ok: true, count: Object.keys(tp).filter(k => paCan_(tp[k])).length });
      }
      return out({ ok: true, count: Math.max(sh.getLastRow() - 1, 0) });
    }

    /* THE FALL-THROUGH, and the app reads it. An action this deployment has never
       heard of lands here, so a reply carrying `service` rather than the thing that
       was asked for MEANS THE DEPLOYMENT IS BEHIND — which is exactly how the app
       now tells a missing photograph apart from a stale Code.gs. Do not remove
       `service`, and keep `build` here so the version shows even on this path. */
    return out({ ok: true, service: "street-tree-inventory", build: GS_BUILD,
                 unknownAction: String(p.action || ""),
                 actions: ["species", "users", "projects", "domains", "trees", "ids", "receipt", "photohave",
                           "photolinks", "photo", "photocheck", "version", "stats",
                           "bundle", "idmarks", "layerlist", "layerget", "pflist", "pfget",
                           "detaillist", "detailget"] });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

/* ------------------------------------------------------------------ *
 *  Housekeeping
 * ------------------------------------------------------------------ */

function notify_(d, updated) {
  if (!NOTIFY_EMAIL) return;
  const subj = (updated ? "Tree updated: " : "Tree recorded: ") + (d.TREE_ID || "");
  const body = [
    "Tree: " + (d.TREE_ID || ""),
    "Species: " + (d.SPECIES || ""),
    "DBH: " + (d.DBH || "") + " cm, stems: " + (d.STEMS || ""),
    "Health: " + (d.HEALTH || ""),
    "Address: " + (d.ADDRESS || ""),
    "Position: " + (d.LAT || "") + ", " + (d.LON || ""),
    "Cruiser: " + (d.CRUISER || ""),
    "Comments: " + (d.COMMENTS || "")
  ].join("\n");
  MailApp.sendEmail(NOTIFY_EMAIL, subj, body);
}

function backupSheetMenu_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const it = DriveApp.getFoldersByName(BACKUP_FOLDER);
  const folder = it.hasNext() ? it.next() : DriveApp.createFolder(BACKUP_FOLDER);
  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd_HHmm");
  DriveApp.getFileById(ss.getId()).makeCopy(ss.getName() + "_" + stamp, folder);
  SpreadsheetApp.getUi().alert("Backup saved to Drive folder: " + BACKUP_FOLDER);
}

function authorizeSetup_() {
  ensureTreeSheet_(); ensureSpeciesSheet_(); ensureUsersSheet_(); ensureProjectsSheet_();
  ensureDomainsSheet_(); ensureInspectSheet_(); photoFolder_(); exportFolder_();
  ensureArchiveSheet_(); ensureAuditSheet_(); archivePhotoFolder_();
  try { Maps.newGeocoder().reverseGeocode(43.9, -79.45); } catch (_) {}
  MailApp.getRemainingDailyQuota();
  SpreadsheetApp.getUi().alert("Permissions granted. Now run: Tree Tools -> Seed species list.");
}

function testEmail() {
  MailApp.sendEmail(NOTIFY_EMAIL, "Street tree inventory — test", "Backend is wired up correctly.");
  SpreadsheetApp.getUi().alert("Test email sent to " + NOTIFY_EMAIL);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// JSONP wrapper. Only the callback name is interpolated, and it is restricted to a
// JS identifier so a crafted URL cannot inject script.
function jsonp_(cb, obj) {
  const safe = String(cb).replace(/[^A-Za-z0-9_$]/g, "");
  return ContentService.createTextOutput(safe + "(" + JSON.stringify(obj) + ");")
    .setMimeType(ContentService.MimeType.JAVASCRIPT);
}

/* ------------------------------------------------------------------ *
 *  Seed species list — 605 common names (Aurora Tree Inventory)
 *  Curly apostrophes normalised to ASCII; three near-duplicate pairs collapsed.
 * ------------------------------------------------------------------ */

const SPECIES_SEED = [
  "Accolade Elm", "Alberta Spruce", "Alder sp.", "Alexandrina Magnolia", "Algonquin Pillar Swiss Stone Pine",
  "Almond Leaf Willow", "American Basswood", "American Beech", "American Chestnut Chinese Hybrid",
  "American Elderberry", "American Elm", "American Elm 'Princeton'", "American Hazelnut", "American Hornbeam",
  "American Linden", "American Plum", "American Sycamore", "American Wild Plum", "Americana Willow",
  "Amur Corktree", "Amur Honeysuckle", "Amur Maple", "Apple sp.", "Aristocrat Ornamental Pear",
  "Armstrong Red Maple", "Arnold Sentinel Austrian Pine", "Arroyo Willow", "Ash sp.",
  "Aurea American Elderberry", "Austrian Pine", "Autumn Blaze Freeman Maple", "Autumn Blaze Maple",
  "Autumn Blaze Norway Maple", "Autumn Fantasy Freeman Maple", "Baby's Breath Spirea", "Balkan Maple",
  "Balsam Fir", "Balsam Poplar", "Barberry", "Basswood", "Beaked Hazelnut", "Beauty Bush", "Beech sp.",
  "Belgian Red Willow", "Betty Saucer Magnolia", "Bigtooth Maple", "Bing Cherry", "Birch",
  "Bitternut Hickory", "Black Alder", "Black Ash", "Black Cedar", "Black Cherry", "Black Chokecherry",
  "Black Gum", "Black Lace Elderberry", "Black Locust", "Black Locust Purple Robe", "Black Maple",
  "Black Mulberry", "Black Pussy Willow", "Black Spruce", "Black Walnut", "Blackice Plum", "Blue Ash",
  "Blue Beech", "Blue Spruce", "Blue Spruce, var \"hoopsii\"", "Bottlebrush Buckeye", "Bowhall Maple",
  "Bowhall Red Maple", "Bradford Ornamental Pear", "Bradford Pear", "Brandywine Crabapple",
  "Brandywine Maple", "Brandywine Red Maple", "Briotti Red Horse Chestnut", "Buckthorn", "Buffalo Berry",
  "Bur Oak", "Bur Oak - Foundation Tree", "Bur Oak Stump Carving", "Burgundy Crabapple", "Butterfly Magnolia",
  "Butternut", "Butternut Hickory", "Canada Plum", "Capital Ornamental Pear", "Cardinal Red Mountain Ash",
  "Cardinal Royal Mountain Ash", "Carpathian Walnut", "Caspian Honey Locust", "Celebration Maple",
  "Chantecleer Pear", "Chanticleer Pear", "Cherry Birch", "Cherry Plum", "Cherry sp.",
  "Chess-apple Whitebeam", "Chinese Catalpa", "Chinese Elm", "Chinese Mountain Ash", "Chinese Paper Birch",
  "Chinese Pear", "Chinese Wingnut", "Chinkapin Oak", "Chinquapin Oak", "Choke Cherry",
  "Cinquefoil Crabapple", "Cockspur Hawthorn", "Columnar Crabapple", "Columnar Dark Leaved Beech",
  "Columnar Elm", "Columnar English Oak", "Columnar Norway Maple", "Columnar Ornamental Pear",
  "Columnar Regal Prince Oak", "Columnar Tulip Tree", "Columnar White Cedar", "Columnar White Oak",
  "Common Buttonbush", "Common Lilac", "Common Witch Hazel", "Concolor Fir", "Copper Beech",
  "Copper Curls Lilac", "Coral Bark Willow", "Corkscrew Mulberry", "Corkscrew Willow",
  "Cornelian Cherry Dogwood", "Corylus Santiam", "Cotoneaster", "Crabapple", "Crimean Linden",
  "Crimson Cloud Hawthorn", "Crimson King Norway Maple", "Crimson Sunset Maple", "Cucumber Magnolia",
  "Cucumber Tree", "Cully Birch", "Cut-leaf Crabapple", "Dappled Dawn Lilac", "Dappled Willow",
  "Dark Crabapple", "Dark Leaved Willow", "Dasyados Willow", "David's Maple", "Dawn Redwood", "Dawyck Beech",
  "Dawyck Copper Beech", "Dawyck Golden Beech", "Dawyck Purple Beech", "Dawyck Purple Columnar Beech",
  "Dicks Green Willow", "Dieckii Maple", "Dogwood", "Dolgo Crabapple", "Dolgo Flowering Crabapple",
  "Donald Wyman Crabapple", "Douglas Fir", "Drummond Red Maple", "Dwarf Apple - Frostbite",
  "Dwarf European Pear - Magness", "Dwarf Honeysuckle", "Dwarf Mnt Ash", "Dwarf Mountain Ash",
  "Dwarf Purple Willow", "Eastern Cottonwood", "Eastern Hemlock", "Eastern Red Cedar", "Eastern Redbud",
  "Eastern Wahoo Euonymus", "Eastern White Cedar", "Echtermeyer Weeping Crabapple",
  "Edwin Hillier Scotts Pine", "Elderberry", "Elizabeth Magnolia", "Elm sp.", "Emerald Queen Norway Maple",
  "Emerald Sunshine Elm", "Emerald White Cedar", "Encore Magnolia", "English Elm", "English Oak",
  "English Privet", "English Walnut", "English White Oak", "Erman Birch", "Eskimo Sunset Sycamore Maple",
  "Euchlora Linden", "Euonymous Standard", "Euonymus", "Euonymus Hamiltonianus", "Euonymus Sarcoxie",
  "European Beech", "European Bird Cherry", "European Black Alder", "European Buckthorn",
  "European Juneberry", "European Larch", "European Linden", "European Mountain Ash", "European Nettle Tree",
  "European Pear - Rescue", "European Plum - Bluebyrd", "European Spindle Tree", "Euyonomous",
  "Fairview Maple", "Fastigiata White Pine", "Fat Albert Blue Spruce", "Fern Leaf Beech", "Field Maple",
  "Fir sp.", "Flame Amur Maple", "Flax Mill Majesty Sugar Maple", "Flowering Ash",
  "Flowering Centurian Crabapple", "Forrest's Rowan Mountain Ash", "Forrest's Mountain Ash", "Frages Catalpa",
  "Fraser Fir", "Freeman Maple", "Freeman Red Maple", "Freeman's Maple", "Fringe Tree", "Frontier Elm",
  "Fruit Tree - Apple Or Cherry", "Galaxy Magnolia", "Geneva Hazelnut", "Giant Pussy Willow",
  "Ginkgo 'Maidenhair Tree'", "Ginkgo Magyar", "Glenleven Linden", "Globe Cedar", "Globe Maple",
  "Globe Norway Maple", "Golden Weeping Willow", "Golden Western Cedar", "Golden Willow", "Goldenchain",
  "Goldrush Dawn Redwood", "Gray Birch", "Green Ash", "Green Cutleaf Beech", "Green Mountain Sugar Maple",
  "Green Vase Zelkova", "Grimo Select Butternut", "Grow Low Fragrant Sumac", "Hackberry", "Hagensis Willow",
  "Hamilton's Spindle Tree", "Hardy Rubber Tree", "Harlequin Maple", "Harlequin Norway Maple",
  "Harvest Gold Crabapple", "Hawthorn sp.", "Hawthorns", "Hazelnut", "Hedge Maple", "Hick's Yew",
  "Hill's Yew", "Himalayan Birch", "Homestead Elm", "Honey Locust", "Honey Sweet Pear", "Hoopsi Blue Spruce",
  "Hoopsii Blue Spruce", "Hopa Crabapple", "Hoptree, Water Ash", "Horse Chestnut", "Horse Chestnut Ruby Red",
  "Hutchinsons Yellow Willow", "Hybrid Poplar", "Hydrangea", "Improved Bechtel Crabapple",
  "Indian Magic Crabapple", "Indian Summer Crabapple", "Irette Purple Willow", "Ironwood",
  "Iroquois Butternut", "Issho Japanese Walnut", "Ivory Pillar Japanese Lilac", "Ivory Silk Japanese Lilac",
  "Jack Pine", "Jacquemontii Birch", "Jacquemontii White Birch", "Japanee Zelkova", "Japanese Catalpa",
  "Japanese Cherry", "Japanese Fantail Willow", "Japanese Larch", "Japanese Lilac", "Japanese Maple",
  "Japanese Mountain Ash", "Japanese Pagoda Tree", "Japanese Tree Lilac", "Japanese Whitespire Birch",
  "Japanese Zelkova", "Juniper", "Karpick Red Maple", "Katsura", "Kentucky Coffeeetree",
  "Klems Bechtel Crabapple", "Kobushi Magnolia", "Korean Mountain Ash", "Korean Spruce",
  "Kwanzan Japanese Cherry", "Lancelot Crabapple", "Large-leaved Linden", "Largetooth Aspen", "Laurel Willow",
  "Lenne Saucer Magnolia", "Leonard Messel Magnolia", "Liberty Elm", "Lilac", "Lilac (pink Flowered)",
  "Linden", "Littleleaf Linden", "Lombardy Poplar", "London Plane Tree", "Louisa Crabapple",
  "Madonna Crabapple", "Magnolia", "Makamic Flowering Crabapple", "Makamik Crabapple",
  "Makamik Flowering Crabapple", "Mancherian Cherry", "Manchurian Catalpa", "Manchurian Cherry",
  "Manitoba Maple", "Maple sp.", "Mckaky Willow", "Middledorp White Birch", "Ming Cherry",
  "Minuet Preston Lilac", "Miyabeana Willow", "Moerheim Blue Spruce", "Morden Golden Glow Elderberry",
  "Mount Baker Lilac", "Mountain Ash", "Mt Fiji Japanese Cherry", "Mugo Pine", "Mulberry", "Multiflora Rose",
  "Multiplex Pear", "Nanking Cherry", "Nannyberry", "Newport Flowering Plum", "Niedz Crabapple",
  "Northern Catalpa", "Northern Catalpa Globe", "Northwood Red Maple", "Norway Maple", "Norway Maple Globe",
  "Norway Maple Superform", "Norway Spruce", "Oak Scarlet", "Oakleaf Mountain Ash", "Ohio Buckeye",
  "Olive Tree Shrub", "Olivers Lime Linden", "Oregon Ash", "Oriental Spruce", "Ornamental Cherry Plum",
  "Ornamental Pear", "Osage Orange", "Pacific Sunset Maple", "Panicled Hydrangea", "Paper Birch",
  "Paperbark Maple", "Pattern Perfect Tatarian Maple", "Paw Paw", "Pear", "Pin Cherry", "Pin Oak",
  "Pink Spires Crabapple", "Plum", "Plum x Sweet Cherry - Nadia", "Poplar sp.", "Prairiefire Crabapple",
  "Preston Lilac", "Prickly Leaf Willow", "Princeton Gold Maple", "Profusion Crabapple", "Prospector Elm",
  "Pumpkin Ash", "Purple Gem Crabapple", "Purple Leaf Cherry", "Purple Leaf Plum", "Purple Mayday Cherry",
  "Purple Sand Cherry", "Purple Sandleaf Cherry", "Purple Willow", "Purple-leaf Sandcherry",
  "Purpleblow Maple", "Pussy Willow", "Pyramidal English Oak", "Pyramidal Swedish Aspen",
  "Pyramidal Tulip Tree", "Pyramidal White Pine", "Radiant Crabapple", "Rainbow Crabapple",
  "Rancho Sargent Cherry", "Rare Crabapple", "Red Barron Crabapple", "Red Bud",
  "Red Cascade European Spindle Tree", "Red Cedar", "Red Crack Willow", "Red Jade Apple",
  "Red Jade Crabapple", "Red Jade Weeping Crabapple", "Red Maple", "Red Maple Bowhal", "Red Maple Slessinger",
  "Red Oak", "Red Obelisk Beech", "Red Obelisk Crabapple", "Red Obilisk Crabapple", "Red Osier Dogwood",
  "Red Pine", "Red Robin Mountain Ash", "Red Splendor Crabapple", "Red Stem Willow", "Red Sunset Clump Maple",
  "Red Sunset Maple", "Red Tamarix", "Redgold Nectarine", "Rhododendron", "River Birch", "Robinson Crabapple",
  "Rock Elm", "Rocky Mountain Maple", "Rose Of Sharon", "Rough Leaved Dogwood", "Rowan Mountain Ash",
  "Royal Beauty Weeping Crabapple", "Royal Crabapple", "Royal Frost Birch", "Royal Frost Weeping Birch",
  "Royal Knights Blue Spruce", "Royal Raindrop Crabapple", "Royal Red Maple", "Royal Star White Magnolia",
  "Royalty Crabapple", "Royalty Preston Lilac", "Rubber Hardy Tree", "Ruby Red Horse Chestnut",
  "Russian Mountain Ash", "Russian Olive", "Russian Olive Tree", "Sakhalin Corktree", "Sandow Dwarf Apple",
  "Sassafras", "Scarlet Oak", "Schubert Cherry", "Schubert Chokecherry", "Schwedler Norway Maple",
  "Scots Pine", "Select Willow", "Sentinel Pine", "Serbian Spruce", "Serviceberry", "Seven-son Flower",
  "Shagbark Hickory", "Shiloh Splash Rivers Birch", "Shingle Oak", "Showy Mountain Ash", "Shubert Cherry",
  "Siberian Columnar Crabapple", "Siberian Crabapple", "Siberian Elm", "Siberian Peashrub",
  "Siebold Euonymos", "Siebold Viburnum", "Sieboldianu Euonymus", "Siebold's Crabapple", "Silver Basswood",
  "Silver Birch", "Silver Cascade Pear", "Silver Maple", "Silver Ornamental Pear", "Singleseed Hawthorn",
  "Sir Lancelot Crabapple", "Skinner American Hazelnut", "Slender Willow", "Slippery Elm", "Slippery Red Elm",
  "Smith Willow", "Smoke Tree", "Snowdrift Crabapple", "Snowdrift Crabapple Clump", "Snowflake Crabapple",
  "Snowmound Spirea", "Southern Catalpa", "Spicebush", "Spindle Tree", "Splitleaf Sumac",
  "Spring Flowering Serviceberry", "Spring Flurry Serviceberry", "Spring Snow White Crabapple", "Spruce sp.",
  "Sterling Silver Linden", "Streamco Willow", "Striped Maple", "Sugar Hackberry",
  "Sugar Hackberry, Sugarberry", "Sugar Maple", "Sugarberry", "Sugartyme Crabapple", "Sumac",
  "Sumac Leafed Lilac", "Sun Valley Red Maple", "Sunburst Honey Locust", "Susan Magnolia", "Swamp Rose",
  "Swamp White Oak", "Swamp Willow", "Swedish Columnar Aspen", "Sweet Cherry", "Sweet Cherry - Black Gold",
  "Sweet Cherry - Ebony Pearl", "Sweet Gum", "Sweet Sixteen Apple", "Sycamore", "Sycamore Maple", "Tamarack",
  "Tartarian Maple", "Tatarian Honeysuckle", "Tatarian Maple", "Thorlow Weeping Willow",
  "Thornless Honey Locust", "Thorny Blue Russian Olive", "Thorny Honey Locust", "Thunderchild Crabapple",
  "Tree Of Heaven", "Trembling Aspen", "Tricolour Beech", "Tulip Tree", "Turkestan Maple", "Turkish Filbert",
  "Turkish Hazel", "Twisted Willow", "Umbrella Magnolia", "Uzbekistan Prunus", "Variegated Beech",
  "Variegated River Birch", "Variegated Weigela", "Venus Hybrid Dogwood", "Viburnum sp.", "Viburum sp.",
  "Villosa Lilac", "Wada's Memory Magnolia", "Waterlily Magnolia", "Weeping Beech", "Weeping Crabapple",
  "Weeping Elm", "Weeping Golden Willow", "Weeping Larch", "Weeping Mulberry", "Weeping Nootka Cypress",
  "Weeping Norway Spruce", "Weeping Purple Beech", "Weeping Red Jewel Crabapple",
  "Weeping Siberian Crabapple", "Weeping Siberian Peashrub", "Weeping White Mulberry", "Weeping Willow",
  "Western Red Cedar", "Westwood Korean Sun Pear", "White Angel Crabapple", "White Ash", "White Birch",
  "White Cedar", "White Elderberry", "White Elm", "White Fir", "White Mulberry", "White Oak", "White Pine",
  "White Poplar", "White Spruce", "White Starlike Magnolia", "White Willow", "Wild Plum", "Willow Leaf Pear",
  "Willow Shrub", "Willow sp.", "Willow-leafed Pear", "Winged Euonymus", "Winterberry Euonymus",
  "Witch-hazel", "Wolf Lilac", "Wonder White Willow", "Wonderblue French Blue Hybrid Lilac", "Yellow Birch",
  "Yellow Bird Magnolia", "Yellow Buckeye", "Yellow Paint Maple", "Yellow Stem Flame Willow", "Yellowwood",
  "Yew", "Yunnan Crabapple", "Zelkova", "Zig Zag Mulberry"
];

/* ================================================================== *
 *  DUPLICATE TREES — the same tree in the Sheet twice, under two ids
 * ================================================================== *

   THIS IS NOT the same fault as auditTrees() finds. That one looks for the same
   TREE_ID appearing twice, which upsertBatch_ makes impossible: it keys on TREE_ID,
   so a repeated id overwrites rather than appends.

   The fault this finds is the one that actually happened. A second install starts
   its id counter at 1 with an empty local store. If its Showing filter is on another
   project, "Load trees from Sheet" fetches nothing and it learns nothing about the
   seven hundred trees already in the Sheet — so it numbers from 1 and every tree it
   creates arrives as a NEW row. One physical tree, two ids, two rows, and nothing on
   this side can tell that from two trees that happen to be close together.

   So position is the only evidence, and position alone is not proof: trees really do
   stand a metre apart along a frontage. Nothing is therefore merged without being
   shown first. Two steps, always:

     1. "Find duplicate trees by position"  writes the Duplicates tab and stops.
     2. "Merge the duplicates listed"       does what the tab says, after a backup.

   The tab is editable between the two. Change a KEEP to DROP, or a DROP to IGNORE,
   and step 2 honours it. That is deliberate: the recommendation is a starting point
   from a script that has never seen the site.
*/

var DUP_SHEET = "Duplicates";
/* HALF A METRE, and that default is the whole safety argument.

   A duplicate made by importing the same source data twice sits at the SAME
   coordinates — centimetres apart, not metres. Real street trees stand three to
   eight metres apart. So a small tolerance separates the two cases cleanly, and a
   large one does not: at two metres this tool would happily merge a row of maples
   along a frontage into a single tree, which is data loss dressed up as tidying.

   Anyone who needs a wider net can type one, and the groups it finds then get
   looked at rather than trusted. */
var DUP_DEFAULT_M = 0.5;
var DUP_MAX_GROUP = 3;          // more than this in one spot is a row of trees

/* Metres between two points. Flat earth, which at any distance this tool cares
   about is accurate to well under a centimetre. */
function metresBetween_(la1, lo1, la2, lo2) {
  var mLat = 111320;
  var mLon = 111320 * Math.cos((la1 + la2) / 2 * Math.PI / 180);
  var dy = (la1 - la2) * mLat, dx = (lo1 - lo2) * mLon;
  return Math.sqrt(dx * dx + dy * dy);
}

function photoCount_(v) {
  return String(v || "").split(";").map(function (x) { return x.trim(); })
                        .filter(function (x) { return x; }).length;
}

/* How much tree-protection work a row is carrying. A row somebody has filled in on
   site is worth more than one that arrived from an import, and this is what says so. */
var DUP_TPP_FIELDS = ["TREE_NO", "TAG_NO", "LOCATION", "PROP_ACT", "LT_IMPACT",
                      "PROGNOSIS", "IMPACT_POT", "REC_ACT", "TPZ_M", "DBH", "HEALTH",
                      "COMMENTS", "RECOTREA", "RISK"];
function filledCount_(cols, row) {
  var n = 0;
  DUP_TPP_FIELDS.forEach(function (k) {
    if (String(cellOf_(cols, row, k) || "").trim()) n++;
  });
  return n;
}

function dupDate_(cols, row) {
  var v = cellOf_(cols, row, "SubmittedAt") || cellOf_(cols, row, "DATE") || "";
  var t = new Date(v).getTime();
  return isFinite(t) ? t : 0;
}

/* Which row of a group to keep.

   PHOTOGRAPHS WIN FIRST, and that order is not arbitrary. Photographs are filed on
   Drive under the tree's id and the Photos tab is keyed on it, so keeping the row
   without the photographs orphans them from the tree they are of. Everything else in
   a row can be merged across; that link cannot. */
function pickKeeper_(cols, group) {
  var best = null, bestKey = null;
  group.forEach(function (g) {
    var key = [photoCount_(cellOf_(cols, g.row, "PHOTOS")) > 0 ? 1 : 0,
               filledCount_(cols, g.row),
               String(cellOf_(cols, g.row, "SOURCE") || "").toLowerCase() === "import" ? 0 : 1,
               dupDate_(cols, g.row)];
    if (!bestKey || key[0] > bestKey[0] ||
       (key[0] === bestKey[0] && key[1] > bestKey[1]) ||
       (key[0] === bestKey[0] && key[1] === bestKey[1] && key[2] > bestKey[2]) ||
       (key[0] === bestKey[0] && key[1] === bestKey[1] && key[2] === bestKey[2] && key[3] > bestKey[3])) {
      best = g; bestKey = key;
    }
  });
  return best;
}

/* Two rows are only a candidate pair when they could be the same tree. Different
   projects are never merged - a tree in one job is not a tree in another, however
   close the coordinates. A clear species disagreement is not merged either; it is
   listed for a person to look at, because "Red Oak" beside "Sugar Maple" at the same
   spot is either two trees or a recording error, and a script cannot tell which. */
function sameSpecies_(a, b) {
  a = String(a || "").trim().toLowerCase();
  b = String(b || "").trim().toLowerCase();
  if (!a || !b) return true;                 // a blank agrees with anything
  return a === b;
}

function findDuplicatesMenu_() {
  var ui = SpreadsheetApp.getUi();
  var sh = ensureTreeSheet_();
  if (sh.getLastRow() < 2) { ui.alert("No trees yet."); return; }

  var r = ui.prompt("Find duplicate trees by position",
    "Trees closer together than this are treated as possibly the same tree.\n\n" +
    "0.5 m is the right answer almost always. A duplicate made by importing the same\n" +
    "data twice sits at the SAME coordinates, while real street trees stand three to\n" +
    "eight metres apart - so a small number separates the two cleanly.\n\n" +
    "Go above about 2 m only to catch a copy placed by hand with the crosshair, and\n" +
    "then read every group before merging: at that distance this will also group\n" +
    "trees that are genuinely side by side.\n\n" +
    "Metres:", ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var tol = parseFloat(r.getResponseText());
  if (!isFinite(tol) || tol <= 0) tol = DUP_DEFAULT_M;

  var cols = sheetCols_();
  var n = sh.getLastRow() - 1;
  var vals = sh.getRange(2, 1, n, cols.length).getValues();

  var pts = [];
  vals.forEach(function (row, k) {
    var la = parseFloat(cellOf_(cols, row, "LAT")), lo = parseFloat(cellOf_(cols, row, "LON"));
    if (!isFinite(la) || !isFinite(lo)) return;      // no position, no opinion
    pts.push({ sheetRow: k + 2, row: row, la: la, lo: lo,
               proj: String(cellOf_(cols, row, "PROJECT") || "").trim() });
  });

  /* Sorted by latitude so each tree only has to look at its neighbours rather than
     at every other tree. Seven hundred compared pairwise is half a million
     comparisons; the window keeps it to a few thousand. */
  pts.sort(function (a, b) { return a.la - b.la; });
  var dLat = tol / 111320 * 1.05;

  /* GROUPS CHAIN. If A is near B and B is near C then all three are one group, even
     where A and C are further apart than the tolerance.

     This matters more than it sounds. Grouping each tree with whatever happened to
     be near it, and then moving on, breaks a ROW of trees into pairs — and a pair
     is what this tool merges. A row of maples four metres apart, examined at a six
     metre tolerance, came out as three tidy pairs and would have deleted three
     living trees. Chained, the whole row is one cluster of six, which is far too
     many for duplication to explain, and it is held back for a person instead.

     Duplicates chain into a pair, or a triple where an import ran twice. Real trees
     in a line chain into the line. That difference is the whole safeguard. */
  var near = [];
  for (var a2 = 0; a2 < pts.length; a2++) near.push([]);
  for (var i = 0; i < pts.length; i++) {
    for (var j = i + 1; j < pts.length && (pts[j].la - pts[i].la) <= dLat; j++) {
      if (pts[j].proj !== pts[i].proj) continue;        // never across jobs
      if (metresBetween_(pts[i].la, pts[i].lo, pts[j].la, pts[j].lo) <= tol) {
        near[i].push(j); near[j].push(i);
      }
    }
  }

  var seen = {}, groups = [];
  for (var k = 0; k < pts.length; k++) {
    if (seen[k] || !near[k].length) continue;
    var queue = [k], grp = [];
    seen[k] = 1;
    while (queue.length) {
      var cur = queue.shift();
      grp.push(pts[cur]);
      near[cur].forEach(function (nx) { if (!seen[nx]) { seen[nx] = 1; queue.push(nx); } });
    }
    if (grp.length > 1) groups.push(grp);
  }

  if (!groups.length) {
    ui.alert("No duplicates found",
      "Nothing within " + tol + " m of another tree in the same project.\n\n" +
      "If you are sure there are duplicates, try a larger distance - a tree placed " +
      "by crosshair on a desktop can sit several metres from where it was recorded " +
      "in the field.", ui.ButtonSet.OK);
    return;
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var out = ss.getSheetByName(DUP_SHEET);
  if (out) out.clear(); else out = ss.insertSheet(DUP_SHEET);

  var head = ["Group", "Action", "Row", "TREE_ID", "Project", "Species", "DBH",
              "Tree #", "Photos", "Fields filled", "Source", "Recorded", "Apart (m)", "Why"];
  out.appendRow(head);
  out.setFrozenRows(1);
  out.getRange(1, 1, 1, head.length).setFontWeight("bold");

  var body = [], flagged = 0, pairs = 0;
  groups.forEach(function (grp, gi) {
    var keep = pickKeeper_(cols, grp);
    var mixed = grp.some(function (g) {
      return !sameSpecies_(cellOf_(cols, g.row, "SPECIES"), cellOf_(cols, keep.row, "SPECIES"));
    });
    /* FOUR OR MORE TREES IN ONE SPOT IS A ROW OF TREES, not four copies of one.
       Duplication makes pairs, or triples where an import ran twice. A cluster
       bigger than that is the tolerance reaching across real trees, and merging it
       would delete living trees from the inventory. */
    var crowd = grp.length > DUP_MAX_GROUP;
    var hold = mixed || crowd;
    if (hold) flagged++; else pairs++;
    grp.forEach(function (g) {
      var isKeep = (g === keep);
      var why = crowd ? grp.length + " trees in the same place - that is a row, not a duplicate"
              : mixed ? "different species here - check before merging"
              : isKeep ? (photoCount_(cellOf_(cols, g.row, "PHOTOS")) ? "has the photographs"
                                                                     : "most complete record")
              : "";
      body.push([
        gi + 1,
        hold ? "IGNORE" : (isKeep ? "KEEP" : "DROP"),
        g.sheetRow,
        String(cellOf_(cols, g.row, "TREE_ID") || ""),
        g.proj,
        String(cellOf_(cols, g.row, "SPECIES") || ""),
        cellOf_(cols, g.row, "DBH"),
        cellOf_(cols, g.row, "TREE_NO"),
        photoCount_(cellOf_(cols, g.row, "PHOTOS")),
        filledCount_(cols, g.row),
        String(cellOf_(cols, g.row, "SOURCE") || ""),
        cellOf_(cols, g.row, "DATE"),
        isKeep ? 0 : Math.round(metresBetween_(g.la, g.lo, keep.la, keep.lo) * 100) / 100,
        why
      ]);
    });
  });
  out.getRange(2, 1, body.length, head.length).setValues(body);

  /* Colour is the fastest way to read a tab like this on a laptop at the end of a
     day. Green stays, red goes, amber is waiting on a decision. */
  for (var b = 0; b < body.length; b++) {
    var act = body[b][1];
    out.getRange(b + 2, 1, 1, head.length).setBackground(
      act === "KEEP" ? "#e6f4ea" : act === "DROP" ? "#fce8e6" : "#fef7e0");
  }
  for (var c = 1; c <= head.length; c++) out.autoResizeColumn(c);
  ss.setActiveSheet(out);

  ui.alert("Found " + groups.length + " group(s) of trees in the same place",
    groups.length + " group(s) within " + tol + " m.\n\n" +
    pairs + " look like straightforward duplicates.\n" +
    (flagged ? flagged + " are marked IGNORE and need your eye - either the species " +
               "disagree, or there are more trees in one spot than duplication explains.\n" : "") +
    "\nNOTHING HAS CHANGED YET. Read the Duplicates tab. Every row says KEEP, DROP or " +
    "IGNORE, and you can change any of them:\n\n" +
    "   KEEP    this row stays and collects anything the others have\n" +
    "   DROP    this row is merged into the KEEP row, then archived\n" +
    "   IGNORE  leave this row alone\n\n" +
    "Then run Tree Tools > Merge the duplicates listed.", ui.ButtonSet.OK);
}

/* Step two. Reads the Duplicates tab as it now stands - including anything changed
   by hand - and carries it out. A dropped row is never simply deleted: whatever it
   holds that the keeper does not is copied across first, and the row itself goes to
   the Deleted tab, which is what "Restore deleted trees" reads. */
function applyDuplicatesMenu_() {
  var ui = SpreadsheetApp.getUi();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var out = ss.getSheetByName(DUP_SHEET);
  if (!out || out.getLastRow() < 2) {
    ui.alert("Nothing to merge", "Run Tree Tools > Find duplicate trees by position first.",
             ui.ButtonSet.OK);
    return;
  }

  var plan = out.getRange(2, 1, out.getLastRow() - 1, 14).getValues();
  var byGroup = {};
  plan.forEach(function (p) {
    var g = String(p[0]), act = String(p[1] || "").trim().toUpperCase();
    if (!byGroup[g]) byGroup[g] = { keep: null, drop: [] };
    if (act === "KEEP") byGroup[g].keep = String(p[3] || "").trim();
    else if (act === "DROP") byGroup[g].drop.push(String(p[3] || "").trim());
  });

  var work = [];
  Object.keys(byGroup).forEach(function (g) {
    var e = byGroup[g];
    if (e.keep && e.drop.length) work.push(e);
  });

  if (!work.length) {
    ui.alert("Nothing to merge",
      "No group on the Duplicates tab has both a KEEP row and at least one DROP row.\n\n" +
      "A group marked IGNORE is left alone, which is what that is for.", ui.ButtonSet.OK);
    return;
  }

  var drops = 0;
  work.forEach(function (e) { drops += e.drop.length; });

  var ok = ui.alert("Merge " + drops + " duplicate row(s)?",
    work.length + " group(s) will be merged.\n\n" +
    drops + " row(s) will have anything they hold copied into the tree that is being " +
    "kept, and will then be moved to the Deleted tab. Nothing is erased - " +
    "Tree Tools > Restore deleted trees puts any of them back.\n\n" +
    "A timestamped copy of the whole workbook is taken first.\n\nGo ahead?",
    ui.ButtonSet.YES_NO);
  if (ok !== ui.Button.YES) return;

  var backup = "";
  try { backup = autoBackup_("merge duplicates"); } catch (err) { backup = ""; }

  var lock = LockService.getScriptLock();
  try { lock.waitLock(5 * 60 * 1000); }
  catch (err) { ui.alert("The Sheet is busy", "A sync is running. Try again in a moment.",
                         ui.ButtonSet.OK); return; }

  try {
    var sh = ensureTreeSheet_();
    var cols = sheetCols_();
    var merged = 0, archived = 0, moved = 0, missing = [];

    work.forEach(function (e) {
      var kr = dupIndex_(sh, cols)[e.keep];
      if (!kr) { missing.push(e.keep); return; }
      var keepRow = sh.getRange(kr, 1, 1, cols.length).getValues()[0];
      var changed = false;

      e.drop.forEach(function (id) {
        /* THE INDEX IS REBUILT FOR EVERY DROP, not once for the group.

           Deleting a row moves every row below it up by one. A row number read
           before the previous deletion now points at the tree underneath - so a
           group of three would archive and delete the WRONG tree on its second
           drop, which is the same class of fault this whole tool exists to repair.
           It is cheap: one column read per drop. */
        var dr = dupIndex_(sh, cols)[id];
        if (!dr) { missing.push(id); return; }
        var dropRow = sh.getRange(dr, 1, 1, cols.length).getValues()[0];

        /* Fill the keeper's BLANKS only. A value the keeper already holds is the
           one somebody chose; it is not this tool's place to overwrite it. */
        for (var c = 0; c < cols.length; c++) {
          var name = cols[c];
          if (name === "TREE_ID" || name === "SubmittedAt") continue;
          var have = String(keepRow[c] == null ? "" : keepRow[c]).trim();
          var other = String(dropRow[c] == null ? "" : dropRow[c]).trim();
          if (!have && other) { keepRow[c] = dropRow[c]; changed = true; moved++; }
        }

        /* Photographs are the exception: both rows' photographs belong to the tree,
           so these are joined rather than one replacing the other. */
        ["PHOTOS", "PHOTO_LINKS"].forEach(function (nm) {
          var ci = cols.indexOf(nm);
          if (ci < 0) return;
          var a = String(keepRow[ci] || "").split(";").map(function (x) { return x.trim(); });
          var b = String(dropRow[ci] || "").split(";").map(function (x) { return x.trim(); });
          var all = a.concat(b).filter(function (x) { return x; });
          var seen = {}, uniq = [];
          all.forEach(function (x) { if (!seen[x]) { seen[x] = 1; uniq.push(x); } });
          var joined = uniq.join("; ");
          if (joined !== String(keepRow[ci] || "")) { keepRow[ci] = joined; changed = true; }
        });

        try {
          ensureDeletedSheet_().appendRow(
            [new Date(), "merge duplicates (kept " + e.keep + ")"].concat(dropRow));
        } catch (err) {
          throw new Error("could not archive " + id + " - nothing was deleted: " + err);
        }
        sh.deleteRow(dr);
        archived++;
      });

      // Same reason: the keeper itself may have moved up while its duplicates went.
      var again = dupIndex_(sh, cols)[e.keep];
      if (again) {
        sh.getRange(again, 1, 1, cols.length).setValues([keepRow]);
        try { colourHealth_(sh, again, cols, cellOf_(cols, keepRow, "HEALTH")); } catch (err) {}
      }
      if (changed) merged++;
    });

    try {
      ensureAuditSheet_().appendRow([new Date(), "Merge duplicates", "", archived, 0,
        Session.getActiveUser().getEmail() || "menu",
        merged + " kept rows filled in, " + moved + " values moved", backup]);
    } catch (err) {}

    try { touchSummary_(); refreshProjectCounts_(); refreshUserCounts_(); } catch (err) {}

    ui.alert("Merged",
      archived + " duplicate row(s) archived to the Deleted tab.\n" +
      merged + " kept tree(s) picked up something from them (" + moved + " values).\n" +
      (missing.length ? "\n" + missing.length + " id(s) on the Duplicates tab were not " +
                        "found in TREES and were skipped:\n  " + missing.slice(0, 10).join(", ") +
                        (missing.length > 10 ? " ..." : "") + "\n" : "") +
      (backup ? "\nBackup taken before the merge:\n" + backup : "") +
      "\n\nTHE CREW MUST NOW PULL THE CHANGE DOWN. On each phone: Menu > Sync & the " +
      "Sheet > Load trees from Sheet. A phone that still holds a deleted tree will " +
      "put it back on its next sync.", ui.ButtonSet.OK);
  } finally {
    lock.releaseLock();
  }
}

// TREE_ID to its current row number. Rebuilt after every deletion, deliberately.
function dupIndex_(sh, cols) {
  var map = {};
  if (sh.getLastRow() < 2) return map;
  var ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
  for (var r = 0; r < ids.length; r++) {
    var k = String(ids[r][0]).trim();
    if (k) map[k] = r + 2;
  }
  return map;
}

/* The highest tree number already spoken for, per prefix and device letter, over the
   WHOLE sheet regardless of project. A fresh install asks for this before it can mint
   an id, so it cannot start again at 1 alongside seven hundred trees it has not seen.
   Archived and deleted rows count too: a number that has ever been used is used. */
function idMarks_() {
  var marks = {};
  function scan(sh, idCol) {
    if (!sh || sh.getLastRow() < 2) return;
    var v = sh.getRange(2, idCol, sh.getLastRow() - 1, 1).getValues();
    for (var r = 0; r < v.length; r++) {
      var m = /^([A-Za-z0-9]+)-(\d+)-([A-Za-z0-9])$/.exec(String(v[r][0] || "").trim());
      if (!m) continue;
      var k = m[1].toUpperCase() + "-" + m[3].toUpperCase();
      var n = parseInt(m[2], 10);
      if (isFinite(n) && n > (marks[k] || 0)) marks[k] = n;
    }
  }
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  scan(ss.getSheetByName(SHEET_NAME), 1);
  scan(ss.getSheetByName("Deleted"), 3);     // DeletedAt, DeletedBy, then TREE_ID
  scan(ss.getSheetByName("Archive"), 4);     // ArchivedAt, ArchivedBy, Reason, TREE_ID
  return { ok: true, marks: marks, nos: treeNoMarks_() };
}

/* THE HIGHEST TREE NUMBER EACH PROJECT HAS REACHED, and which numbers are taken.

   THIS IS THE SAME FAULT AS THE DUPLICATE TREE_IDs, on a different column. A phone
   works out the next tree number from the trees IT holds, so a device carrying part
   of a project cannot see the project's real highest number and starts again near 1.
   On Ainley-Richmond Hill that produced two numbering runs over one job: 503 trees
   numbered 1 to 735 and 232 more numbered 2 to 233, 127 numbers used twice.

   The Sheet is the only place that knows the whole project, so it answers. `hi` is
   the highest number in use and `used` lists them all, because filling a gap is
   better than piling on the end when a crew is walking a site in order. */
function treeNoMarks_() {
  var out = {};
  var add = function (p, n) {
    p = String(p || "").trim();
    n = parseInt(n, 10);
    if (!isFinite(n) || n <= 0) return;
    if (!out[p]) out[p] = { hi: 0, used: [] };
    if (n > out[p].hi) out[p].hi = n;
    out[p].used.push(n);
  };
  var scan = function (sh, header) {
    if (!sh || sh.getLastRow() < 2) return;
    var head = (header || sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0])
                 .map(function (x) { return String(x || "").trim(); });
    var iP = head.indexOf("PROJECT"), iN = head.indexOf("TREE_NO");
    if (iP < 0 || iN < 0) return;
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues();
    for (var r = 0; r < v.length; r++) add(v[r][iP], v[r][iN]);
  };
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  scan(ensureTreeSheet_(), sheetCols_());
  /* THE DELETED AND ARCHIVE TABS COUNT TOO. A number freed by deleting a tree is not
     free: the tag may still be nailed to something. Leaving those out would let the
     watermark fall back over a number already in the ground. */
  try { scan(ss.getSheetByName("Deleted")); } catch (e) {}
  try { scan(ss.getSheetByName("Archive")); } catch (e) {}

  Object.keys(out).forEach(function (p) {
    var seen = {}, list = [];
    out[p].used.forEach(function (n) { if (!seen[n]) { seen[n] = 1; list.push(n); } });
    list.sort(function (a, b) { return a - b; });
    out[p].used = list;
  });
  return out;
}

/* ================================================================== *
 *  WHO CAN SIGN IN  (v162)
 *
 *  Username + 4-digit PIN, exchanged ONCE for a long random token; the token rides
 *  on every request after that and the PIN is never sent again. A PIN reset or a
 *  sign-out throws the tokens away, which is how a lost phone is dealt with.
 *
 *  THE PIN IS NEVER STORED. The Users tab holds a salted SHA-256 of it. When a PIN
 *  is made, the plain number is written to the "Hand-out PIN" column so the owner
 *  can read it to the person, and a menu item clears that column afterwards.
 *
 *  LOCKOUT: AUTH_MAX_TRIES wrong PINs lock the username for AUTH_LOCK_MIN minutes.
 *  Without it a 4-digit PIN on a public URL is 10,000 guesses. Every sign-in,
 *  refusal and lockout goes to the Access log tab; ordinary requests do not, or the
 *  tab would be the biggest in the workbook by Friday.
 *
 *  Users tab columns A–F are the ones the app has always kept (Name, Email, Device,
 *  Added, Last seen, Trees). G onward are added here, at the END, so nothing that
 *  reads the first six by position moves.
 * ================================================================== */
const AUTH_COLS = ["PIN hash", "Salt", "Wrong tries", "Locked until", "Active", "Hand-out PIN"];
const AU_HASH = 7, AU_SALT = 8, AU_TRIES = 9, AU_LOCK = 10, AU_ACTIVE = 11, AU_HANDOUT = 12;
const AU_ROLE = 13;     // v164: "owner" sees and manages every project

function authRequired_() {
  try { return (PropertiesService.getScriptProperties().getProperty(AUTH_PROP) || "") === "1"; }
  catch (e) { return false; }
}

/* The gate. {ok:true, user} to proceed, {ok:false, body} to refuse. Open actions
   and an open gate pass straight through, so the cost before the switch is thrown
   is one property read. */
function authGate_(action, token) {
  if (AUTH_OPEN[String(action || "")]) return { ok: true };
  if (!authRequired_()) return { ok: true, user: authUserForToken_(token) };
  const u = authUserForToken_(token);
  if (u) return { ok: true, user: u };
  return { ok: false, body: { ok: false, error: "auth", auth: "required", build: GS_BUILD } };
}

/* A refusal through JSONP. Besides the caller's own callback, it calls ONE fixed,
   well-known hook, so the app learns about a stale login in one place rather than
   in each of its thirty call sites. Nothing from the request is interpolated except
   the callback name, which jsonp_ already restricts to an identifier. */
function jsonpRefused_(cb, body) {
  const safe = String(cb).replace(/[^A-Za-z0-9_$]/g, "");
  const js = "try{if(typeof window!=='undefined'&&window.__stAuthRefused)window.__stAuthRefused(" +
             JSON.stringify(body) + ");}catch(e){}" + safe + "(" + JSON.stringify(body) + ");";
  return ContentService.createTextOutput(js).setMimeType(ContentService.MimeType.JAVASCRIPT);
}

/* ---- the tabs ----------------------------------------------------------- */
function ensureAuthColumns_() {
  const sh = ensureUsersSheet_();
  const have = sh.getLastColumn();
  if (have < AU_HANDOUT) {
    sh.getRange(1, AU_HASH, 1, AUTH_COLS.length).setValues([AUTH_COLS]).setFontWeight("bold");
    sh.setColumnWidth(AU_HASH, 120); sh.setColumnWidth(AU_SALT, 120);
    // Hand-out PINs are text, or "0417" becomes 417. Set once, here, and again on
    // the cell each time a PIN is written (authSetPin_), not on every lookup.
    sh.getRange(2, AU_HANDOUT, Math.max(sh.getMaxRows() - 1, 1), 1).setNumberFormat("@");
  }
  if (String(sh.getRange(1, AU_ROLE).getValue() || "").trim() !== "Role") {
    sh.getRange(1, AU_ROLE).setValue("Role").setFontWeight("bold");
  }
  return sh;
}

function ensureSessionsSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SESSIONS_SHEET);
  if (!sh) {
    sh = ss.insertSheet(SESSIONS_SHEET);
    sh.appendRow(["Token", "Name", "Device", "Signed in", "Last used", "App"]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 6).setFontWeight("bold");
    sh.setColumnWidth(1, 300);
  }
  return sh;
}

function accessLog_(name, event, device, note) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName(ACCESS_LOG);
    if (!sh) {
      sh = ss.insertSheet(ACCESS_LOG);
      sh.appendRow(["When", "Name", "Event", "Device", "Note"]);
      sh.setFrozenRows(1); sh.getRange(1, 1, 1, 5).setFontWeight("bold");
    }
    sh.appendRow([new Date(), String(name || ""), String(event || ""), String(device || ""), String(note || "")]);
  } catch (e) {}
}

/* ---- hashing and tokens ------------------------------------------------- */
function authHash_(pin, salt) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
                                        String(salt) + ":" + String(pin), Utilities.Charset.UTF_8);
  return bytes.map(b => ("0" + ((b + 256) % 256).toString(16)).slice(-2)).join("");
}
function authNewSalt_()  { return Utilities.getUuid().replace(/-/g, ""); }
function authNewToken_() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ""); }
function authNewPin_() {
  /* Four digits, leading zeros allowed, as text. Math.random is fine here: the PIN
     is handed over in person and locked after five guesses. */
  let p = "";
  for (let i = 0; i < AUTH_PIN_LEN; i++) p += String(Math.floor(Math.random() * 10));
  return p;
}

/* ---- the Users tab, as a lookup ------------------------------------------ */
function authUsersRows_() {
  const sh = ensureAuthColumns_();
  if (sh.getLastRow() < 2) return { sh: sh, rows: [] };
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, AU_ROLE).getValues();
  return { sh: sh, rows: rows };
}
function authFindUser_(name) {
  const key = String(name || "").trim().toLowerCase();
  if (!key) return null;
  const u = authUsersRows_();
  for (let r = 0; r < u.rows.length; r++) {
    if (String(u.rows[r][0] || "").trim().toLowerCase() === key) return { sh: u.sh, row: r + 2, vals: u.rows[r] };
  }
  return null;
}
function authIsActive_(vals) {
  const a = String(vals[AU_ACTIVE - 1] || "").trim().toLowerCase();
  return !(a === "no" || a === "n" || a === "false" || a === "0" || a === "off");
}

/* Token → {name, email, device}. Cached for ten minutes so the Sessions tab is not
   read on every photo thumbnail. "Last used" is written at most once an hour per
   token, for the same reason. */
function authUserForToken_(token) {
  const t = String(token || "").trim();
  if (!/^[a-f0-9]{32,80}$/i.test(t)) return null;
  const cache = CacheService.getScriptCache();
  const ck = "au_" + t.slice(0, 40);
  try { const hit = cache.get(ck); if (hit) return JSON.parse(hit); } catch (e) {}
  const sh = ensureSessionsSheet_();
  if (sh.getLastRow() < 2) return null;
  const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues();
  for (let r = 0; r < vals.length; r++) {
    if (String(vals[r][0] || "") !== t) continue;
    const name = String(vals[r][1] || "").trim();
    /* v178: unused for 90 days, it has ended. The row is left for the next sign-in to
       clear; taking it out here could shift the row another request is about to write. */
    const last = new Date(vals[r][4] || vals[r][3] || 0).getTime();
    if (last > 0 && Date.now() - last > AUTH_IDLE_DAYS * 86400000) return null;
    const u = authFindUser_(name);
    if (!u || !authIsActive_(u.vals)) return null;
    const out = { name: u.vals[0], email: String(u.vals[1] || ""), device: String(vals[r][2] || ""),
                  role: paRoleOf_(u.vals) };
    try { cache.put(ck, JSON.stringify(out), 600); } catch (e) {}
    try {
      const lk = "lu_" + t.slice(0, 40);
      if (!cache.get(lk)) { sh.getRange(r + 2, 5).setValue(new Date()); cache.put(lk, "1", 3600); }
    } catch (e) {}
    return out;
  }
  return null;
}

function authForgetTokens_(name) {
  /* Drop every session row for one name (or all of them when name is blank), and
     the cache entries that would otherwise keep them alive for ten minutes. */
  const sh = ensureSessionsSheet_();
  if (sh.getLastRow() < 2) return 0;
  const key = String(name || "").trim().toLowerCase();
  const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
  const cache = CacheService.getScriptCache();
  let n = 0;
  for (let r = vals.length - 1; r >= 0; r--) {
    if (key && String(vals[r][1] || "").trim().toLowerCase() !== key) continue;
    try { cache.remove("au_" + String(vals[r][0]).slice(0, 40)); } catch (e) {}
    sh.deleteRow(r + 2); n++;
  }
  return n;
}

/* ---- sign in / out ------------------------------------------------------- */
/* v178: one attempt at a time. Twenty guesses sent together used to all read "no wrong
   tries yet" and all be answered. */
function authLogin_(name, pin, device, app) {
  const lock = LockService.getScriptLock();
  let held = false;
  try { held = lock.tryLock(25000); } catch (e) {}
  if (!held) return { ok: false, error: "busy", required: authRequired_() };
  try { return authLoginNow_(name, pin, device, app); }
  finally { try { SpreadsheetApp.flush(); } catch (e) {} try { lock.releaseLock(); } catch (e) {} }
}
/* How many locks in a row, per name. A month without one starts the count again. */
function authLocks_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty("AUTH_LOCKS") || "{}") || {}; } catch (e) { return {}; } }
function authLocksSet_(name, n) {
  const all = authLocks_(), k = String(name || "").trim().toLowerCase();
  if (n) all[k] = [n, Date.now()]; else { if (!(k in all)) return; delete all[k]; }
  try { PropertiesService.getScriptProperties().setProperty("AUTH_LOCKS", JSON.stringify(all)); } catch (e) {}
}
function authLoginNow_(name, pin, device, app) {
  const nm = String(name || "").trim(), pn = String(pin || "").trim(), dv = String(device || "").slice(0, 40);
  const refused = { ok: false, error: "refused", required: authRequired_() };
  if (!nm || !/^\d{4,8}$/.test(pn)) { accessLog_(nm, "refused", dv, "no name or pin"); return refused; }
  const u = authFindUser_(nm);
  if (!u) { accessLog_(nm, "refused", dv, "unknown name"); return refused; }
  const v = u.vals;
  if (!authIsActive_(v)) { accessLog_(nm, "refused", dv, "not active"); return { ok: false, error: "inactive" }; }
  const lockUntil = v[AU_LOCK - 1] instanceof Date ? v[AU_LOCK - 1] : (v[AU_LOCK - 1] ? new Date(v[AU_LOCK - 1]) : null);
  if (lockUntil && lockUntil.getTime() > Date.now()) {
    accessLog_(nm, "refused", dv, "locked");
    return { ok: false, error: "locked", until: lockUntil.toISOString(),
             minutes: Math.max(1, Math.ceil((lockUntil.getTime() - Date.now()) / 60000)) };
  }
  const hash = String(v[AU_HASH - 1] || ""), salt = String(v[AU_SALT - 1] || "");
  if (!hash || !salt) { accessLog_(nm, "refused", dv, "no PIN set"); return { ok: false, error: "nopin" }; }
  if (authHash_(pn, salt) !== hash) {
    const tries = (Number(v[AU_TRIES - 1]) || 0) + 1;
    if (tries >= AUTH_MAX_TRIES) {
      const was = authLocks_()[String(v[0]).trim().toLowerCase()];
      const inRow = was && Date.now() - was[1] < 30 * 86400000 ? was[0] : 0;
      const mins = AUTH_LOCK_STEPS[Math.min(inRow, AUTH_LOCK_STEPS.length - 1)];
      authLocksSet_(v[0], inRow + 1);
      const until = new Date(Date.now() + mins * 60000);
      u.sh.getRange(u.row, AU_TRIES, 1, 2).setValues([[0, until]]);
      accessLog_(nm, "locked", dv, AUTH_MAX_TRIES + " wrong PINs, " + mins + " min");
      return { ok: false, error: "locked", until: until.toISOString(), minutes: mins };
    }
    u.sh.getRange(u.row, AU_TRIES).setValue(tries);
    accessLog_(nm, "refused", dv, "wrong PIN (" + tries + ")");
    return { ok: false, error: "refused", triesLeft: AUTH_MAX_TRIES - tries };
  }
  // Right PIN: clear the counter and the lock, issue the token, note the device.
  u.sh.getRange(u.row, AU_TRIES, 1, 2).setValues([[0, ""]]);
  authLocksSet_(v[0], 0);
  authClearIdle_();
  u.sh.getRange(u.row, 5).setValue(new Date());
  if (dv) u.sh.getRange(u.row, 3).setValue(dv.toUpperCase().slice(0, 1));
  const token = authNewToken_();
  ensureSessionsSheet_().appendRow([token, v[0], dv, new Date(), new Date(), String(app || "")]);
  accessLog_(nm, "signed in", dv, String(app || ""));
  const me = { name: String(v[0]), role: paRoleOf_(v) };
  ACC_ = accessFor_(me);               // the app is told what this person may see with the answer
  return { ok: true, token: token, name: String(v[0]), email: String(v[1] || ""), required: authRequired_(),
           role: paRoleOf_(v), access: paSummary_(me) };
}
/* Sign-ins past their 90 days come off the tab. Under the login lock. */
function authClearIdle_() {
  try {
    const sh = ensureSessionsSheet_();
    if (sh.getLastRow() < 2) return;
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues();
    for (let r = vals.length - 1; r >= 0; r--) {
      const last = new Date(vals[r][4] || vals[r][3] || 0).getTime();
      if (last > 0 && Date.now() - last > AUTH_IDLE_DAYS * 86400000) { accessLog_(vals[r][1], "sign-in lapsed", vals[r][2], AUTH_IDLE_DAYS + " days unused"); sh.deleteRow(r + 2); }
    }
  } catch (e) {}
}

function authLogout_(token) {
  const t = String(token || "").trim();
  if (!t) return { ok: true };
  const sh = ensureSessionsSheet_();
  if (sh.getLastRow() < 2) return { ok: true };
  const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
  for (let r = vals.length - 1; r >= 0; r--) {
    if (String(vals[r][0] || "") === t) {
      try { CacheService.getScriptCache().remove("au_" + t.slice(0, 40)); } catch (e) {}
      accessLog_(vals[r][1], "signed out", "", "");
      sh.deleteRow(r + 2);
    }
  }
  return { ok: true };
}

/* ---- the owner's tools --------------------------------------------------- */
function authSetPin_(u, pin) {
  const salt = authNewSalt_();
  u.sh.getRange(u.row, AU_HASH, 1, 6).setValues([[authHash_(pin, salt), salt, 0, "", "yes", pin]]);
  u.sh.getRange(u.row, AU_HANDOUT).setNumberFormat("@").setValue(pin);
  try { authLocksSet_(u.sh.getRange(u.row, 1).getValue(), 0); } catch (e) {}   // v178: a new PIN starts the count again
}

function authSetupPinsMenu_() {
  const ui = SpreadsheetApp.getUi();
  const u = authUsersRows_();
  const todo = [];
  u.rows.forEach((v, i) => { if (String(v[0] || "").trim() && !String(v[AU_HASH - 1] || "")) todo.push(i + 2); });
  if (!todo.length) {
    ui.alert("Everyone on the Users tab already has a PIN.\n\nTo give someone a new one use " +
             "\"Give someone a new PIN…\".");
    return;
  }
  const names = todo.map(r => "  " + String(u.rows[r - 2][0]).trim()).join("\n");
  const go = ui.alert("Set up PINs",
    "A random 4-digit PIN will be made for each of these, and written in the Hand-out PIN column " +
    "for you to pass on:\n\n" + names + "\n\nNobody is refused anything until you turn login ON.",
    ui.ButtonSet.OK_CANCEL);
  if (go !== ui.Button.OK) return;
  const lines = [];
  todo.forEach(r => {
    const pin = authNewPin_();
    authSetPin_({ sh: u.sh, row: r }, pin);
    lines.push(String(u.rows[r - 2][0]).trim() + "  →  " + pin);
  });
  accessLog_("", "pins set up", "", todo.length + " users");
  ui.alert("PINs made for " + todo.length + " people:\n\n" + lines.join("\n") +
           "\n\nThey are also in the Hand-out PIN column on the Users tab. Clear that column once " +
           "everyone has theirs (Who can sign in → Clear the hand-out PIN column).");
}

function authAddUserMenu_() {
  const ui = SpreadsheetApp.getUi();
  const r1 = ui.prompt("Add a crew member", "Their name, exactly as it should appear against their trees:", ui.ButtonSet.OK_CANCEL);
  if (r1.getSelectedButton() !== ui.Button.OK) return;
  const name = String(r1.getResponseText() || "").trim();
  if (!name) return;
  if (authFindUser_(name)) { ui.alert(name + " is already on the Users tab. Use \"Give someone a new PIN…\" instead."); return; }
  const r2 = ui.prompt("Add a crew member", "Email for " + name + " (optional):", ui.ButtonSet.OK_CANCEL);
  if (r2.getSelectedButton() !== ui.Button.OK) return;
  const email = String(r2.getResponseText() || "").trim();
  const sh = ensureAuthColumns_();
  sh.appendRow([name, email, "", new Date(), "", 0]);
  const u = authFindUser_(name);
  const pin = authNewPin_();
  authSetPin_(u, pin);
  accessLog_(name, "added", "", "by owner");
  ui.alert(name + " can now sign in.\n\nPIN:  " + pin + "\n\nIt is also in the Hand-out PIN column. " +
           "Their name appears in the app's picker after the next sync.");
}

function authPickUser_(title, prompt) {
  const ui = SpreadsheetApp.getUi();
  const u = authUsersRows_();
  const names = u.rows.map(v => String(v[0] || "").trim()).filter(Boolean);
  if (!names.length) { ui.alert("Nobody is on the Users tab yet."); return null; }
  const r = ui.prompt(title, prompt + "\n\n" + names.map(n => "  " + n).join("\n"), ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return null;
  const found = authFindUser_(r.getResponseText());
  if (!found) { ui.alert("No one called \"" + r.getResponseText() + "\" on the Users tab."); return null; }
  return found;
}

function authResetPinMenu_() {
  const ui = SpreadsheetApp.getUi();
  const u = authPickUser_("Give someone a new PIN", "Whose PIN? Type the name exactly:");
  if (!u) return;
  const pin = authNewPin_();
  authSetPin_(u, pin);
  const n = authForgetTokens_(u.vals[0]);
  accessLog_(u.vals[0], "pin reset", "", n + " device(s) signed out");
  ui.alert(String(u.vals[0]) + "'s new PIN is  " + pin + "\n\n" +
           (n ? n + " device(s) were signed out and will ask for it on the next sync." :
                "No device was signed in as them."));
}

function authToggleUserMenu_() {
  const ui = SpreadsheetApp.getUi();
  const u = authPickUser_("Stop someone signing in, or let them back",
                          "Whose access? Type the name exactly. Active people are switched off; " +
                          "switched-off people are let back in.");
  if (!u) return;
  const active = authIsActive_(u.vals);
  u.sh.getRange(u.row, AU_ACTIVE).setValue(active ? "no" : "yes");
  let n = 0;
  if (active) n = authForgetTokens_(u.vals[0]);
  accessLog_(u.vals[0], active ? "switched off" : "let back in", "", active ? n + " device(s) signed out" : "");
  ui.alert(String(u.vals[0]) + (active
    ? " can no longer sign in. " + n + " device(s) were signed out. Their trees stay where they are."
    : " can sign in again with their existing PIN."));
}

function authSignOutAllMenu_() {
  const ui = SpreadsheetApp.getUi();
  const go = ui.alert("Sign everyone out",
    "Every phone will ask for its PIN on the next sync. Nothing on any phone is lost — anything " +
    "waiting to send goes up once they sign in again.\n\nSign everyone out?", ui.ButtonSet.YES_NO);
  if (go !== ui.Button.YES) return;
  const n = authForgetTokens_("");
  accessLog_("", "all signed out", "", n + " device(s)");
  ui.alert(n + " device(s) signed out.");
}

function authClearHandoutMenu_() {
  const sh = ensureAuthColumns_();
  if (sh.getLastRow() > 1) sh.getRange(2, AU_HANDOUT, sh.getLastRow() - 1, 1).clearContent();
  SpreadsheetApp.getUi().alert("Hand-out PINs cleared. The PINs still work — only the readable copy is gone.");
}

function authTurnOnMenu_() {
  const ui = SpreadsheetApp.getUi();
  const u = authUsersRows_();
  const noPin = u.rows.filter(v => String(v[0] || "").trim() && !String(v[AU_HASH - 1] || "")).map(v => String(v[0]).trim());
  let msg = "From now on, every request without a valid sign-in is refused.\n\n" +
            "Before you do this, every phone must be on the new app (Menu → Sheet & photo check on " +
            "each one) and synced, or that phone's sync is refused until it updates.\n\n";
  if (noPin.length) msg += "WARNING — these people have no PIN yet and will not be able to sign in:\n  " +
                           noPin.join("\n  ") + "\n\nRun \"Set up PINs\" first.\n\n";
  const go = ui.alert("Turn login ON", msg + "Turn login on now?", ui.ButtonSet.YES_NO);
  if (go !== ui.Button.YES) return;
  PropertiesService.getScriptProperties().setProperty(AUTH_PROP, "1");
  accessLog_("", "login ON", "", "");
  ui.alert("Login is ON. Each phone will show the keypad once, on its next sync.");
}

function authTurnOffMenu_() {
  const ui = SpreadsheetApp.getUi();
  const go = ui.alert("Turn login OFF",
    "Anyone holding the app's address can read and write the Sheet again, as before v162. " +
    "Signed-in phones keep their sign-in and carry on.\n\nTurn login off?", ui.ButtonSet.YES_NO);
  if (go !== ui.Button.YES) return;
  PropertiesService.getScriptProperties().setProperty(AUTH_PROP, "0");
  accessLog_("", "login OFF", "", "");
  ui.alert("Login is OFF.");
}


/* ==================================================================== *
 *  VISITS FOR EXPORT  (v163)
 *
 *  The Inspections tab has one row per visit. The phone could only ask for one
 *  tree's; exports, the work-completed report and the follow-up list need a whole
 *  project's, and every file the package builds now carries a four-column summary.
 *
 *  THE SUMMARY RULE (the same as visitSummary in index.html):
 *    VISITS      rows for the tree
 *    LAST_INSP   date of the latest visit that assessed the tree — ACTIVITY
 *                "Inspection", or any visit that recorded a HEALTH (an inspection
 *                where the activity was set to Pruned still looked at the tree).
 *                No such visit: the date the tree was recorded.
 *    LAST_WORK   the activity of the latest visit whose activity is not Inspection
 *    LAST_WK_DT  its date
 *  Work done from the phone writes no HEALTH, so it never counts as an inspection.
 * ==================================================================== */
function historyAll_(project) {
  const sh = ensureInspectSheet_();
  if (sh.getLastRow() < 2) return [];
  const cols = inspectCols_();
  const want = String(project || "").trim().toLowerCase();
  return sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues()
    .filter(function (r) { return !want || String(r[2] || "").trim().toLowerCase() === want; })
    .filter(function (r) { return paCan_(r[2]); })
    .map(function (r) {
      const o = {};
      cols.forEach(function (c, i) { o[c] = c === "When" ? visitWhen_(r[i]) : (r[i] instanceof Date ? visitWhen_(r[i]) : r[i]); });
      return o;
    });
}
function visitsByTree_() {
  const by = {};
  try {
    const sh = ensureInspectSheet_();
    if (sh.getLastRow() < 2) return by;
    sh.getRange(2, 1, sh.getLastRow() - 1, inspectCols_().length).getValues().forEach(function (r) {
      const id = String(r[1] || "").trim(); if (!id) return;
      (by[id] = by[id] || []).push({ day: visitDay_(r[0]), when: visitWhen_(r[0]), act: String(r[3] || "").trim(), health: String(r[4] || "").trim() });
    });
  } catch (e) {}
  return by;
}
function idsOf_(data) {
  const i = (data.cols || []).indexOf("TREE_ID");
  const ids = {};
  if (i >= 0) (data.rows || []).forEach(function (r) { const id = String(r[i] || "").trim(); if (id) ids[id] = 1; });
  return ids;
}
/* Header plus one row per visit to the given trees, oldest first. */
function visitTable_(ids) {
  const cols = inspectCols_();
  const out = [cols.slice()];
  const sh = ensureInspectSheet_();
  if (sh.getLastRow() < 2) return out;
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues()
    .filter(function (r) { return ids[String(r[1] || "").trim()]; })
    .map(function (r) { return r.map(function (v, k) { return k === 0 ? visitWhen_(v) : (v instanceof Date ? visitWhen_(v) : v); }); });
  rows.sort(function (a, b) { return String(a[0]).localeCompare(String(b[0])); });
  return out.concat(rows);
}
function visitsCsvBlob_(data, tag, stamp) {
  const t = visitTable_(idsOf_(data));
  const cell = function (v) { v = v == null ? "" : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const csv = t.map(function (r) { return r.map(cell).join(","); }).join("\r\n");
  return Utilities.newBlob(csv, "text/csv", "Visits_" + tag + "_" + stamp + ".csv");
}


/* ================================================================== *
 *  WHO SEES WHICH PROJECT  (v164)
 *
 *  Chris: "I would be the controller of the permissions … ideally, I would like to
 *  be able to control that from my phone. I would also like to be able to rename a
 *  project or have users of projects be able to rename them. As the administrator I
 *  would like to be able to delete projects too."
 *
 *  Settled with Chris (2026-10-05 and 2026-11-15):
 *    - A crew member sees the projects they STARTED (Projects tab, "Added by",
 *      stamped from the sign-in) or have RECORDED TREES IN (CRUISER). Nothing to set.
 *    - The owner (Users tab, Role = owner) sees everything and can Allow (Y) or
 *      Block (N) any project for anyone on the Project access tab — from the phone
 *      or on the tab itself. Block beats everything else.
 *    - Lost access: trees already on the Sheet leave that phone; unsent ones stay
 *      and are flagged. Nothing is silently lost.
 *    - Shared regardless: species, pick-lists, crew names (no emails), reference
 *      layers, standard detail drawings.
 *    - Rename: the owner, or whoever started the project. Every record carrying the
 *      old name is relabelled, and the rename is remembered so a phone that still
 *      holds the old name relabels its own copy instead of re-creating it.
 *    - Delete = ARCHIVE (owner only): trees to the Archive tab, photos to the archive
 *      folder, the project marked "archived" so it leaves every list and takes no
 *      more trees. Restorable from the phone or the Sheet menu.
 *
 *  LIMITS APPLY ONLY WITH LOGIN ON. With the gate open nobody is identified, so
 *  everybody sees everything (except archived projects) — as before v164.
 *
 *  ONE SNAPSHOT per change, cached: the Projects tab (who started what, what is
 *  archived), who recorded in what, and the grid. Any change that could alter what
 *  someone sees bumps PA_VER, which retires the cached copy.
 * ================================================================== */
const PA_SHEET = "Project access";
const PA_ADDEDBY = "Added by", PA_STATUS = "Status";
const PA_VER_PROP = "PA_VER", PA_REN_PROP = "PA_RENAMES";
let ACC_ = null;          // this request: null = no limits; else { user, owner, see }
let PA_SNAP_ = null;      // this execution's snapshot
let PA_TP_ = null;        // this execution's TREE_ID -> PROJECT

function paLc_(x) { return String(x == null ? "" : x).trim().toLowerCase(); }
/* FNV-1a, 32 bits, over the lower-cased name. The phone hashes its own project names
   the same way to learn which it may no longer send to, without the Sheet handing
   every crew member the names of every other client's job. */
function paHash_(name) {
  const s = paLc_(name);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0; }
  return ("0000000" + (h >>> 0).toString(16)).slice(-8);
}
function paRoleOf_(vals) { return paLc_(vals && vals[AU_ROLE - 1]) === "owner" ? "owner" : ""; }
function paProps_() { return PropertiesService.getScriptProperties(); }
function paVer_() { try { return paProps_().getProperty(PA_VER_PROP) || "0"; } catch (e) { return "0"; } }
function paBump_() {
  try { paProps_().setProperty(PA_VER_PROP, String(Date.now()) + Math.floor(Math.random() * 1000)); } catch (e) {}
  PA_SNAP_ = null; PA_TP_ = null;
}

/* ---- renames ------------------------------------------------------------ */
function paRenames_() {
  try { const r = JSON.parse(paProps_().getProperty(PA_REN_PROP) || "[]"); return Array.isArray(r) ? r : []; }
  catch (e) { return []; }
}
function paAlias_(name) {
  let n = String(name == null ? "" : name).trim();
  const ren = paRenames_();
  for (let hop = 0; hop < 12; hop++) {
    const k = paLc_(n);
    let found = null;
    for (let i = ren.length - 1; i >= 0; i--) if (paLc_(ren[i][0]) === k) { found = String(ren[i][1]); break; }
    if (found === null) break;
    const same = paLc_(found) === k;
    n = found;
    if (same) break;                                 // a change of case only
  }
  return n;
}

/* ---- the Projects tab gains two columns, appended, never inserted ------------ */
function paProjCol_(sh, title) {
  const head = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0]
                 .map(function (x) { return String(x || "").trim(); });
  const i = head.indexOf(title);
  if (i >= 0) return i + 1;
  const c = Math.max(sh.getLastColumn(), 6) + 1;
  sh.getRange(1, c).setValue(title).setFontWeight("bold");
  return c;
}
function paProjRow_(sh, name) {
  const k = paLc_(name);
  if (!k || sh.getLastRow() < 2) return -1;
  const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
  for (let r = 0; r < vals.length; r++) if (paLc_(vals[r][0]) === k) return r + 2;
  return -1;
}
function paSetStatus_(project, status) {
  const sh = ensureProjectsSheet_();
  let row = paProjRow_(sh, project);
  if (row < 0) { sh.appendRow([String(project).trim(), "", "", new Date(), new Date(), 0]); row = sh.getLastRow(); }
  sh.getRange(row, paProjCol_(sh, PA_STATUS)).setValue(status || "");
  paBump_();
}

/* ---- the grid ---------------------------------------------------------------- */
function paGridRead_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PA_SHEET);
  if (!sh || sh.getLastRow() < 1) return { sh: sh, users: [], projects: [], vals: [] };
  const w = Math.max(sh.getLastColumn(), 1), h = sh.getLastRow();
  const all = sh.getRange(1, 1, h, w).getValues();
  return { sh: sh, users: all[0].slice(1).map(function (x) { return String(x || "").trim(); }),
           projects: all.slice(1).map(function (r) { return String(r[0] || "").trim(); }),
           vals: all.slice(1).map(function (r) { return r.slice(1); }) };
}
function paEnsureGrid_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(PA_SHEET);
  if (!sh) {
    sh = ss.insertSheet(PA_SHEET);
    sh.appendRow(["Project"]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1).setFontWeight("bold");
    try {
      sh.getRange(1, 1).setNote("Y = may see this project.  N = may not, even one they started or " +
        "recorded in.  Blank = the usual rule: the projects they started or recorded trees in.\n\n" +
        "The owner (Users tab, Role = owner) always sees everything. Changes from the owner's phone " +
        "land here too.");
    } catch (e) {}
  }
  return sh;
}
function paCellVal_(v) { const x = String(v == null ? "" : v).trim().toUpperCase(); return x === "Y" || x === "N" ? x : ""; }
function paSetCell_(project, user, val) {
  const sh = paEnsureGrid_();
  const g = paGridRead_();
  let row = -1, col = -1;
  g.projects.forEach(function (p, i) { if (row < 0 && paLc_(p) === paLc_(project)) row = i + 2; });
  g.users.forEach(function (u, i) { if (col < 0 && paLc_(u) === paLc_(user)) col = i + 2; });
  if (row < 0) { sh.appendRow([String(project).trim()]); row = sh.getLastRow(); }
  if (col < 0) { col = Math.max(sh.getLastColumn(), 1) + 1; sh.getRange(1, col).setValue(String(user).trim()).setFontWeight("bold"); }
  sh.getRange(row, col).setValue(paCellVal_(val));
  paBump_();
}

/* ---- the snapshot ---------------------------------------------------------- */
function paSnapshot_() {
  if (PA_SNAP_) return PA_SNAP_;
  const ck = "pas_" + paVer_();
  try { const hit = CacheService.getScriptCache().get(ck); if (hit) return (PA_SNAP_ = JSON.parse(hit)); } catch (e) {}
  const snap = { names: {}, addedBy: {}, archived: {}, rec: {}, grid: {} };
  const name = function (n) { const k = paLc_(n); if (!(k in snap.names) || !snap.names[k]) snap.names[k] = String(n == null ? "" : n).trim(); return k; };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ps = ss.getSheetByName(PROJECTS_SHEET);
  if (ps && ps.getLastRow() > 1) {
    const head = ps.getRange(1, 1, 1, Math.max(ps.getLastColumn(), 1)).getValues()[0].map(function (x) { return String(x || "").trim(); });
    const iB = head.indexOf(PA_ADDEDBY), iS = head.indexOf(PA_STATUS);
    ps.getRange(2, 1, ps.getLastRow() - 1, head.length).getValues().forEach(function (r) {
      if (!String(r[0] || "").trim()) return;
      const k = name(r[0]);
      if (iB >= 0 && String(r[iB] || "").trim()) snap.addedBy[k] = paLc_(r[iB]);
      if (iS >= 0 && paLc_(r[iS]) === "archived") snap.archived[k] = 1;
    });
  }
  const ts = ss.getSheetByName(SHEET_NAME);
  if (ts && ts.getLastRow() > 1) {
    const cols = sheetCols_(), iP = cols.indexOf("PROJECT"), iC = cols.indexOf("CRUISER");
    if (iP >= 0) {
      const pv = ts.getRange(2, iP + 1, ts.getLastRow() - 1, 1).getValues();
      const cv = iC >= 0 ? ts.getRange(2, iC + 1, ts.getLastRow() - 1, 1).getValues() : [];
      pv.forEach(function (r, i) {
        const k = name(r[0]);
        const u = cv[i] ? paLc_(cv[i][0]) : "";
        if (u) { snap.rec[u] = snap.rec[u] || {}; snap.rec[u][k] = 1; }
      });
    }
  }
  const as = ss.getSheetByName(ARCHIVE_SHEET);
  if (as && as.getLastRow() > 1) {
    const iP = sheetCols_().indexOf("PROJECT");
    if (iP >= 0) as.getRange(2, iP + 4, as.getLastRow() - 1, 1).getValues().forEach(function (r) { if (String(r[0] || "").trim()) name(r[0]); });
  }
  const g = paGridRead_();
  g.projects.forEach(function (p, i) {
    if (!p) return;
    const k = paLc_(p);
    g.users.forEach(function (u, j) {
      const v = paCellVal_(g.vals[i][j]);
      if (u && v) { snap.grid[k] = snap.grid[k] || {}; snap.grid[k][paLc_(u)] = v; }
    });
  });
  try { CacheService.getScriptCache().put(ck, JSON.stringify(snap), 300); } catch (e) {}
  return (PA_SNAP_ = snap);
}

/* What one person sees: started ∪ recorded in ∪ Y, less N, less archived. */
function paVisibleFor_(snap, user) {
  const u = paLc_(user), see = {};
  Object.keys(snap.addedBy).forEach(function (k) { if (snap.addedBy[k] === u) see[k] = 1; });
  Object.keys(snap.rec[u] || {}).forEach(function (k) { see[k] = 1; });
  Object.keys(snap.grid).forEach(function (k) {
    const v = snap.grid[k][u];
    if (v === "Y") see[k] = 1;
    if (v === "N") delete see[k];
  });
  Object.keys(snap.archived).forEach(function (k) { delete see[k]; });
  return see;
}

function accessFor_(user) {
  if (!user || !authRequired_()) return null;
  const owner = user.role === "owner";
  return { user: String(user.name || ""), owner: owner, see: owner ? null : paVisibleFor_(paSnapshot_(), user.name) };
}
function paCan_(project) {
  const k = paLc_(project);
  const snap = paSnapshot_();
  if (snap.archived[k]) return false;
  if (!ACC_ || ACC_.owner) return true;
  return !!ACC_.see[k];
}
function paKnown_(project) { return paLc_(project) in paSnapshot_().names; }
/* Writing: what they can see, or a project nobody has used yet (that is how a new
   one starts). Never an archived one — for anybody, owner included. */
function paCanWrite_(project) {
  const k = paLc_(paAlias_(project));
  const snap = paSnapshot_();
  if (snap.archived[k]) return false;
  if (!ACC_ || ACC_.owner) return true;
  return !!ACC_.see[k] || !(k in snap.names);
}
function paScopeOk_(project) { return !ACC_ || ACC_.owner || (!!String(project || "").trim() && paCan_(project)); }

function paTreeProjects_() {
  if (PA_TP_) return PA_TP_;
  const tp = {};
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
  if (sh && sh.getLastRow() > 1) {
    const iP = sheetCols_().indexOf("PROJECT");
    const ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    const ps = iP >= 0 ? sh.getRange(2, iP + 1, sh.getLastRow() - 1, 1).getValues() : [];
    ids.forEach(function (r, i) { const id = String(r[0] || "").trim(); if (id) tp[id] = ps[i] ? String(ps[i][0] || "").trim() : ""; });
  }
  return (PA_TP_ = tp);
}
function paPhotoOk_(name) {
  if (!ACC_ || ACC_.owner) return true;
  const fn = String(name || "").trim();
  const tp = paTreeProjects_();
  let tree = "";
  const ix = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PHOTOS_INDEX);
  if (ix && ix.getLastRow() > 1) {
    const v = ix.getRange(2, 1, ix.getLastRow() - 1, 2).getValues();
    for (let r = 0; r < v.length; r++) if (String(v[r][0] || "").trim() === fn) { tree = String(v[r][1] || "").trim(); break; }
  }
  if (!(tree in tp)) tree = fn.replace(/\.[A-Za-z0-9]+$/, "").replace(/_\d+$/, "");
  return (tree in tp) ? paCan_(tp[tree]) : false;
}
function paPfName_(project) {
  let nm = String(project || "").replace(/[\\\/:*?"<>|~]+/g, " ").replace(/\s+/g, " ").trim();
  if (!nm) nm = "Unfiled";
  return nm.length > 90 ? nm.slice(0, 90) : nm;
}
function paPfOk_(id) {
  if (!ACC_ || ACC_.owner) return true;
  try {
    const ok = {};
    Object.keys(ACC_.see).forEach(function (k) { ok[paPfName_(paSnapshot_().names[k] || k).toLowerCase()] = 1; });
    const it = DriveApp.getFileById(String(id || "")).getParents();
    while (it.hasNext()) if (ok[String(it.next().getName()).toLowerCase()]) return true;
  } catch (e) {}
  return false;
}
/* The crew list goes to every phone for the name picker; emails only to the owner
   and to each person for their own entry. */
function paUsersFeed_(list) {
  if (!ACC_ || ACC_.owner) return list;
  return list.map(function (u) { return { name: u.name, email: paLc_(u.name) === paLc_(ACC_.user) ? u.email : "", device: u.device }; });
}

/* What the phone is told at every authcheck. */
function paSummary_(user) {
  const snap = paSnapshot_();
  const ren = paRenames_().slice(-200).map(function (r) { return [r[0], r[1]]; });
  const live = Object.keys(snap.names).filter(function (k) { return k && !snap.archived[k]; });
  const mine = user ? live.filter(function (k) { return snap.addedBy[k] === paLc_(user.name); }).map(function (k) { return snap.names[k]; }) : [];
  if (!ACC_) return { on: false, owner: !!(user && user.role === "owner"), mine: mine, renames: ren,
                      blocked: Object.keys(snap.archived).map(paHash_) };
  const vis = ACC_.owner ? live : live.filter(function (k) { return ACC_.see[k]; });
  const visSet = {}; vis.forEach(function (k) { visSet[k] = 1; });
  return { on: true, owner: ACC_.owner, visible: vis.map(function (k) { return snap.names[k]; }).sort(),
           blocked: Object.keys(snap.names).filter(function (k) { return k && !visSet[k]; }).map(paHash_),
           mine: mine, renames: ren };
}

/* ---- the writes ------------------------------------------------------------ */
function paRowProjects_(tab, idCol, projTitle) {
  const out = {};
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tab);
  if (!sh || sh.getLastRow() < 2) return out;
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (x) { return String(x || "").trim(); });
  const iP = head.indexOf(projTitle);
  if (iP < 0) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues().forEach(function (r) { out[String(r[idCol] || "").trim()] = String(r[iP] || "").trim(); });
  return out;
}
function paPost_(data, gate) {
  const a = String(data._action || "");
  const tp = function () { return paTreeProjects_(); };
  const treeOk = function (d) {
    d.PROJECT = paAlias_(d.PROJECT);
    if (!paCanWrite_(d.PROJECT)) return false;
    const id = String(d.TREE_ID || "").trim(), t = tp();
    return !(id in t) || paCan_(t[id]);
  };
  const newProj = function (p) { if (String(p || "").trim() && !paKnown_(paAlias_(p))) PA_DIRTY_ = true; };
  if (a === "treebatch" && Array.isArray(data.trees)) {
    const refused = [];
    data.trees = data.trees.filter(function (d) { newProj(d.PROJECT); if (treeOk(d)) return true; refused.push(String(d.TREE_ID || "")); return false; });
    if (!data.trees.length && refused.length) return json_({ ok: true, added: 0, updated: 0, refused: refused });
    return null;
  }
  if (!a && data.TREE_ID) {
    newProj(data.PROJECT);
    return treeOk(data) ? null : json_({ ok: false, error: "project", tree: String(data.TREE_ID) });
  }
  if (a === "delete") {
    const id = String(data.TREE_ID || "").trim(), t = tp();
    return (id in t) && !paCan_(t[id]) ? json_({ ok: false, error: "project" }) : null;
  }
  if (a === "deletebatch" && Array.isArray(data.ids)) {
    const t = tp();
    data.ids = data.ids.filter(function (id) { id = String(id || "").trim(); return !(id in t) || paCan_(t[id]); });
    return null;
  }
  if (a === "inspection") {
    data.PROJECT = paAlias_(data.PROJECT);
    return treeOk(data) ? null : json_({ ok: false, error: "project" });
  }
  if (a === "inspectbatch" && Array.isArray(data.rows)) { data.rows = data.rows.filter(treeOk); return null; }
  if (a === "photo") {
    const id = String(data.tree || "").trim(), t = tp();
    return (id in t) && !paCan_(t[id]) ? json_({ ok: false, error: "project" }) : null;
  }
  if ((a === "notes" || a === "feats" || a === "risk") && Array.isArray(data.rows)) {
    data.rows = data.rows.filter(function (r) { r.project = paAlias_(r.project); newProj(r.project); return paCanWrite_(r.project); });
    return null;
  }
  if (a === "notedel" && Array.isArray(data.ids)) {
    const have = paRowProjects_("Map notes", 0, "PROJECT");
    data.ids = data.ids.filter(function (id) { id = String(id || "").trim(); return !(id in have) || paCan_(have[id]); });
    return null;
  }
  if (a === "featdelete" && Array.isArray(data.rows)) {
    const fen = paRowProjects_("Fences", 0, "PROJECT"), pla = paRowProjects_("Plantings", 0, "PROJECT"),
          sit = paRowProjects_("Planting sites", 0, "PROJECT");
    data.rows = data.rows.filter(function (r) {
      const have = String(r.kind) === "fence" ? fen : String(r.kind) === "site" ? sit : pla, id = String(r.id || "").trim();
      return !(id in have) || paCan_(have[id]);
    });
    return null;
  }
  if (a === "riskdel" && Array.isArray(data.ids)) {
    const have = paRowProjects_(RISK_TAB_, 0, "PROJECT");
    data.ids = data.ids.filter(function (id) { id = String(id || "").trim(); return !(id in have) || paCan_(have[id]); });
    return null;
  }
  if (a === "pfput" || a === "pfdel" || a === "kitput" || (a === "settings" && data.project)) {
    data.project = paAlias_(data.project);
    newProj(data.project);
    return paCanWrite_(data.project) ? null : json_({ ok: false, error: "project", project: data.project });
  }
  if (a === "package" && String(data.project || "").trim() && !paCan_(data.project))
    return json_({ ok: false, error: "project", project: String(data.project) });
  return null;
}
let PA_DIRTY_ = false;

/* ---- the owner's (and a starter's) requests -------------------------------- */
function paGet_(p, gate) {
  const a = String(p.action || "");
  if (!/^(admin|accessset|projrename|projarchive|projrestore)$/.test(a)) return null;
  const u = gate && gate.user;
  if (!u) return { ok: false, error: "signin" };
  const owner = u.role === "owner";
  if (a === "projrename") return paRename_(p.from, p.to, u);
  if (!owner) return { ok: false, error: "owner" };
  if (a === "admin") return paAdmin_();
  if (a === "accessset") {
    const proj = String(p.project || "").trim(), who = String(p.user || "").trim(), v = paCellVal_(p.value);
    if (!proj || !who) return { ok: false, error: "project and user required" };
    if (!authFindUser_(who)) return { ok: false, error: "no such user" };
    paSetCell_(proj, who, v);
    accessLog_(who, "project access", "", proj + " = " + (v || "usual rule") + " (by " + u.name + ")");
    return { ok: true, project: proj, user: who, value: v,
             sees: Object.keys(paVisibleFor_(paSnapshot_(), who)).map(function (k) { return paSnapshot_().names[k]; }) };
  }
  if (a === "projarchive") {
    const name = paSnapshot_().names[paLc_(p.project)];
    if (!name) return { ok: false, error: "unknown project" };
    const res = archiveProject_(name, String(p.reason || "").slice(0, 200), u.name);
    return { ok: true, project: name, trees: res.trees, photos: res.photos };
  }
  if (a === "projrestore") {
    const name = paSnapshot_().names[paLc_(p.project)];
    if (!name) return { ok: false, error: "unknown project" };
    const res = restoreProject_(name, u.name);
    return { ok: true, project: name, trees: res.trees, photos: res.photos };
  }
  return null;
}

function paAdmin_() {
  const snap = paSnapshot_();
  const users = authUsersRows_().rows.filter(function (v) { return String(v[0] || "").trim(); }).map(function (v) {
    return { name: String(v[0]).trim(), role: paRoleOf_(v), active: authIsActive_(v) };
  });
  const counts = {};
  projectsInUse_().forEach(function (x) { counts[paLc_(x.name === "(unassigned)" ? "" : x.name)] = x.trees; });
  const arcN = {};
  const as = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARCHIVE_SHEET);
  if (as && as.getLastRow() > 1) {
    const iP = sheetCols_().indexOf("PROJECT");
    if (iP >= 0) as.getRange(2, iP + 4, as.getLastRow() - 1, 1).getValues().forEach(function (r) { const k = paLc_(r[0]); if (k) arcN[k] = (arcN[k] || 0) + 1; });
  }
  const added = {};
  const ps = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PROJECTS_SHEET);
  if (ps && ps.getLastRow() > 1) {
    const head = ps.getRange(1, 1, 1, ps.getLastColumn()).getValues()[0].map(function (x) { return String(x || "").trim(); });
    const iB = head.indexOf(PA_ADDEDBY);
    if (iB >= 0) ps.getRange(2, 1, ps.getLastRow() - 1, head.length).getValues().forEach(function (r) { if (r[iB]) added[paLc_(r[0])] = String(r[iB]).trim(); });
  }
  const projects = Object.keys(snap.names).filter(function (k) { return k; }).map(function (k) {
    return { name: snap.names[k], by: added[k] || "", trees: snap.archived[k] ? (arcN[k] || 0) : (counts[k] || 0),
             status: snap.archived[k] ? "archived" : "" };
  }).sort(function (x, y) { return x.name.toLowerCase() < y.name.toLowerCase() ? -1 : 1; });
  const grid = [];
  Object.keys(snap.grid).forEach(function (k) { Object.keys(snap.grid[k]).forEach(function (uk) {
    const un = (users.find(function (x) { return paLc_(x.name) === uk; }) || { name: uk }).name;
    grid.push([snap.names[k] || k, un, snap.grid[k][uk]]);
  }); });
  const sees = {};
  users.forEach(function (x) {
    sees[x.name] = x.role === "owner" ? "*" : Object.keys(paVisibleFor_(snap, x.name)).map(function (k) { return snap.names[k]; });
  });
  /* why each person sees each project by the usual rule — so the phone can say it */
  const why = {};
  users.forEach(function (x) {
    const uk = paLc_(x.name), w = {};
    Object.keys(snap.addedBy).forEach(function (k) { if (snap.addedBy[k] === uk) w[snap.names[k]] = "started it"; });
    Object.keys(snap.rec[uk] || {}).forEach(function (k) { if (!w[snap.names[k]]) w[snap.names[k]] = "recorded in it"; });
    why[x.name] = w;
  });
  return { ok: true, users: users, projects: projects, grid: grid, sees: sees, why: why, login: authRequired_() };
}

/* ---- rename -------------------------------------------------------------------- */
function paRelabelCol_(sh, col, from, to) {
  if (!sh || col < 1 || sh.getLastRow() < 2) return 0;
  const rng = sh.getRange(2, col, sh.getLastRow() - 1, 1);
  const v = rng.getValues();
  let n = 0;
  const k = paLc_(from);
  v.forEach(function (r) { if (paLc_(r[0]) === k && String(r[0]) !== to) { r[0] = to; n++; } });
  if (n) rng.setValues(v);
  return n;
}
function paHeadCol_(sh, title) {
  if (!sh) return 0;
  const head = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].map(function (x) { return String(x || "").trim(); });
  return head.indexOf(title) + 1;
}
function paRename_(fromRaw, toRaw, user) {
  const from = String(fromRaw || "").trim(), to = String(toRaw || "").replace(/\s+/g, " ").trim();
  if (!from || !to) return { ok: false, error: "both names are needed" };
  if (to.length > 80) return { ok: false, error: "the new name is too long" };
  const snap = paSnapshot_();
  const kf = paLc_(from), kt = paLc_(to);
  if (!(kf in snap.names)) return { ok: false, error: "unknown project" };
  if (snap.archived[kf]) return { ok: false, error: "archived" };
  if (kt !== kf && (kt in snap.names)) return { ok: false, error: "exists", project: snap.names[kt] };
  const owner = user.role === "owner";
  if (!owner && snap.addedBy[kf] !== paLc_(user.name)) return { ok: false, error: "not yours" };
  if (snap.names[kf] === to) return { ok: true, from: from, to: to, changed: 0 };
  const lock = LockService.getScriptLock();
  try { lock.waitLock(120000); } catch (e) { return { ok: false, error: "busy" }; }
  const n = {};
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const cols = sheetCols_(), iP = cols.indexOf("PROJECT") + 1;
    n.trees = paRelabelCol_(ss.getSheetByName(SHEET_NAME), iP, from, to);
    n.projects = paRelabelCol_(ss.getSheetByName(PROJECTS_SHEET), 1, from, to);
    n.visits = paRelabelCol_(ss.getSheetByName(INSPECT_SHEET), 3, from, to);
    ["Map notes", "Fences", "Plantings", "Planting sites", "Risk assessments"].forEach(function (t) {
      const sh = ss.getSheetByName(t); n[t] = paRelabelCol_(sh, paHeadCol_(sh, "PROJECT"), from, to);
    });
    n.setup = paRelabelCol_(ss.getSheetByName(KIT_SHEET), 1, from, to);
    n.access = paRelabelCol_(ss.getSheetByName(PA_SHEET), 1, from, to);
    n.archive = paRelabelCol_(ss.getSheetByName(ARCHIVE_SHEET), iP + 3, from, to);
    n.deleted = paRelabelCol_(ss.getSheetByName("Deleted"), iP + 2, from, to);
    try {
      const root = pfRoot_(), a = paPfName_(from), b = paPfName_(to);
      const it = root.getFoldersByName(a);
      if (a !== b && it.hasNext() && !root.getFoldersByName(b).hasNext()) { it.next().setName(b); n.files = 1; }
    } catch (e) {}
    const ren = paRenames_();
    ren.push([snap.names[kf], to, new Date().toISOString()]);
    try { paProps_().setProperty(PA_REN_PROP, JSON.stringify(ren.slice(-300))); } catch (e) {}
    ensureAuditSheet_().appendRow([new Date(), "Rename project", snap.names[kf] + " → " + to, n.trees, 0, user.name, "", ""]);
    paBump_();
  } finally { try { lock.releaseLock(); } catch (e) {} }
  return { ok: true, from: snap.names[kf], to: to, changed: n };
}

/* ---- the Sheet menu ---------------------------------------------------------- */
function paSetOwnerMenu_() {
  const ui = SpreadsheetApp.getUi();
  const u = authPickUser_("Make someone the owner (admin)",
    "The owner sees every project, decides who sees which, and can rename, archive and restore " +
    "projects from their phone. Type the name exactly:");
  if (!u) return;
  const isOwner = paRoleOf_(u.vals) === "owner";
  if (isOwner) {
    const r = ui.alert(String(u.vals[0]) + " is already an owner. Take that away?", ui.ButtonSet.YES_NO);
    if (r !== ui.Button.YES) return;
  }
  ensureAuthColumns_();
  u.sh.getRange(u.row, AU_ROLE).setValue(isOwner ? "" : "owner");
  authForgetTokens_(u.vals[0]);        // the role rides on the token; sign in again to pick it up
  paBump_();
  accessLog_(u.vals[0], isOwner ? "owner removed" : "made owner", "", "");
  ui.alert(String(u.vals[0]) + (isOwner ? " is no longer an owner." : " is now an owner.") +
           "\n\nTheir devices were signed out; the change applies when they sign in again.");
}
function paRefreshMenu_() {
  const ui = SpreadsheetApp.getUi();
  const snap = paSnapshot_();
  paEnsureGrid_();
  const g = paGridRead_();
  const sh = g.sh;
  const haveP = {}; g.projects.forEach(function (x) { haveP[paLc_(x)] = 1; });
  const haveU = {}; g.users.forEach(function (x) { haveU[paLc_(x)] = 1; });
  let np = 0, nu = 0;
  Object.keys(snap.names).sort().forEach(function (k) {
    if (!k || snap.archived[k] || haveP[k]) return;
    sh.appendRow([snap.names[k]]); np++;
  });
  authUsersRows_().rows.forEach(function (v) {
    const nm = String(v[0] || "").trim();
    if (!nm || paRoleOf_(v) === "owner" || haveU[paLc_(nm)]) return;
    const c = Math.max(sh.getLastColumn(), 1) + 1;
    sh.getRange(1, c).setValue(nm).setFontWeight("bold"); nu++;
  });
  paBump_();
  ui.alert("Project access tab refreshed: " + np + " project(s) and " + nu + " person/people added.\n\n" +
           "Y = may see it, N = may not, blank = the usual rule (projects they started or recorded in). " +
           "The owner sees everything.");
}
