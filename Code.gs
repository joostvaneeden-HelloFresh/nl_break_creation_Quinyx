// --------------------------
// Config — NL hubs
// Based on the BE script (be_break_creation_Quinyx). Every TODO must be filled in
// (or confirmed) before the trigger is switched on.
// --------------------------
const SOAP_URL = "https://rc.quinyx.com/FlexForceWebServices.php";

// Hubs to run. Each hub needs an API key in the QUINYX_API_KEYS script property.
// Start with one hub; add more names when they are ready.
const ACTIVE_HUBS = ["Diemen"];

// Worked hours from which a break is required (6 h or more gets a break).
const MIN_HOURS_FOR_BREAK = 6;

// Break length by worked hours, highest tier first.
// 6 h or more → 30 min; 10.5 h or more → 45 min.
const BREAK_TIERS = [
  { minHours: 10.5, minutes: 45 },
  { minHours: 6,    minutes: 30 },
];

// Category IDs that should never receive a break.
// TODO: fill with the NL category IDs (look them up with debugShiftNames()).
const EXEMPT_CATEGORY_IDS = [
  "711251", // Operator (non-flex)
  "418207", // Operator (flex)
  "839505", // Hub managers
];

// Route (Extra Time) shift — 30-minute threshold rule. Placeholder until NL has this shift type.
// TODO: NL category ID, or leave the placeholder if NL has no such shift.
const ROUTE_EXTRA_TIME_CATEGORY_ID = "2846395";

// Weekstart shift — a few minutes at the start of the week. Placeholder until NL has this shift type.
// TODO: NL category ID, or leave the placeholder if NL has no such shift.
const WEEKSTART_CATEGORY_ID = "418223";

// Shift types that last only a few minutes: the break is never placed on these.
// Matched case-insensitively against the shift / subshift category name.
// TODO: confirm these names exist in NL as well.
const NO_BREAK_SHIFT_NAMES = ["quality control", "driver feedback"];

// true: skip employees whose shifts have all ended before the moment the script runs.
// Shifts in progress or starting later are still handled.
// Set to false when stress-testing with hardcoded past dates.
const SKIP_FINISHED_SHIFTS = true;


// --------------------------
// API key helper
// --------------------------

/**
 * Returns [{ hub, apiKey }] for every hub in ACTIVE_HUBS.
 *
 * Set up in Apps Script:
 *   Project Settings → Script Properties → Add property
 *   Name:  QUINYX_API_KEYS
 *   Value: {"Diemen":"key-for-diemen"}   (JSON object: hub name → API key)
 */
function getHubApiKeys() {
  const raw = PropertiesService.getScriptProperties().getProperty("QUINYX_API_KEYS");
  if (!raw) throw new Error("Script property QUINYX_API_KEYS is not set.");
  let keyMap;
  try {
    keyMap = JSON.parse(raw);
  } catch (e) {
    throw new Error("Could not parse QUINYX_API_KEYS: " + e.message);
  }
  return ACTIVE_HUBS.map(hub => {
    const apiKey = keyMap[hub];
    if (!apiKey) throw new Error(`No API key for hub "${hub}" in QUINYX_API_KEYS.`);
    return { hub, apiKey };
  });
}


