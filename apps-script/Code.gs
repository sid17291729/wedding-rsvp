/**
 * Wedding RSVP backend — Google-login RSVP with one editable entry per email.
 *
 * All responses are stored in a single master "RSVPs" tab. Seven live, filtered
 * views (4 for Bride's links, 3 for Groom's links) are generated in separate
 * tabs within the same spreadsheet for sharing with organizers.
 *
 * One-time setup after pasting this file:
 *   1. Set CLIENT_ID below to the same OAuth Client ID the website uses.
 *   2. In the editor, select setupSheets from the function list and click Run
 *      (authorize when prompted). This creates the RSVPs tab and all 7 link tabs.
 *   3. Deploy -> New deployment -> Web app (Execute as: Me, Who has access: Anyone).
 *
 * After any later edit, redeploy with Deploy -> Manage deployments -> Edit ->
 * Version: New version (and re-run setupSheets if tab definitions changed).
 * The web app URL stays the same.
 */

var SPREADSHEET_ID = "1K8y7N59tV47CxEYDeZGzEnHppT_Xg7-TbchB7IKZ69Q";
var DATA_SHEET = "RSVPs";
var BASE_HEADERS = ["Timestamp", "Name", "Email", "Phone", "Attending", "Guests", "Message", "Side"];
var EVENT_KEYS = ["haldi", "cocktail", "wedding", "reception"];
var EVENT_COLUMNS = {
  haldi:     { header: "Haldi",              col: "I", index: 9 },
  cocktail:  { header: "Sangeet / Cocktail", col: "J", index: 10 },
  wedding:   { header: "Wedding",            col: "K", index: 11 },
  reception: { header: "Reception",          col: "L", index: 12 }
};
var HEADERS = BASE_HEADERS.concat(
  EVENT_KEYS.map(function (k) { return EVENT_COLUMNS[k].header; })
);

var INVITE_GROUPS = [
  "Bride - All Events",
  "Bride - Cocktail & Reception",
  "Bride - Wedding & Reception",
  "Bride - Reception",
  "Groom - All Events",
  "Groom - Wedding & Reception",
  "Bharuch - Reception"
];

var GROUP_EVENTS = {
  "Bride - All Events":           ["haldi", "cocktail", "wedding", "reception"],
  "Bride - Cocktail & Reception": ["cocktail", "reception"],
  "Bride - Wedding & Reception":  ["wedding", "reception"],
  "Bride - Reception":            ["reception"],
  "Groom - All Events":           ["haldi", "cocktail", "wedding", "reception"],
  "Groom - Wedding & Reception":  ["wedding", "reception"],
  "Bharuch - Reception":          ["reception"]
};

// Must match GOOGLE_CLIENT_ID in assets/config.js.
var CLIENT_ID = "973698773655-dels4j40amar5trtbm60eaombdrstrpm.apps.googleusercontent.com";

function doPost(e) {
  try {
    var p = (e && e.parameter) || {};

    // Verify the Google identity token outside the lock so network I/O runs in parallel.
    var claims = verifyToken(p.credential);
    if (!claims) return json({ result: "error", error: "auth" });
    var email = claims.email;

    var action = p.action || "submit";
    var group = cleanGroup(p.side);

    // Read-only lookup needs no write lock — signing-in guests won't block submits.
    if (action === "lookup") {
      var ssLookup = SpreadsheetApp.openById(SPREADSHEET_ID);
      var sheetLookup = ssLookup.getSheetByName(DATA_SHEET);
      var hits = sheetLookup ? findRowsByEmail(sheetLookup, email) : [];
      if (hits.length > 0) {
        return json({ result: "success", found: true, entry: rowToEntry(hits[hits.length - 1].values) });
      }
      return json({ result: "success", found: false });
    }

    // Serialize writes only; return "busy" instead of writing unlocked if overloaded.
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(25000)) {
      return json({ result: "error", error: "busy" });
    }

    try {
      var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
      var sheet = getDataSheet(ss);

      // Ensure this link's dedicated tab exists and has up-to-date event columns
      if (INVITE_GROUPS.indexOf(group) !== -1) {
        var viewSheet = ss.getSheetByName(group);
        var needsEventCols = (GROUP_EVENTS[group] || []).length > 0;
        if (!viewSheet || (needsEventCols && !viewSheet.getRange("D1").getValue())) {
          buildSideView(ss, group);
        }
      }

      // action === "submit" -> globally unique per email across all links;
      // submitting on a different link updates Side and moves the entry to that tab.
      var allowedEvents = GROUP_EVENTS[group] || [];
      var eventValues = {};
      for (var k = 0; k < EVENT_KEYS.length; k++) {
        var key = EVENT_KEYS[k];
        eventValues[key] = (allowedEvents.indexOf(key) !== -1 && p[key] === "Yes") ? "Yes" : "";
      }

      var attending = p.attending || "";
      if (allowedEvents.length > 0) {
        var anyEventYes = false;
        for (var m = 0; m < allowedEvents.length; m++) {
          if (eventValues[allowedEvents[m]] === "Yes") {
            anyEventYes = true;
            break;
          }
        }
        if (anyEventYes) {
          attending = "Yes";
        } else if (attending === "Yes" && !p.per_event) {
          // Single-event (e.g. Bride - Reception) or legacy client without per-event fields:
          // mark all allowed events for this link as Yes.
          for (var n = 0; n < allowedEvents.length; n++) {
            eventValues[allowedEvents[n]] = "Yes";
          }
        } else {
          attending = "No";
        }
      }

      var guests = attending === "Yes" ? Number(p.guests || 0) : 0;
      var row = [
        new Date(),
        p.name || claims.name || "",
        email,
        "'" + (p.phone || ""), // leading apostrophe keeps Sheets from mangling +91… numbers
        attending,
        guests,
        p.message || "",
        group,
        eventValues.haldi,
        eventValues.cocktail,
        eventValues.wedding,
        eventValues.reception
      ];

      var matches = findRowsByEmail(sheet, email);
      if (matches.length > 0) {
        sheet.getRange(matches[0].rowIndex, 1, 1, HEADERS.length).setValues([row]);
        for (var j = matches.length - 1; j >= 1; j--) {
          sheet.deleteRow(matches[j].rowIndex);
        }
        SpreadsheetApp.flush();
        return json({ result: "success", updated: true });
      }
      sheet.appendRow(row);
      SpreadsheetApp.flush();
      return json({ result: "success", created: true });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return json({ result: "error", error: String(err) });
  }
}

