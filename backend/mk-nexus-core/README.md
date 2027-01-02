# MK Nexus Core Backend — Security Fixes

This mirrors the Apps Script project behind `assets/js/api/config.js`'s
`baseUrl` (the Geo Intelligence backend — login, boundaries, KPIs, users,
audit log). Paste these files into that project's Apps Script editor,
replacing the existing ones of the same name. Files not listed here
(anything besides config/auth/permissions/response/router/validation/audit
— e.g. wherever `readSheetAsObjects_`, `appendRowFromObject_`,
`sanitizeString_`, `sanitizeObject_`, `AppError_`, `logError_`,
`logWarning_`, `generateId_`, `updateLastLogin_`, and the individual
`handleGet*_`/`handleCreate*_`/etc. handlers live — weren't shared for
this review, so they're untouched and not included here.

## Live season — Daily report (latest)

New file **`season.gs`** (needs `geo-data.gs`) + small additions to
`config.gs` (two `SHEETS`, three `ACTIONS`) and `router.gs` (three routes).
Frontend: `assets/js/modules/season-gate.js` (loads the rest on first use),
`assets/js/core/data/season-shapes.js`, `assets/js/core/data/season-store.js`,
`assets/js/modules/season-report.js`, `assets/js/modules/season-forms.js`.

| Action | Who | What |
|---|---|---|
| `getSeason` (`?season=`) | Admin | departments/areas/farmers + every daily figure |
| `saveSeasonUnits` (POST) | Admin | the season's list; a unit with figures can be closed, not deleted |
| `saveSeasonDaily` (POST) | Admin | plan/actual/trucks/sugar %/tare % per unit per day, all-or-nothing |

Two sheets are created on the first save: `Season_Units`, `Season_Daily`.
Campaign to date is always the sum of the daily rows; sugar and tare are
averages weighted by tons. `Season_Daily` got two columns at its end, `Sugar`
and `Tare`: an existing sheet gets their titles on the next save. That change
is only in `season.gs`.

**To deploy:** add `season.gs`, paste the updated `config.gs` and
`router.gs`, then **Deploy → Manage deployments → Edit → New version**.

## Geo data — one-request load + data entry

New file **`geo-data.gs`** + small additions to `config.gs`
(`SHEETS.KPI_HISTORY`, `ACTIONS.GET_GEO_BUNDLE`/`SAVE_KPIS`) and
`router.gs` (two routes). Frontend: `assets/js/modules/geo-data-center.js`,
`assets/js/core/data/kpi-store.js`, `assets/js/core/data/boundaries.js`.

| Action | Who | What |
|---|---|---|
| `getGeoBundle` | Admin | names + shapes + KPIs + history in one response (was ~75 requests) |
| `saveKPIs` (POST, `entries: [...]`) | Admin | the "Enter data" screen; every row is checked before any is written |

`KPI` keeps its current columns; missing ones are added at the end.
`KPI_History` is created on the first save: one row per region per day,
which is what the trend line is drawn from.

**To deploy:** add `geo-data.gs` to the Apps Script project, paste the
updated `config.gs` and `router.gs`, then **Deploy → Manage deployments →
Edit → New version** (same `/exec` URL). Until then the module still opens
using the old actions, and "Enter data" keeps figures as a draft on the
device and says so.

## Family phones — Operations module

New file **`family-phones.gs`** + small additions to `config.gs`
(`SHEETS.FAMILY_PHONES`, four `ACTIONS`, `ENTITY_TYPES.FAMILY_PHONE`) and
`router.gs` (four routes). Frontend: `assets/js/modules/operations.js`.

Each engineer registers the Etisalat Family lines they took through the
company. Only the phone number is typed; the owner comes from the
session (`context.user`), never from the request.

```
Family_Phones   ID | UserID | EngineerID | Name | Phone | CreatedAt   <- auto-created
```

| Action | Who | What |
|---|---|---|
| `getMyFamilyPhones` | any account | the caller's own numbers |
| `addFamilyPhones` (POST, `phones: [...]`) | any account | add numbers — all-or-nothing |
| `deleteFamilyPhone` (POST, `id`) | any account | delete one of the caller's own |
| `getFamilyPhonesReport` | Admin | every number (Excel export) |

Rules, checked server-side (the frontend repeats them only for instant
feedback): exactly 11 digits starting with `011`; at most **10 per
engineer in total**; a number can be registered once company-wide.
Arabic-Indic digits (`٠١١…`) are accepted and converted. The Phone column
is text-formatted so Sheets keeps the leading 0.

**To deploy:** add `family-phones.gs` to the Apps Script project, paste
the updated `config.gs` and `router.gs`, then **Deploy → Manage
deployments → Edit → New version** (keeps the same `/exec` URL, so
`api/config.js` needs no change). Until then, the module shows
"الخادم لسه محتاج تحديث".

## Org Chart is the single source of truth (read this first)

**The Users sheet is now descriptive only** (name, username, email, role,
`EngineerID`, optional `AttendanceName`, active flag). *Who manages which
administration, and which engineers work which region, is no longer stored
on Users at all* — it lives in a new **`Org_Assignments`** sheet that only
the Org Chart tool writes to. This supersedes the `SectorID`/`ManagerID`/
`OrgAdministrationID`/`OrgRegionID` wiring described further down (those
sections are kept for history and marked *superseded*).

```
Org_Sectors          ID | Name | CreatedAt | UpdatedAt
Org_Administrations  ID | Name | SectorID | CreatedAt | UpdatedAt
Org_Regions          ID | Name | AdministrationID | CreatedAt | UpdatedAt
Org_Assignments      ID | UserID | Level | NodeID | CreatedAt      <- NEW, auto-created
                     Level = sector | administration | region
```

- **sector** = the sector's head · **administration** = that administration's
  manager(s) · **region** = the engineers of that region. A region has many
  engineers, but a person is the engineer of only **one** region (assigning
  them to another moves them).
- **A user's `Role` grants nothing here** — it is just a job title. An
  "Engineer" can be an administration's manager; what they see comes only
  from the position the Org Chart gives them.

### Who sees whose Expenses / Rent / Attendance
Computed **server-side** by the new `getMyScope` action (any signed-in
account) from the Org Chart:

| Position | Sees the data of |
|---|---|
| Administration manager | the engineers of that administration's regions |
| Sector head | the engineers of every region in every administration of the sector |
| Admin | everyone (plus a list of active Engineer/Supervisor accounts not placed anywhere) |
| anyone else | nobody (they only ever see their own entries) |

Rent/Expenses match a report row to a person by **`EngineerID`**; Attendance
matches a fingerprint row by **name** (`AttendanceName` if filled in,
otherwise the full name). Login now returns `managesTeam` + `positions`
(replacing `sectorId`), which is what unlocks the Report tabs and the
Attendance module for a manager.

### Routes
| Action | Who | |
|---|---|---|
| `getMyScope` | any signed-in account | the caller's positions + team |
| `getOrgStructure` | Admin (was Manager+) | tree + all placements |
| `assignOrgMember` / `unassignOrgMember` | Admin | `{ userId, level, nodeId }` |
| `getTeamDirectory` | — removed — | replaced by `getMyScope` |

### Deploy checklist
1. Paste `config.gs`, `router.gs`, `auth.gs`, `users.gs`, `directory.gs`,
   `org-structure.gs` into the Apps Script project and **redeploy** the web
   app (new version).
2. Run **`runOneTimeOrgMigration_()`** once from the editor. It copies
   anything the old Org Chart wrote onto Users rows
   (`OrgRegionID`/`OrgAdministrationID`, and `SectorID` on Section Manger
   rows) into `Org_Assignments`. Safe to re-run.
3. Open **Org Chart** and finish the layout: regions under administrations,
   each administration's manager, each region's engineers. The "Everyone"
   panel lists anyone not placed yet; a member with no `EngineerID` is
   flagged (Rent/Expenses can't match them).
4. Optional clean-up of the Users sheet — the columns `SectorID`,
   `ManagerID`, `OrgAdministrationID`, `OrgRegionID` are no longer read or
   written anywhere and can be deleted (after step 2). **Leave**
   `GovernorateID`/`AdministrationID`/`DistrictID` alone — they belong to
   Geo Intelligence.
5. Optional: add an `AttendanceName` column to Users for anyone whose
   fingerprint-device name differs from their full name. Admin's Attendance
   view lists fingerprint names that match nobody, to make those easy to spot.

### Also fixed on the way
- `getUsers` didn't return `FullName`, `EngineerID` or the geo IDs, so the
  Org Chart and Settings showed blank names and (worse) **editing a user in
  Settings wrote blanks back over `EngineerID` and the geo IDs**. They are
  now returned.
- The old Org Chart could never show who sat where: it filtered `getUsers`
  rows by placement columns that `getUsers` never returned.
- Deleting a user now also removes their placements; deleting an
  administration/sector removes its manager/head assignment; deleting a
  region is still refused while it has engineers.

---

## What changed and why

### `auth.gs` — Critical: plaintext passwords
The live `Users` sheet was storing passwords in **plain text** in the
`PasswordHash` column and comparing them with a direct string
equality check, despite the file's own header comment claiming SHA-256
hashing and an unused `hashPassword_()` sitting right there. Anyone with
read access to the sheet could read every user's real password.

Fixed with a **self-healing migration**: `verifyPassword_()` still
accepts a legacy plaintext row (so nobody gets locked out on deploy),
and the instant a login succeeds, `upgradePasswordIfNeeded_()` hashes
that password with a fresh per-user salt and overwrites the plaintext —
automatically, no user action needed.

**Recommended one-time step:** open this project in the Apps Script
editor, select `runOneTimePasswordMigration_` from the function
dropdown, and click Run once. This hashes every user immediately
instead of waiting for each person's next login. Safe to run more than
once (it skips anyone already migrated) and safe to leave in the
project permanently afterward.

No manual sheet changes needed — a `Salt` column is added to `Users`
automatically the first time it's needed.

### `auth.gs` — Critical (found later): the migration above never actually ran
The fix above was correct in design but broken in practice: every place
in this file that identified a user row — `safeUser.id`,
`updateLastLogin_()`, and `setUserPasswordFields_()` (the migration's
own write step) — read/looked up a column called **`UserID`**. That
column doesn't exist anywhere in the real `Users` sheet; its ID column
is named plain **`ID`**. `readSheetAsObjects_` keys its objects by the
sheet's actual headers, so `user.UserID` was always `undefined`, and
`setUserPasswordFields_()`'s `headers.indexOf('UserID')` was always
`-1` — which made it throw ("Users sheet is missing a UserID or
PasswordHash column.") on *every single login*, silently caught and
logged by `upgradePasswordIfNeeded_()`'s try/catch. Net effect: the
plaintext-password fix above never once succeeded since it was written
— passwords have stayed in plain text this whole time despite this
file (and this README) describing it as fixed.

Fixed by changing every `UserID` reference in this file to `ID`,
matching the sheet's real column. **Run `runOneTimePasswordMigration_`
again** after redeploying this fix — it's safe to run repeatedly, and
this time it will actually hash everyone instead of throwing.

This also means `safeUser.id` (used by the audit log, and now by
`directory.gs`'s Manager-level report scoping — see "Role management
update" below) was silently empty for every session until now.

### `auth.gs` — Critical (found later still): `setUserPasswordFields_` threw "Invalid argument: id"
Even after the `ID` fix above, running `runOneTimePasswordMigration_`
threw `Exception: Invalid argument: id` at
`SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID)`. This project is bound
directly to the Users spreadsheet (opened via that Sheet's own
**Extensions > Apps Script**, not a standalone script), so
`CONFIG.SPREADSHEET_ID` — sourced from a Script Property that was never
set — was always empty; every *other* function in this codebase reads
the sheet via `readSheetAsObjects_()`, which apparently never needed
that property (it must resolve the bound spreadsheet a different way).
`setUserPasswordFields_` was the one place still hardcoded to
`openById(CONFIG.SPREADSHEET_ID)` specifically. Fixed to try
`SpreadsheetApp.getActiveSpreadsheet()` first (works immediately for a
bound script, no Script Property needed) and fall back to
`openById(CONFIG.SPREADSHEET_ID)` only if that's ever `null` (a
standalone deployment). No Script Property setup needed after this fix.

### `auth.gs` — added `EngineerID` to the login response
`handleLogin_`'s `safeUser` now includes `engineerId` (from a new,
optional `EngineerID` column on the `Users` sheet). `modules/rent.js` and
`modules/expenses.js` use this to fill in the engineer's ID automatically
once they're logged into the shell, instead of asking them to type their
numeric ID by hand on every visit with no way to verify it's really
them. **To wire someone up: add their numeric engineer ID (matching
whatever Rent/Expenses' own sheets use, e.g. `1001777`) in a new
`EngineerID` column on their row in `Users`.** Leave it blank for
accounts that aren't a specific engineer (admins, etc.) — those two
modules fall back to the old manual field exactly as before when it's
empty.

### `auth.gs` — added `handleLogout_`
There was previously no way to invalidate a session token before its
8-hour TTL expired — the old frontend "logout" only cleared the token
client-side, leaving it valid server-side for up to 8 more hours if it
had ever leaked. `logout` is now a real action (see `router.gs`) that
removes the token from `CacheService` immediately.

**Frontend pairing:** the `canal-sugar-gis-portal` repo's
`assets/js/api/config.js`/`client.js` should add `'logout'` to their
action lists (GET is fine — no request body needed, just the token
already sent as a query param) and `app.js`'s `logout()` should call it
before clearing local storage. Say the word and I'll wire that up too.

### `router.gs` — Critical: temporary public routes
8 read actions (`getGovernorates`, `getAdministrations`, `getDistricts`,
`getZones`, `getPolygon`, `getKPIs`, `getPresentation`, `getSettings`)
shipped with `roles: null` — fully public, no session required at all —
under a comment explicitly labeling it `TEMPORARY DEV CONFIGURATION...
revert before production deploy`. All 8 now require at least `VIEWER`.
If the frontend is still being smoke-tested against live data without
a logged-in session anywhere, that will now 401 — expected, and the
fix for that is logging in, not reopening these routes.

### `config.gs`
Added the `LOGOUT` action constant and `AUDIT_ACTIONS.LOGOUT` (`auth.gs`
logs a `LOGOUT` audit entry symmetrically with the existing `LOGIN` one).

### `permissions.gs`, `response.gs`, `validation.gs`
Reviewed, no issues found — included here unchanged so this folder is a
complete, consistent copy of the project. `permissions.gs`'s hierarchy
check fails closed on an unrecognized role (ranks `-1`); `response.gs`
already never leaks stack traces to the client; `validation.gs`'s
writes all go through `Range#setValue`/`appendRow`, not user-input-built
formulas, so no injection risk found there.

### `audit.gs`
Unchanged functionally — see the header comment for a low-severity,
not-currently-exploitable formula-injection note (Sheets can interpret
a cell value starting with `=`/`+`/`-`/`@` as a formula on some write
paths; `entry.user` here is always the caller's own already-
authenticated username, not free-form attacker input, so this is a
"watch if the trust model ever changes" note, not an active bug).

## Role management update (module/sector access matrix)

### `config.gs` — roles realigned to the real Users sheet
`CONFIG.ROLES`/`ROLE_HIERARCHY` used to be `Administrator`/`Manager`/
`Viewer` — three values that don't exist anywhere in the live `Users`
sheet. Every real login therefore ranked **-1** ("unrecognized role")
in `getRoleRank_()` and got `FORBIDDEN` on every protected route. Now
`Admin` / `Section Manger` (that spelling is the sheet's own, not a
typo introduced here) / `Manager` / `Engineer` / `Supervisor`, ordered
lowest → highest as `Supervisor < Engineer < Manager < Section Manger <
Admin`. Added `GET_TEAM_DIRECTORY: 'getTeamDirectory'` to `ACTIONS`.

### `permissions.gs` — added `normalizeRole_()`
The sheet mixes casing for the same role (`Manager`/`manager`,
`Engineer`/`engineer`, `Supervisor`/`supervisor`). `getRoleRank_()` does
an exact-string `indexOf`, so without normalizing first, half of those
rows would still rank -1 despite the fix above. `normalizeRole_()`
case-insensitively maps a raw sheet value to one of the five canonical
strings (checked in an order where `Section Manger`/`Admin` win before
the plainer `manager` substring match); called once at login (see
`auth.gs`) so everything downstream — session, permission checks, audit
log, frontend — sees one consistent value per role.

### `auth.gs` — canonicalized role + added `sectorId` to the session *(superseded — login now returns `managesTeam`/`positions` from the Org Chart; see the top section)*
`handleLogin_`'s `safeUser.role` is now `normalizeRole_(user.Role)`
instead of the raw sheet value. Also added `safeUser.sectorId` (from a
new, optional `SectorID` column on `Users`, same pattern as the
existing `EngineerID` column) — a Section Manger/Manager's own row
carries the sector code they head, and every Engineer/Manager/
Supervisor under them carries that same code on their row. Lets the
frontend scope Rent/Expenses report views to "my sector" instead of
only ever an all-or-nothing admin view.

### `router.gs` — role remap + new route
Every route that required the old `VIEWER`/`MANAGER`/`ADMINISTRATOR`
now requires `ADMIN` (the frontend's Geo Intelligence module — the only
caller of any of these actions today — is Admin-only in the new
module-visibility matrix, so the backend now matches). The one
exception: `changePassword` stays open to `SUPERVISOR` (the lowest
role, i.e. any authenticated account), since every user needs to be
able to change their own password regardless of which modules they can
see. Also added the `getTeamDirectory` route, minimum role `MANAGER`
(so Manager/Section Manger/Admin can call it; Engineer/Supervisor
cannot).

### `directory.gs` — new file *(superseded — now implements `getMyScope`; `getTeamDirectory` is gone, see the top section)*
Implements `handleGetTeamDirectory_`, a lightweight, non-sensitive
roster read (`EngineerID`/`SectorID`/`ManagerID`/`FullName`/canonical
`Role` only — no email, username, or password fields) used by the
Rent/Expenses frontend to cross-reference a report row's `engineerId`
against the current viewer's scope. See the file's header comment for
why this lives on this backend rather than on Rent/Expenses directly
(those two have no login/session concept at all — see their own
READMEs' "Still open" sections).

## Profile photos (avatar.gs — new file)

Added `uploadAvatar`, a self-service action any authenticated account
can call to set/replace its own profile photo (Settings module's
Profile tab — WhatsApp-style "tap your avatar to change it"). Always
writes to the **caller's own** row (`context.user.id` from the
authenticated session, never a client-supplied id) — nobody can
overwrite someone else's photo this way. Saves the image to a
`MK_Nexus_Avatars` Drive folder (shared "anyone with the link", same
trade-off already made for Rent/Expenses' generated PDFs, lower stakes
here since a profile photo isn't PII the way a national ID number is)
and records the resulting URL — via Drive's `thumbnail?id=...&sz=w512`
endpoint, not the classic `uc?export=view&id=...` form (that one now
often redirects to an HTML viewer page instead of serving raw image
bytes, which silently renders as nothing in an `<img>`/background-image
— found live, fixed before this was documented as working) — in a new
`AvatarUrl` column on `Users`
(added automatically the first time it's needed, same as `Salt` was).
`handleLogin_`'s response now includes `avatarUrl` too. No sheet setup
needed — the column appears on first use.

**To wire someone up (two independent columns on `Users`)** *(superseded — placement is now done in the Org Chart tool, not on the Users sheet)*:
- `SectorID` — a whole sector's shared code (e.g. `USR001`). Put the
  same code on every row (Manager, Engineer, Supervisor) that belongs
  to a given Section Manger's sector, including the Section Manger's
  own row. A Section Manger sees every row that shares their code.
- `ManagerID` — **new**. A Manager sees only the engineers *directly
  under them*, narrower than their whole sector. Put the Manager's own
  `ID` (the sheet's own `ID` column, e.g. `USR009` — not their
  `EngineerID`) in this column on every Engineer/Supervisor row they
  personally supervise. Leave it blank for anyone with no specific
  Manager (they're still covered by their Section Manger's `SectorID`
  scoping, just not by any Manager's narrower one). A Manager's own row
  still needs `SectorID` filled in like everyone else in their sector,
  but doesn't need a `ManagerID` of its own.

Leave both blank for accounts with no sector/team concept (Admin).

## Users CRUD (`users.gs` — new file)

Pasted in from the live Apps Script project, which had it but this repo
never did (see the "Files not listed here" note at the top). Fixed two
real bugs on the way in — see the file's own header comment for the
full detail:
- **Critical:** `handleChangePassword_` checked
  `CONFIG.ROLES.ADMINISTRATOR`, a constant that doesn't exist
  (`CONFIG.ROLES.ADMIN` is the real one). `getRoleRank_(undefined)` is
  `-1`, which every real role's rank is always `>=`, so the admin-only
  branch was `true` for literally any logged-in user — anyone could
  reset anyone else's password with no knowledge of the current one.
  Fixed to reference `CONFIG.ROLES.ADMIN`.
- `Active` vs `IsActive` column mismatch — this file wrote/read a column
  called `Active`; `directory.gs`'s report scoping (and login's
  active-account gate in `auth.gs`) reads `IsActive`. Activate/
  Deactivate silently didn't affect scoping or login. Fixed to use
  `IsActive` throughout.
- `handleCreateUser_` also now passes through org/geo placement fields
  (`SectorID`/`ManagerID`/`OrgAdministrationID`/`OrgRegionID`/etc.) the
  same way `handleUpdateUser_` already did — previously a brand-new
  user's placement fields from the Settings "add user" form were
  silently dropped on create, requiring an immediate follow-up
  `updateUser` call to actually set them.

## Org Chart (`org-structure.gs` — new file)

Three new sheets model an organizational reporting hierarchy —
**Sector → Administration → Region** — kept entirely separate from the
geographic Governorate/Administration/District/Agricultural_Zone sheets
above (those are real land boundaries for the GIS map; this is "who
reports to whom", unrelated to geography). Named `Org_Administrations`
specifically to avoid colliding with the already-existing
`Administrations` (geographic) sheet.

**Sheet columns to create by hand** (Admin can then manage rows entirely
from the website's Org Chart tool — no more manual sheet editing):
- `Org_Sectors`: `ID | Name | CreatedAt | UpdatedAt`
- `Org_Administrations`: `ID | Name | SectorID | CreatedAt | UpdatedAt`
- `Org_Regions`: `ID | Name | AdministrationID | CreatedAt | UpdatedAt`

**Wiring a user into the tree** *(superseded — users are now placed through `Org_Assignments` via the Org Chart tool; see the top section)* — two new columns on `Users`, alongside
the existing `SectorID`/`ManagerID` (which keep working unchanged):
- `OrgAdministrationID` — set on a **Manager**'s own row to the
  `Org_Administrations.ID` they head.
- `OrgRegionID` — set on an **Engineer**/**Supervisor**'s row to the
  `Org_Regions.ID` they belong to.
- A **Section Manger** keeps using the existing `SectorID` column,
  now pointing at an `Org_Sectors.ID` instead of a free-text code.

New route `getOrgStructure` (Manager+ read, same gate as
`getTeamDirectory` — the frontend needs the tree to resolve scope, not
just Admins running the tool) returns the three sheets flat; new
`create`/`update`/`delete` routes per level are Admin-only. Every delete
handler refuses to remove a node with children still pointing at it
(an Administration under a Sector, a Region under an Administration, or
a user still on a Region) — reassign or delete those first.
`directory.gs`'s `getTeamDirectory` roster now also carries
`orgAdministrationId`/`orgRegionId` per row for the frontend to
cross-reference.