// --------------------------
// Entry point — run this function from Apps Script
// --------------------------
function runBreakCreator() {
  // Forward window: today through the day that is 84 hours from now
  const now = new Date();
  const cutoff = new Date(now.getTime() + 84 * 60 * 60 * 1000);
  const dates = [];
  const cursor = new Date(now);
  cursor.setHours(0, 0, 0, 0);
  const cutoffDay = new Date(cutoff);
  cutoffDay.setHours(0, 0, 0, 0);
  while (cursor <= cutoffDay) {
    dates.push(Utilities.formatDate(new Date(cursor), Session.getScriptTimeZone(), "yyyy-MM-dd"));
    cursor.setDate(cursor.getDate() + 1);
  }

  const hubKeys = getHubApiKeys();

  // Build every (hub × date) job combination
  const jobs = [];
  for (const { hub, apiKey } of hubKeys) {
    for (const date of dates) {
      jobs.push({ hub, date, apiKey });
    }
  }
  Logger.log(`Running ${jobs.length} job(s): hubs ${hubKeys.map(h => h.hub).join(", ")} × ${dates.length} date(s)`);

  const t0 = new Date().getTime();

  // --- Phase 1: fetch all schedules in parallel ---
  Logger.log("Phase 1: fetching all schedules in parallel...");
  const scheduleRequests = jobs.map(({ date, apiKey }) => buildScheduleRequest(date, apiKey));
  const scheduleResponses = UrlFetchApp.fetchAll(scheduleRequests);
  Logger.log(`Phase 1 done in ${((new Date().getTime() - t0) / 1000).toFixed(1)}s`);

  // --- Phase 2: process responses and determine breaks ---
  const t1 = new Date().getTime();
  const breakRequests = [];
  const breakMeta    = [];

  for (let i = 0; i < jobs.length; i++) {
    const { hub, date, apiKey } = jobs[i];
    const tParse = new Date().getTime();
    const shifts = parseScheduleResponse(scheduleResponses[i].getContentText());
    Logger.log(`${hub} ${date}: ${shifts.length} shift(s) found — parsed in ${((new Date().getTime() - tParse) / 1000).toFixed(1)}s`);

    const breaks = determineBreaks(shifts, date);
    if (breaks.length > 0) {
      breakRequests.push(buildBreakRequest(breaks, date, apiKey));
      breakMeta.push({ hub, date, count: breaks.length });
    }
  }
  Logger.log(`Phase 2 done in ${((new Date().getTime() - t1) / 1000).toFixed(1)}s`);

  // --- Phase 3: send all break updates in parallel ---
  if (breakRequests.length === 0) {
    Logger.log("No breaks to schedule. Done.");
    return;
  }

  const t2 = new Date().getTime();
  Logger.log(`Phase 3: sending ${breakRequests.length} break update(s) in parallel...`);
  const breakResponses = UrlFetchApp.fetchAll(breakRequests);
  for (let i = 0; i < breakResponses.length; i++) {
    Logger.log(`${breakMeta[i].hub} ${breakMeta[i].date}: ${breakMeta[i].count} break(s) | HTTP ${breakResponses[i].getResponseCode()}`);
  }
  Logger.log(`Phase 3 done in ${((new Date().getTime() - t2) / 1000).toFixed(1)}s`);

  Logger.log(`Total: ${((new Date().getTime() - t0) / 1000).toFixed(1)}s`);
}