function doGet() {
  return json({ status: "RSVP endpoint is live" });
}

// --- Google ID token verification ----------------------------------------

function verifyToken(token) {
  if (!token) return null;
  var url = "https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(token);
  var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (resp.getResponseCode() !== 200) return null; // expired/invalid tokens 400 here
  var info = JSON.parse(resp.getContentText());
  if (info.aud !== CLIENT_ID) return null;          // token must be for THIS app
  if (String(info.email_verified) !== "true") return null;
  if (!info.email) return null;
  return { email: String(info.email).toLowerCase(), name: info.name || "" };
}

// --- Sheet helpers --------------------------------------------------------

function getDataSheet(ss) {
  ss = ss || SpreadsheetApp.openById(SPREADSHEET_ID);
  var sheet = ss.getSheetByName(DATA_SHEET);
  if (!sheet) sheet = ss.insertSheet(DATA_SHEET);
  if (sheet.getMaxColumns() < HEADERS.length) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), HEADERS.length - sheet.getMaxColumns());
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight("bold");
    sheet.setFrozenRows(1);
  } else {
    var headerRange = sheet.getRange(1, 1, 1, HEADERS.length);
    var current = headerRange.getValues()[0];
    var needsUpdate = false;
    for (var i = 0; i < HEADERS.length; i++) {
      if (current[i] !== HEADERS[i]) {
        needsUpdate = true;
        break;
      }
    }
    if (needsUpdate) {
      headerRange.setValues([HEADERS]).setFontWeight("bold");
    }
  }
  return sheet;
}

function findRowsByEmail(sheet, email) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var numCols = Math.min(HEADERS.length, sheet.getMaxColumns());
  var rows = sheet.getRange(2, 1, last - 1, numCols).getValues();
  var matches = [];
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][2]).toLowerCase() === email) {
      matches.push({ rowIndex: i + 2, values: rows[i] });
    }
  }
  return matches;
}

