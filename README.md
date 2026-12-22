# nl_break_creation_Quinyx

Creates automatic breaks for NL hubs in Quinyx. Google Apps Script (`Code.gs`), same flow as the BE version: fetch schedules, decide per employee where the break goes, send the break updates.

## Setup

1. Create a new Apps Script project and paste `Code.gs`.
2. Project Settings → Script Properties → add `QUINYX_API_KEYS` with a JSON array of API keys, e.g. `["key-one","key-two"]`.
3. Fill in every `TODO` in the config block (see below) and confirm the rules.
4. Run `debugShiftNames()` manually to read the NL category IDs and names from the log (read-only, sends no updates).
5. Test with `runBreakCreator()` before adding a time-driven trigger.

## Open items before go-live

- [ ] `MIN_HOURS_FOR_BREAK` (5.5) and `BREAK_DURATION_MINUTES` (30): confirm with HR/legal for NL. A second tier for shifts over 10 hours is not implemented.
- [ ] `EXEMPT_CATEGORY_IDS`: fill with NL category IDs.
- [ ] `ROUTE_EXTRA_TIME_CATEGORY_ID` and `WEEKSTART_CATEGORY_ID`: fill in, or confirm NL has no such shift types. Until then the placeholders never match, so those rules are inactive.
- [ ] `NO_BREAK_SHIFT_NAMES`: confirm the shift names exist in NL.
- [ ] Route-block placement rule (6 h or more → midpoint) and the Route/Weekstart name matching are carried over from the BE version; check whether they apply in NL.