// --------------------------
// Build schedule fetch request object — no network call
// --------------------------
function buildScheduleRequest(scheduleDate, apiKey) {
  const soapBody = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
                  xmlns:xsd="http://www.w3.org/2001/XMLSchema"
                  xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"
                  xmlns:uri="uri:FlexForce">
   <soapenv:Header/>
   <soapenv:Body>
      <uri:wsdlGetSchedulesV3 soapenv:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
         <apiKey xsi:type="xsd:string">${apiKey}</apiKey>
         <GetSchedulesV3 xsi:type="flex:GetSchedulesV3" xmlns:flex="https://api.quinyx.com/soap/FlexForce">
            <section xsi:type="xsd:string">0</section>
            <fromDate xsi:type="xsd:string">${scheduleDate}</fromDate>
            <fromTime xsi:type="xsd:string">00:00:00</fromTime>
            <toDate xsi:type="xsd:string">${scheduleDate}</toDate>
            <toTime xsi:type="xsd:string">23:59:59</toTime>
            <scheduledShifts xsi:type="xsd:boolean">1</scheduledShifts>
            <includeCosts xsi:type="xsd:boolean">0</includeCosts>
            <useFixedSchedule xsi:type="xsd:boolean">0</useFixedSchedule>
            <includeNOI xsi:type="xsd:boolean">0</includeNOI>
            <includeTags xsi:type="xsd:boolean">0</includeTags>
            <includeExtScheduleId xsi:type="xsd:boolean">0</includeExtScheduleId>
         </GetSchedulesV3>
      </uri:wsdlGetSchedulesV3>
   </soapenv:Body>
</soapenv:Envelope>`;

  return {
    url: SOAP_URL,
    method: "post",
    contentType: "text/xml; charset=utf-8",
    headers: { SOAPAction: "wsdlGetSchedulesV3" },
    payload: soapBody,
    muteHttpExceptions: true
  };
}


// --------------------------
// Parse schedule SOAP response → shifts array
// String-based parser — avoids XmlService DOM overhead on large responses
// --------------------------
function parseScheduleResponse(responseText) {
  const shifts = [];
  try {
    const schedulesContent = getTagContent(responseText, "schedules");
    if (!schedulesContent) return shifts;

    for (const itemBlock of extractItemBlocks(schedulesContent)) {
      // Split off subShifts before extracting main fields to avoid tag name collisions
      const ssIdx   = itemBlock.indexOf("<subShifts");
      const main    = ssIdx >= 0 ? itemBlock.slice(0, ssIdx) : itemBlock;
      const subXml  = ssIdx >= 0 ? itemBlock.slice(ssIdx) : "";

      const subContent = getTagContent(subXml, "subShifts");
      const subShifts  = subContent
        ? extractItemBlocks(subContent).map(s => ({
            categoryId:   tagVal(s, "categoryId"),
            categoryName: tagVal(s, "categoryName"),
            begTime:      tagVal(s, "begTime"),
            endTime:      tagVal(s, "endTime")
          }))
        : [];

      shifts.push({
        badgeNo:      tagVal(main, "badgeNo"),
        scheduleId:   tagVal(main, "scheduleId"),
        begTime:      tagVal(main, "begTime"),
        endTime:      tagVal(main, "endTime"),
        hours:        tagVal(main, "hours"),
        section:      tagVal(main, "section"),
        categoryId:   tagVal(main, "categoryId"),
        categoryName: tagVal(main, "categoryName"),
        comment:      tagVal(main, "comment"),
        begBreak:     tagVal(main, "begBreak"),
        endBreak:     tagVal(main, "endBreak"),
        subShifts
      });
    }
  } catch (e) {
    Logger.log("Failed to parse schedule response: " + e);
  }
  return shifts;
}

/** Return the text content between the first matching open/close tag pair. */
function getTagContent(xml, tag) {
  const open  = xml.indexOf("<" + tag);
  if (open < 0) return null;
  const start = xml.indexOf(">", open) + 1;
  const end   = xml.indexOf("</" + tag + ">", start);
  return end >= 0 ? xml.slice(start, end) : null;
}

/** Split content into top-level <item>…</item> blocks, handling nesting. */
function extractItemBlocks(content) {
  const blocks = [];
  let depth = 0, start = -1, i = 0;
  while (i < content.length) {
    if (content[i] === "<") {
      if (content[i + 1] === "/" && content.slice(i + 2, i + 7) === "item>") {
        depth--;
        if (depth === 0 && start >= 0) {
          blocks.push(content.slice(start, i + 7));
          start = -1;
        }
        i += 7;
        continue;
      }
      if (content.slice(i + 1, i + 5) === "item" &&
          (content[i + 5] === ">" || content[i + 5] === " ")) {
        if (depth === 0) start = i;
        depth++;
      }
    }
    i++;
  }
  return blocks;
}

/** Extract the trimmed text value of the first matching tag. */
function tagVal(xml, tag) {
  const m = xml.match(new RegExp("<" + tag + "(?:\\s[^>]*)?>([^<]*)<\\/" + tag + ">"));
  return m ? m[1].trim() : "";
}


// --------------------------
// Determine which breaks to create — pure logic, no network calls
// --------------------------
function determineBreaks(shifts, date) {
  const breaksToCreate = [];

  // Group shifts by employee
  const byEmployee = {};
  for (const shift of shifts) {
    if (!byEmployee[shift.badgeNo]) byEmployee[shift.badgeNo] = [];
    byEmployee[shift.badgeNo].push(shift);
  }

  for (const [badgeNo, empShifts] of Object.entries(byEmployee)) {
    // Filter out exempt shift types
    const eligibleShifts = empShifts.filter(s => !EXEMPT_CATEGORY_IDS.includes(s.categoryId));
    if (eligibleShifts.length === 0) {
      Logger.log(`Employee ${badgeNo}: all shifts are exempt, skipping`);
      continue;
    }

    // Only handle employees with a shift that is in progress or still to come.
    // Shifts ending after midnight (end <= start) count as ending the next day.
    if (SKIP_FINISHED_SHIFTS) {
      const lastEndMin = Math.max(...eligibleShifts.map(s => {
        const beg = timeToMinutes(s.begTime);
        const end = timeToMinutes(s.endTime);
        return end <= beg ? end + 24 * 60 : end;
      }));
      if (hasEnded(date, lastEndMin)) {
        Logger.log(`Employee ${badgeNo}: all shifts on ${date} have already ended, skipping`);
        continue;
      }
    }

    // Sum total hours across eligible shifts only
    const totalHours = eligibleShifts.reduce((sum, s) => sum + parseFloat(s.hours || 0), 0);
    const breakMinutes = breakDurationMinutes(totalHours);
    Logger.log(`Employee ${badgeNo} | total hours: ${totalHours} | shifts: ${empShifts.length}`);

    if (totalHours < MIN_HOURS_FOR_BREAK) {
      Logger.log(`Skipping: under ${MIN_HOURS_FOR_BREAK} hours`);
      continue;
    }

    // Gap rule: any gap between two of the employee's shifts (even 1 minute) means no break.
    if (hasGapBetweenShifts(eligibleShifts)) {
      Logger.log(`Employee ${badgeNo}: gap between shifts, no break added`);
      continue;
    }


    // Route (Extra Time) threshold rule:
    // If the employee is only over 6h because of a Route (Extra Time) shift,
    // skip break creation unless that shift is longer than 30 minutes.
    const routeExtraShifts = eligibleShifts.filter(s => s.categoryId === ROUTE_EXTRA_TIME_CATEGORY_ID);
    if (routeExtraShifts.length > 0) {
      const hoursWithoutRouteExtra = eligibleShifts
        .filter(s => s.categoryId !== ROUTE_EXTRA_TIME_CATEGORY_ID)
        .reduce((sum, s) => sum + parseFloat(s.hours || 0), 0);
      if (hoursWithoutRouteExtra <= MIN_HOURS_FOR_BREAK) {
        const routeExtraMinutes = routeExtraShifts.reduce(
          (sum, s) => sum + (timeToMinutes(s.endTime) - timeToMinutes(s.begTime)), 0
        );
        Logger.log(`Employee ${badgeNo}: Route (Extra Time) = ${routeExtraMinutes} min`);
        if (routeExtraMinutes <= 30) {
          Logger.log("Skipping: Route (Extra Time) caused the >6h but is 30 min or under");
          continue;
        }
      }
    }

    // Weekstart + Route rule:
    // If the employee has a Route and is only at 6 h or more because of a Weekstart,
    // no break is added (accepted: this specific mix stays non-compliant).
    const weekstartRecords = eligibleShifts.filter(s => s.categoryId === WEEKSTART_CATEGORY_ID);
    let weekstartHours = weekstartRecords.reduce((sum, s) => sum + parseFloat(s.hours || 0), 0);
    for (const s of eligibleShifts) {
      if (s.categoryId === WEEKSTART_CATEGORY_ID) continue;   // already counted as a record
      for (const sub of s.subShifts) {
        if (sub.categoryId !== WEEKSTART_CATEGORY_ID) continue;
        const beg = timeToMinutes(sub.begTime);
        const end = timeToMinutes(sub.endTime);
        weekstartHours += (end <= beg ? end + 24 * 60 - beg : end - beg) / 60;
      }
    }
    if (weekstartHours > 0) {
      const hasRoute = eligibleShifts.some(s =>
        s.categoryId === ROUTE_EXTRA_TIME_CATEGORY_ID ||
        (s.categoryName || "").includes("Route (") ||
        s.subShifts.some(sub => (sub.categoryName || "").includes("Route ("))
      );
      const hoursWithoutWeekstart = totalHours - weekstartHours;
      Logger.log(`Employee ${badgeNo}: Weekstart = ${weekstartHours.toFixed(2)} h, route = ${hasRoute}, without weekstart = ${hoursWithoutWeekstart.toFixed(2)} h`);
      if (hasRoute && hoursWithoutWeekstart < MIN_HOURS_FOR_BREAK - 1e-9) {
        Logger.log("Skipping: Weekstart pushed a Route employee over 6h (accepted non-compliant mix)");
        continue;
      }
    }

    // If any shift already has a break, the employee is covered — skip entirely
    const noBreak = (t) => !t || t === "00:00:00";
    if (eligibleShifts.some(s => !noBreak(s.begBreak) && !noBreak(s.endBreak))) {
      Logger.log(`Employee ${badgeNo}: already has a break, skipping`);
      continue;
    }

    // Quality control / Driver feedback shifts never carry the break
    const breakCandidates = eligibleShifts.filter(s => !isNoBreakShift(s.categoryName));
    if (breakCandidates.length < eligibleShifts.length) {
      Logger.log(`Employee ${badgeNo}: ${eligibleShifts.length - breakCandidates.length} Quality control / Driver feedback shift(s) excluded from break placement`);
    }
    if (breakCandidates.length === 0) {
      Logger.log(`Employee ${badgeNo}: no shift left that can carry a break, skipping`);
      continue;
    }

    // Pick the longest remaining shift as the default target for the break
    const longest = breakCandidates.reduce((a, b) =>
      parseFloat(a.hours || 0) >= parseFloat(b.hours || 0) ? a : b
    );
    Logger.log(`Employee ${badgeNo}: longest shift ${longest.begTime}-${longest.endTime} (${longest.hours}h)`);

    // --- Locate Task / Route blocks ---
    // Option A: subshifts within the longest shift record
    let taskSub  = null;
    let routeSub = null;
    for (const sub of longest.subShifts) {
      Logger.log(`  Subshift: ${sub.categoryName}, ${sub.begTime}-${sub.endTime}`);
      if (isNoBreakShift(sub.categoryName)) continue;
      if (sub.categoryName.includes("Route (")) routeSub = sub;
      else taskSub = sub;
    }

    // Option B: separate shift records for each block
    let routeShiftRecord = null;
    let taskShiftRecord  = null;
    if (!taskSub || !routeSub) {
      for (const s of breakCandidates) {
        if (s.categoryName && s.categoryName.includes("Route (")) routeShiftRecord = s;
        else taskShiftRecord = s;
      }
    }

    const hasSubshiftSplit = taskSub && routeSub;
    const hasSeparateSplit = !hasSubshiftSplit && taskShiftRecord && routeShiftRecord;

    // --- Determine break placement ---
    let breakStartMin, breakEndMin;
    let targetShift = longest;

    if (hasSubshiftSplit || hasSeparateSplit) {
      const routeStart   = timeToMinutes(hasSubshiftSplit ? routeSub.begTime   : routeShiftRecord.begTime);
      const routeEnd     = timeToMinutes(hasSubshiftSplit ? routeSub.endTime   : routeShiftRecord.endTime);
      const taskStart    = timeToMinutes(hasSubshiftSplit ? taskSub.begTime    : taskShiftRecord.begTime);
      const taskEnd      = timeToMinutes(hasSubshiftSplit ? taskSub.endTime    : taskShiftRecord.endTime);
      const routeMinutes = routeEnd - routeStart;

      if (routeMinutes >= 6 * 60) {
        // Route is 6 h or more: break at the midpoint of the route block
        Logger.log(`  Route block ${routeMinutes} min (≥6 h) → break at route midpoint`);
        breakEndMin   = Math.floor((routeStart + routeEnd) / 2);
        breakStartMin = breakEndMin - breakMinutes;
        if (hasSeparateSplit) targetShift = routeShiftRecord;
      } else {
        // Route is under 6 h: break at the Task/Route transition
        Logger.log(`  Route block ${routeMinutes} min (<6 h) → break at Task/Route transition`);
        if (routeStart > taskStart) {
          // Task BEFORE Route: break ends at task end (falls within task)
          breakEndMin   = taskEnd;
          breakStartMin = breakEndMin - breakMinutes;
          if (hasSeparateSplit) targetShift = taskShiftRecord;
        } else {
          // Route BEFORE Task: break starts at task start (falls within task)
          breakStartMin = taskStart;
          breakEndMin   = breakStartMin + breakMinutes;
          if (hasSeparateSplit) targetShift = taskShiftRecord;
        }
      }
    } else {
      // No Task/Route split found: break at the midpoint of the longest shift
      const t1 = timeToMinutes(longest.begTime);
      const t2 = timeToMinutes(longest.endTime);
      breakEndMin   = Math.floor((t1 + t2) / 2);
      breakStartMin = breakEndMin - breakMinutes;
    }

    // Safety: don't start break before the target shift begins
    if (breakStartMin < timeToMinutes(targetShift.begTime)) {
      breakStartMin = timeToMinutes(targetShift.begTime);
      breakEndMin   = breakStartMin + breakMinutes;
    }

    const breakStart = minutesToTime(breakStartMin);
    const breakEnd   = minutesToTime(breakEndMin);
    Logger.log(`Employee ${badgeNo}: scheduling break ${breakStart} - ${breakEnd} on shift ${targetShift.scheduleId}`);
    breaksToCreate.push({ employee: targetShift, breakStart, breakEnd });
  }

  return breaksToCreate;
}


// --------------------------
// Build break update request object — no network call
// --------------------------
function buildBreakRequest(breaksToCreate, date, apiKey) {
  const shiftsXml = breaksToCreate.map(({ employee, breakStart, breakEnd }) => {
    const { scheduleId, badgeNo, section, categoryId, begTime, endTime, comment } = employee;
    return `            <Shift xsi:type="flex:Shift">
                <scheduleId xsi:type="xsd:string">${scheduleId}</scheduleId>
                <badgeNo xsi:type="xsd:string">${badgeNo}</badgeNo>
                <shiftCategoryId xsi:type="xsd:integer">${categoryId}</shiftCategoryId>
                <begDate xsi:type="xsd:string">${date}</begDate>
                <begTime xsi:type="xsd:string">${begTime}</begTime>
                <begBreak xsi:type="xsd:string">${breakStart}</begBreak>
                <endBreak xsi:type="xsd:string">${breakEnd}</endBreak>
                <endDate xsi:type="xsd:string">${date}</endDate>
                <endTime xsi:type="xsd:string">${endTime}</endTime>
                <sectionId xsi:type="xsd:string">${section}</sectionId>
                <comment xsi:type="xsd:string">${comment}</comment>
            </Shift>`;
  }).join("\n");

  const soapBody = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"
                  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
                  xmlns:xsd="http://www.w3.org/2001/XMLSchema"
                  xmlns:uri="uri:FlexForce"
                  xmlns:soapenc="http://schemas.xmlsoap.org/soap/encoding/">
   <soapenv:Header/>
   <soapenv:Body>
      <uri:wsdlUpdateShifts soapenv:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
         <apiKey xsi:type="xsd:string">${apiKey}</apiKey>
         <Shifts xsi:type="flex:Shifts" soapenc:arrayType="flex:Shift[${breaksToCreate.length}]"
            xmlns:flex="https://api.quinyx.com/soap/FlexForce">
${shiftsXml}
         </Shifts>
      </uri:wsdlUpdateShifts>
   </soapenv:Body>
</soapenv:Envelope>`;

  return {
    url: SOAP_URL,
    method: "post",
    contentType: "text/xml; charset=utf-8",
    payload: soapBody,
    muteHttpExceptions: true
  };
}