function rowToEntry(v) {
  return {
    name: v[1] || "",
    email: v[2] || "",
    phone: String(v[3] || "").replace(/^'/, ""),
    attending: v[4] || "",
    guests: v[5] || 0,
    message: v[6] || "",
    side: v[7] || "",
    haldi: v[8] || "",
    cocktail: v[9] || "",
    wedding: v[10] || "",
    reception: v[11] || ""
  };
}

function cleanGroup(side) {
  var raw = String(side || "").trim();
  for (var i = 0; i < INVITE_GROUPS.length; i++) {
    if (INVITE_GROUPS[i].toLowerCase() === raw.toLowerCase()) {
      return INVITE_GROUPS[i];
    }
  }
  var s = raw.toLowerCase();
  if (s === "bride - sangeet & reception") return "Bride - Cocktail & Reception";
  if (s === "bride - wedding") return "Bride - Wedding & Reception";
  if (s === "groom - reception") return "Bharuch - Reception";
  if (s.indexOf("bride") !== -1) return "Bride - All Events";
  if (s.indexOf("groom") !== -1) return "Groom - All Events";
  return "Other";
}

function json(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// --- One-time setup: build the master tab and the 7 link view tabs --------

/**
 * Run this once from the editor. Creates the RSVPs master tab (if missing)
 * and rebuilds the 7 live tabs (4 Bride links + 3 Groom links). Safe to
 * re-run; it only rewrites the view tabs, never the master data.
 */
function setupSheets() {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  getDataSheet(ss);
  for (var i = 0; i < INVITE_GROUPS.length; i++) {
    buildSideView(ss, INVITE_GROUPS[i]);
  }
  removeLegacyViewIfAutoGenerated(ss, "Groom");
  removeLegacyViewIfAutoGenerated(ss, "Bride");
  removeLegacyViewIfAutoGenerated(ss, "Bride - Sangeet & Reception");
  removeLegacyViewIfAutoGenerated(ss, "Bride - Wedding");
  removeLegacyViewIfAutoGenerated(ss, "Groom - Reception");
}

function removeLegacyViewIfAutoGenerated(ss, name) {
  var sh = ss.getSheetByName(name);
  if (!sh) return;
  var formula = sh.getRange("A6").getFormula();
  if (formula && formula.indexOf("FILTER(" + DATA_SHEET) !== -1) {
    ss.deleteSheet(sh);
  }
}

function eventHeaderForSide(side, key) {
  if (key === "cocktail") {
    return String(side).indexOf("Groom") === 0 ? "Sangeet" : "Cocktail";
  }
  return EVENT_COLUMNS[key].header;
}

function buildSideView(ss, side) {
  var sh = ss.getSheetByName(side);
  if (!sh) sh = ss.insertSheet(side);
  sh.clear();

  var eventKeys = GROUP_EVENTS[side] || [];
  var viewHeaders = BASE_HEADERS.concat(
    eventKeys.map(function (k) { return eventHeaderForSide(side, k); })
  );
  if (sh.getMaxColumns() < viewHeaders.length) {
    sh.insertColumnsAfter(sh.getMaxColumns(), viewHeaders.length - sh.getMaxColumns());
  }

  // Live headcount for this side
  sh.getRange("A1").setValue(side + " — Guests attending:");
  sh.getRange("B1").setFormula(sumAttendingFormula(side));
  sh.getRange("A2").setValue(side + " — Families accepted:");
  sh.getRange("B2").setFormula(countFormula(side, "Yes"));
  sh.getRange("A3").setValue(side + " — Declined:");
  sh.getRange("B3").setFormula(countFormula(side, "No"));
  sh.getRange("A1:A3").setFontWeight("bold");

  // Per-event guest headcount summary for links with per-event RSVP
  if (eventKeys.length > 0) {
    for (var i = 0; i < eventKeys.length; i++) {
      var evKey = eventKeys[i];
      var ev = EVENT_COLUMNS[evKey];
      sh.getRange(i + 1, 4).setValue(eventHeaderForSide(side, evKey) + " — Guests:").setFontWeight("bold");
      sh.getRange(i + 1, 5).setFormula(sumEventGuestsFormula(side, ev.col));
    }
  }

  // Live, auto-updating list of just this side's responses
  var headerRow = Math.max(5, eventKeys.length + 2);
  sh.getRange(headerRow, 1, 1, viewHeaders.length).setValues([viewHeaders]).setFontWeight("bold");

  var filterFormula;
  if (eventKeys.length === 0) {
    filterFormula = 'FILTER(' + DATA_SHEET + '!A2:H, ' + DATA_SHEET + '!H2:H="' + side + '")';
  } else if (eventKeys.length === EVENT_KEYS.length) {
    filterFormula = 'FILTER(' + DATA_SHEET + '!A2:L, ' + DATA_SHEET + '!H2:H="' + side + '")';
  } else {
    var colIndexes = [1, 2, 3, 4, 5, 6, 7, 8];
    for (var j = 0; j < eventKeys.length; j++) {
      colIndexes.push(EVENT_COLUMNS[eventKeys[j]].index);
    }
    filterFormula =
      'CHOOSECOLS(FILTER(' + DATA_SHEET + '!A2:L, ' + DATA_SHEET + '!H2:H="' + side + '"), ' +
      colIndexes.join(", ") + ')';
  }

  sh.getRange(headerRow + 1, 1).setFormula(
    '=IFERROR(' + filterFormula + ', "No responses yet")'
  );
  sh.setFrozenRows(headerRow);
}

function sumAttendingFormula(side) {
  return '=SUMIFS(' + DATA_SHEET + '!F:F,' + DATA_SHEET + '!H:H,"' + side + '",' + DATA_SHEET + '!E:E,"Yes")';
}

function sumEventGuestsFormula(side, eventCol) {
  return '=SUMIFS(' + DATA_SHEET + '!F:F,' + DATA_SHEET + '!H:H,"' + side + '",' + DATA_SHEET + '!' + eventCol + ':' + eventCol + ',"Yes")';
}

function countFormula(side, answer) {
  return '=COUNTIFS(' + DATA_SHEET + '!H:H,"' + side + '",' + DATA_SHEET + '!E:E,"' + answer + '")';
}
