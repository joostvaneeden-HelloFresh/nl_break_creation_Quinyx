# nl_break_creation_Quinyx

Creates automatic breaks for NL hubs in Quinyx. Google Apps Script (`Code.gs`), same flow as the BE version: fetch schedules, decide per employee where the break goes, send the break updates.

## Setup

1. Create a new Apps Script project and paste `Code.gs`.
2. Project Settings → Script Properties → add `QUINYX_API_KEYS` as a JSON object of hub name → API key, e.g. `{"Diemen":"key-for-diemen"}`. The script runs the hubs listed in `ACTIVE_HUBS` (currently `["Diemen"]`).
3. Fill in every `TODO` in the config block (see below) and confirm the rules.
4. Run `debugShiftNames()` manually to read the NL category IDs and names from the log (read-only, sends no updates).
5. Test with `runBreakCreator()` before adding a time-driven trigger.

## Open items before go-live

- [ ] Break rule (`MIN_HOURS_FOR_BREAK` = 6, `BREAK_TIERS`): 6 h or more → 30 min; 10.5 h or more → 45 min. Simple first version; confirm with HR/legal. Between 6 h and 10.5 h the 30-minute break applies.
- [ ] Hub Diemen: `section` is still hard-coded as `"0"` in the schedule request. Confirm this is correct for Diemen.
- [x] `EXEMPT_CATEGORY_IDS`: Operator (non-flex) `711251`, Operator (flex) `418207` and Hub managers `839505` are excluded (rc, Diemen). Confirm that operators should get no break.
- [ ] `ROUTE_EXTRA_TIME_CATEGORY_ID` and `WEEKSTART_CATEGORY_ID`: fill in, or confirm NL has no such shift types. Until then the placeholders never match, so those rules are inactive.
- [ ] `NO_BREAK_SHIFT_NAMES`: confirm the shift names exist in NL.
- [x] Gap rule: any gap (even 1 minute) between two of an employee's shifts on the day means no break.
- [ ] Route-block placement rule (6 h or more → midpoint) and the Route/Weekstart name matching are carried over from the BE version; check whether they apply in NL.