// --------------------------
// Time helpers
// --------------------------

/** True if there is any gap between the given shifts (start/end in HH:MM:SS, end before start = next day). */
function hasGapBetweenShifts(shifts) {
  const intervals = shifts.map(s => {
    const beg = timeToMinutes(s.begTime);
    let end = timeToMinutes(s.endTime);
    if (end <= beg) end += 24 * 60;
    return { beg, end };
  }).sort((a, b) => a.beg - b.beg);
  let maxEnd = -Infinity;
  for (let i = 0; i < intervals.length; i++) {
    if (i > 0 && intervals[i].beg > maxEnd) return true;
    maxEnd = Math.max(maxEnd, intervals[i].end);
  }
  return false;
}

/** Break length in minutes for the given worked hours, from BREAK_TIERS. */
function breakDurationMinutes(totalHours) {
  const tier = BREAK_TIERS.find(t => totalHours >= t.minHours);
  return tier ? tier.minutes : 0;
}

/** True for shift types that must never carry the break (Quality control, Driver feedback). */
function isNoBreakShift(categoryName) {
  const name = (categoryName || "").toLowerCase();
  return NO_BREAK_SHIFT_NAMES.some(n => name.includes(n.toLowerCase()));
}

/** True if the given date + end time (minutes since midnight) is at or before now (script time zone). */
function hasEnded(date, endMinutes) {
  const now   = new Date();
  const tz    = Session.getScriptTimeZone();
  const today = Utilities.formatDate(now, tz, "yyyy-MM-dd");
  if (date < today) return true;
  if (date > today) return false;
  return endMinutes <= timeToMinutes(Utilities.formatDate(now, tz, "HH:mm:ss"));
}

/** "HH:MM:SS" → total minutes */
function timeToMinutes(timeStr) {
  const [h, m, s] = timeStr.split(":").map(Number);
  return h * 60 + m + (s || 0) / 60;
}

/** total minutes → "HH:MM:SS" */
function minutesToTime(totalMinutes) {
  const h = Math.floor(totalMinutes / 60);
  const m = Math.floor(totalMinutes % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`;
}




// --------------------------
// Diagnostics — read-only, sends NO updates to Quinyx
// Run manually from Apps Script and read the log.
// --------------------------
function debugShiftNames() {
  const DEBUG_DATE = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
  const hubKeys = getHubApiKeys();
  const responses = UrlFetchApp.fetchAll(hubKeys.map(h => buildScheduleRequest(DEBUG_DATE, h.apiKey)));

  responses.forEach((resp, idx) => {
    const hub = hubKeys[idx].hub;
    const shifts = parseScheduleResponse(resp.getContentText());
    const emptyName = shifts.filter(s => !s.categoryName).length;
    Logger.log(`${hub} | ${DEBUG_DATE}: ${shifts.length} shift(s), ${emptyName} without a top-level categoryName`);

    const categories = {};
    shifts.forEach(s => { categories[s.categoryId] = s.categoryName || "(empty)"; });
    Logger.log(`${hub} | categoryId -> categoryName: ${JSON.stringify(categories)}`);

    shifts.forEach(s => {
      let minutes = timeToMinutes(s.endTime) - timeToMinutes(s.begTime);
      if (minutes <= 0) minutes += 24 * 60;
      if (minutes <= 30 || isNoBreakShift(s.categoryName)) {
        Logger.log(`${hub} | short/QC shift: employee ${s.badgeNo}, categoryId ${s.categoryId}, name "${s.categoryName}", ${s.begTime}-${s.endTime}, break ${s.begBreak || "-"}-${s.endBreak || "-"}`);
      }
    });
  });
}
