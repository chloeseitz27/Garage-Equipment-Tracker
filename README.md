# GET IT

**Garage Equipment Tracker & Inventory Tool**

Inventory organization and tracking tool for the Microsoft Garage in Reston.

Hackathon project.

**This is a findability tool first.** Everything else is secondary to answering
one question quickly: *"Do we have X, and where exactly is it?"*

## Status

The app has search, room-map browsing, item detail, anonymous problem reports,
scheduled equipment maintenance, the Project Assistant, and staff editing. It
runs on Azure Container Apps and deploys from `main` (see [Hosting](#hosting)). The initial location catalog now reflects
the supplied Common and Advanced Makerspace plans; items start empty for real
inventory entry.

See [`docs/specs/`](docs/specs/):

- [`product-spec.md`](docs/specs/product-spec.md) — problem, users, data model, scope
- [`chatbot-spec.md`](docs/specs/chatbot-spec.md) — Project Assistant feature
- [`ai-assistants-spec.md`](docs/specs/ai-assistants-spec.md) — agreed design for a Copilot Studio Teams agent and staff AI (not built)
- [`technical-spec.md`](docs/specs/technical-spec.md) — stack, storage, API, grounding architecture

## Getting started

Requires Node 22+.

```bash
npm install
cp .env.example .env   # optional for a local run, required before demoing
npm run seed           # copy data/seed -> data/runtime
npm run dev            # api on :3001, web on :5173
```

Open http://localhost:5173. The assistant defaults to the **stub provider**, so
the app is fully demoable with no API key and no network. Point
`ASSISTANT_PROVIDER` at `azure-openai` or `github-models` in `.env` to use a
hosted model.

The combined dev command uses prefixed `[api]` and `[web]` logs. Keep
`concurrently` out of `--raw` mode so the two dev servers do not share direct
terminal control, which can garble line breaks and escape sequences on Windows.
The API uses Node's watch mode with the `tsx` loader and preserves previous
logs on restart; `tsx watch` can stall with piped input on Windows.
Run `npm run dev:web` separately if you need Vite's interactive terminal
shortcuts.

### Search and ask

The home page has one shared input. **Search** (or Enter) finds inventory;
results also update as you type while searching. Category chips remain available
for browsing. **Ask** sends the same text to the Project Assistant for tools and
materials suited to a project. Edit the text and ask again to refine, or choose
Search to return to inventory results. Both result types open the same item
details; no example prompts are shown.

Clearing the box (including whitespace-only text) leaves Ask mode, clears the
category filter and selected item, and shows the entire active inventory without
the 60-result search limit. Category chips can then narrow that list. Search or
Enter with an empty box shows all active items again; retired items stay hidden.

Ask is disabled for blank input and while a request is running. Search remains
available and cancels a pending ask. Opening a bookmark never sends an assistant
request automatically.

### Scripts

| Command | Does |
|---|---|
| `npm run dev` | API and web dev servers together |
| `npm run seed` | Copy `data/seed` to `data/runtime` if runtime is empty |
| `npm run seed:cosmos` | Import `data/seed` into Cosmos (validates first, upserts by id) |
| `npm run update:locations` | Preview additive location updates; pass `-- --apply` to apply to the configured backend |
| `npm run sync:maps:cosmos` | Preview drawn location names; apply with `-- --apply --backup <absolute-path>` |
| `npm run reset` | Overwrite `data/runtime` from seed — the "put the demo back" button |
| `npm test` | Grounding, safety, and location-path tests, plus seed validation |
| `npm run validate:seed` | Schema + referential integrity check on `data/seed` |
| `npm run typecheck` | Typecheck every workspace |
| `npm run build` | Build all workspaces |

## Repo layout

```
apps/
  web/            React kiosk UI (Vite)
  api/            Express server
packages/
  shared/         Types, zod schemas, location path derivation, integrity checks
data/
  seed/           Seed catalog, committed
  runtime/        Live working copy, gitignored
docs/
  specs/          Product and technical specifications
scripts/          Seed and validation scripts
```

The data model is defined once in `packages/shared` as zod schemas, with
TypeScript types inferred from them, so the client, the server, and the seed
validator can't drift apart.

## Demo data

`data/seed` holds two mapped rooms, 27 storage/station locations from the edited
floor plans, and two staff-only storage rooms (31 location nodes total), plus 10 starter categories. The previous
fictional inventory and room structure have been replaced; `items.json` is
empty. Tables and named stations are locations, not assertions
that any particular tool or material is available.

## Maps

- **Common Makerspace:** 13 lettered tables/desks/workbenches, **A–M**, starting
  at the **top-right table**, then clockwise down the right wall, across the bottom
  from right to left, up the left wall, and along the top. The six center work tables stay visible but
  have no individual labels or storage locations: keep them clear.
- **Advanced Makerspace:** eight lettered tables/workbenches, **S–Z**, starting
  at the **top-left workbench** and continuing clockwise: Workbench S, Tables T/U
  across the top, V on the right, W at the center, X/Y along the bottom-left, and
  Z at left-center. The Toolbox remains in the former coat-rack area.

Letters are unique across rooms. **N–R** are unused, leaving room to expand.
Cabinets, the Toolbox, and named stations retain descriptive names outside the
table/bench sequence. Storage-location IDs are not renamed, so existing links
and item assignments follow the new display names. The center work tables are
not in location pickers or map shapes and cannot receive item assignments.
Drawer labels use the table letter followed by the drawer number (for example,
**D2** means Table D, Drawer 2); drawers are not pre-populated without their
actual counts and positions.

The app uses clean SVG schematics in `apps/web/public/maps`, with horizontal,
high-contrast labels and no dimension clutter. The original PNGs remain there
as source references. Both redraws retain the original coordinate system, and
**SVG geometry is now the source of truth for drawn locations**. Clicking a
table selects its whole surface, and selection highlights the full outline
rather than a dot. Rectangles, paths, polygons, circles, ellipses, and nested
SVG transforms stay aligned while zooming or panning. Room-level locations not
drawn in the SVG are not shown on the map. Drawers, bins, shelves, and deeper
locations inherit their enclosing table, station, desk, workbench, or cabinet's
map shape.

Each drawn location is linked by `data-location-id="<database location id>"`.
Keep that attribute when moving, resizing, rotating, or reshaping a table in
Inkscape. The app reads the updated SVG on map load and when the tab regains
focus or reconnects; development asset changes also reload through Vite.
**No database coordinate update is needed; SVG shapes are the only map representation.**
The background image and hit areas come from the same fetched SVG version.
Renaming SVG text does not rename database records, and adding SVG groups does
not create inventory locations automatically.

Use `.surface`, `.station`, or `.cabinet` on the location geometry, or mark
specific pieces with `data-location-shape="true"` for multipart shapes. Without
these, the first supported shape in the location group is used. Keep geometry
in SVG attributes; expand linked clones, clipping/masks, and CSS transforms
into ordinary shapes and SVG transform attributes. Invalid XML, duplicate
location IDs, or unsupported region geometry produces a visible map error
instead of silently using misaligned hit targets.

SVG-linked geometry is read-only in the location editor: edit the SVG to change
its outline or position. Location metadata remains editable. Legacy database coordinates are ignored and stripped by normalized reads and
writes. If an SVG link is removed, the location simply is not drawn until a
shape with its id is added again.

These are schematics, not scale drawings. The map synchronizer is only for
name/letter alignment with drawn SVG surfaces; it does not write coordinates.
To explicitly realign the live Cosmos catalog with these drawings, preview
`npm run sync:maps:cosmos`, then run
`npm run sync:maps:cosmos -- --apply --backup <absolute-path>`. This backs up the
catalog, uses one ETag-guarded transaction to change mapped surface names,
creates missing drawn surfaces with stable IDs, and verifies that other fields
and item assignments are unchanged. Named stations/cabinets keep
their names; unmapped locations are untouched. Existing API processes may need
a restart to clear their catalog cache after this out-of-band update.
In PowerShell, use `npm.cmd run sync:maps:cosmos -- --apply --backup <absolute-path>`
so npm receives both flags unchanged.
Equipment areas are labeled **Roland** and **Laser**. The **Work Tables** label
sits within the central table formation, and the fire cabinet is drawn with its
back against Advanced's left wall and its doors facing into the room. The area
directly below the upper-left wall projection is open floor, not a recess.
Structural projections are shown as solid wall sections without separate post callouts.
Compact **− / percentage / +** controls float at the map's bottom-left. Click
the percentage to reset. Maps fit their container without an internal scrollbar;
when zoomed, drag to pan, or focus the map and use arrow keys (Home resets).
The Toolbox retains its original location ID after moving to Advanced Makerspace,
so linked items and sub-locations follow it.
Open **Maps** to switch rooms and click a shape to
see its active items (including sub-locations). Item details highlight their
location on the same map. For smaller storage locations, the map highlights
their enclosing room-level location and labels that mapping as inherited.

In **Manage → Locations**, clicking a shape opens that
location's edit panel to the right of the same map on wider screens, or below
it on screens 1000px wide or narrower. Edit its name, type, parent,
and staff-only setting there. Ancestor breadcrumbs appear at the top of the
panel; click an ancestor to navigate, with unsaved-change protection.
Room-level names appear as editable titles instead of a separate Name field.
Automatically numbered storage titles remain read-only.
On wider screens the map keeps the same size with or without a selection:
it is centered when the editor is closed and slides left when the editor opens.
Reduced-motion preferences disable the slide and panel fade.
**Save** becomes available when the draft changes;
**Cancel** discards the draft and clears the highlight. There is no
point-placement toolbar or batch count.
**Child locations** lists the selected location's immediate children below its
fields. Click a child to select and edit it, or use the **+** beside the list to
open the existing child-creation form with this location as its fixed parent.
The tree expands the full parent path so that form is visible, and the new
child appears in the selection panel after saving. Save or cancel parent edits
before adding a child; selecting a child also protects unsaved changes.
Clicking empty map space (or pressing Escape on the focused map) clears the
selection and closes the panel, prompting first if there are unsaved edits.
Selecting a different location, switching rooms, browser Back/Forward, or
leaving the page prompts when there are unsaved edits. Failed saves preserve
the draft for retry. Selection and cancellation keep the current map zoom.
The map section has room tabs and the map, without a separate location picker.
Use the tree's edit form to create or edit locations; a location appears on a
map only when the room SVG contains a shape with its id. Cross-room moves and
floor-plan changes do not require coordinate cleanup.
Existing item and location IDs remain stable during normal edits.

### Staff-only storage

**Storage Closet** and **Basement Storage** are top-level, unmapped, staff-only
locations. Staff can assign items to them with location search and see their
actual names and sub-location paths. Visitors can still find those items, but
their location is **Ask Staff**, with no private map or breadcrumb.

**Manage → Locations** has a **Staff-only** checkbox for new
and existing locations. The restriction includes all descendants; unchecking a
child does not override a restricted parent. Catalog responses, item details,
and assistant recommendations redact restricted location metadata on the server.
This protects location metadata, not arbitrary staff-written descriptions or
notes, which remain public.

For an existing catalog, deploy this code before creating restricted records.
Then run `npm run update:locations` to preview changes and
`npm run update:locations -- --apply` to add the two rooms and the missing drawn
table (now Table X), and align known old table labels with the drawing. The script uses the configured JSON
or Cosmos backend, is safe to rerun, and preserves inventory, existing IDs,
custom location names, parent links, and legacy fields unrelated to SVG shape geometry. It is not a
reset and does not run automatically on startup.

`seed:cosmos` upserts seed records; it does **not** delete existing data or migrate
an old demo automatically. Back up an existing catalog before replacing a demo.

## Staff editing

Sign in with the staff passphrase and a **Manage** tab appears.
Its sections share one navigation bar with slim separators:

| Section | Does |
|---|---|
| Items | Filter, create, and edit items; expand Bulk entry to add a whole shelf at once |
| Locations | View room maps, select SVG shapes, and manage the location tree |
| Categories | Rename, add, and delete the flat category list |
| Repairs | Work every problem report (broken, can't find it, running low) and due maintenance from open to in progress to fixed or done |
| Maintenance | Every equipment maintenance schedule, soonest due first, with who did each task and their notes |
| Recycle bin | Retired items, restorable — nothing is ever destroyed |
| Settings | App-wide switches. **AI features** turns Ask and the Project Assistant on or off for everyone; when off, the home page is search-only and `/api/assistant/recommend` returns 403 |
In **Locations**, each branch of the tree below the map starts collapsed.
Use its chevron to expand or collapse children; collapsing keeps any draft edit.
Rename/move, delete, save, cancel, and add use icons with tooltips and accessible
labels. Rooms and each level's children are listed alphabetically by name
(case-insensitive, with numbers in natural order, so "Shelf 2" precedes
"Shelf 10"). Clicking Delete on a location that holds items or children opens a popup
explaining what must be moved or removed first; it does not attempt deletion.
Each location's **+** opens an inline form for a child of that location, without
a parent picker. The form sits directly under its highlighted parent, in an
accent-outlined card headed **New · Child location in _parent path_**, and uses
**+** (Add location) and **X** (Discard new location) instead of Save/Cancel.
The last row of the list is a **New Room** field: type a name
(optionally tick Staff-only) and press the **+** or Enter to add a top-level
room, or the **X** / Escape to discard it. It has no type selector; the floor plan
can be chosen later by editing the room. New child locations require an explicit
**Type** selection, displayed in Title Case.
**Drawer** is available as its own location type; existing bins are not
automatically reclassified. Deploy matching API and web versions before using
new location types in a shared catalog.
Editing retains the saved type and includes the parent picker, except for
top-level rooms, whose parent and room type stay fixed.

Location types follow a hierarchy:

| Level | Allowed types | Naming |
|---|---|---|
| Top level | Room | Editable room name |
| Directly inside a room | Table, Desk, Workbench, Cabinet | Editable name, defaulting to the type plus the next available letter |
| Directly inside a room | Station | Required editable name, with no letter |
| Inside a room-level location | Drawer, Bin, Shelf | Generated type and number; terminal locations with no children |

Rooms cannot contain other rooms or loose storage containers. Stations cover
named equipment areas such as Roland, Laser, and sinks. Each room-level
table, desk, workbench, or cabinet has a unique letter code separate from its
editable name. **Stations such as Roland or Laser do not have letter codes**
and do not consume letters from the available pool. Existing table letters are
preserved; new codes fill unused letters, then continue with AA, AB, and so on.

Drawers, bins, shelves, and **ground** are storage locations under a table,
desk, workbench, cabinet, or station. Use **Ground** for things kept on the
floor at that spot (for example, under Table J). Storage is terminal: it cannot contain other locations,
and neither the tree nor selection panel offers a child-creation button for it.
They share one number sequence across their enclosing table/station.
**Desk A → Drawer 3** is **A3**,
and a bin elsewhere under Desk A cannot also use 3. Codes appear in the tree,
child lists, location paths, search, and item details. Storage locations can be
renamed (for example **Glue drawer (J2)**), but the code is server-owned:
submitting a number never changes it. A blank or default name such as
**Drawer 2** follows type and number changes; ground defaults to **Ground**.
Same-table moves retain their number; moving
a storage location under another table assigns its next available destination number.
Station storage retains its numbers and uses the station name in its path,
such as **Roland → Drawer 3**, without a letter-based short code.

Legacy records remain readable. Location reads assign missing code metadata
deterministically, preserve existing letter labels and valid numbers, and
display storage as `Type Number`. The next location write persists those legacy
assignments before allocating new codes. Legacy room-level **Zone** becomes
**Station**, and a `Desk <letter>` previously stored as Table becomes Desk.
Old station letters are omitted from reads and removed when legacy metadata is
next persisted; station names and child numbers are preserved.
Other legacy invalid type/parent combinations must be corrected before saving.
Existing nested storage is not deleted or silently re-parented. It remains
visible with a warning so its children can be moved to a room-level surface.
Locations, parents, maps, and item assignments keep their IDs.

Number allocation is serialized with hierarchy writes on the app's single API
instance. Do not run multiple API writers or edit location code fields directly
in Cosmos while the app is writing.

In a mapped room, room-level tables, stations, desks, workbenches, and cabinets
can be saved without map placement; they appear only when the room SVG contains
a shape with their id.
Smaller locations only require their type and generated number. Their creation
form is a compact row of Type, Staff-only, Save, and Cancel controls, without
the enclosing editor card, generated-name/code preview, or extra explanatory
text. Access restrictions are still explained when inherited from a parent.
It has no placement map, and selecting storage highlights its enclosing surface
rather than a separate shape. Legacy storage-level coordinates are ignored on
display and removed from normalized reads and subsequent location writes.
Metadata is saved directly; no temporary location is created first. Save or cancel the highlighted
location's draft before opening another tree form. While a tree form is open,
the main map stays visible without displaying a second editable panel.
The map remains selectable: choosing a location prompts before abandoning an
unsaved tree form, including when clicking the already-highlighted parent.
An untouched form closes immediately when you select another location.
Unsaved forms also protect room switches and navigation.

Each item belongs to **one or more categories**. In the item editor, open
**Categories** and toggle every applicable category; all selected names remain
visible. An item appears under each assigned category, while search and the
Project Assistant match every category name. Item details and the staff grid
display all assignments. A category cannot be deleted while any item uses it,
including an item in the recycle bin.

Existing single-category records remain readable: legacy `categoryId` values
are converted to a one-entry `categoryIds` array when loaded. Normal saves write
the new format; no inventory reset or reseeding is needed.

Items and the recycle bin share one multi-select table. Tick any number of rows
and the action bar offers **Move to**, **Replace categories**, **Save**, and **Delete**
(or **Restore** in the bin). Location and category
choices are drafts until **Save** applies them together in one transactional
write. **Replace categories** replaces the entire category set on every selected
item; leaving it blank keeps existing categories unchanged. Use the row
checkboxes or select-all checkbox to change the selection;
changing the selection clears its draft. If a save fails, the choices and selection
remain available to correct or retry. **Delete** sends items to the recycle bin;
it does not apply any unsaved location or category changes.
**Edit** uses a paintbrush icon in item rows and details, **New item** uses a
plus, and the bulk **Save** control uses a save icon. Each active item row also has a
delete icon beside **Edit**, which moves only that item to the recycle bin,
regardless of other checked rows. Icon buttons include tooltips and accessible
labels. Category **Rename**, **Delete**, **Save**, and **Cancel** use the same
paintbrush, trash, save, and X icon style.

The table keeps names, kinds, categories, location paths, and status/stock levels
in left-aligned columns. Kind and status/stock cells and filters use readable
labels such as **Equipment**, **In use**, and **Out of stock**, while stored values
and filter URLs stay unchanged. Click a column header to toggle ascending/descending
sorting, and combine the filters beneath the headers to narrow the list.
Kind, category, location, and status/stock filters accept multiple choices using
searchable option lists. Click an option to toggle its lighter selected
background; keyboard users can focus an option and press Enter or Space.
Choices within a column match **any** selected value;
different columns combine with **AND**. Selecting a location includes its
sub-locations. No choices means no restriction for that column. Name stays a text
search; **Clear filter** clears one column without resetting the others.
**Reset filters** shows all rows again. Sorting and filtering preserve the
selection: checked items that don't match the current filters stay in the grid
(dimmed, with a note above the table) so you can build a selection across
several filters. An unchecked one stays until the filters change again.
Select-all applies to the rows shown.
The recycle bin also has a sortable deletion-date column (newest first by default).
Headers stay visible while scrolling through the grid.

Location editing fields use the same single-choice picker: **Move to**, the item
editor, bulk-entry defaults, and parent fields when editing non-root-room locations.
Outside the item editor, click
**Choose on map**, switch rooms,
and click a location shape to select it without using the dropdown. The picker
opens on the selected location's room; switching rooms, zooming, or closing the
map does not change the selection. **Choose entire room** selects the room itself.
Selections remain drafts until the form's normal Save/Add action. Clicking a shape in the location editor selects it without changing geometry.
Parent restrictions also apply on the map, and **Top level (no parent)** remains
available. Locations without a shape stay searchable with **Use search instead**. Selecting storage highlights its enclosing surface without changing
the selected sub-location.

In the item editor, the location picker and a live map sit to the right of the
item fields (stacked below them on smaller screens). The map follows the draft
location, including room changes and inherited surface locations. Room tabs
above the map let you browse another room without changing the item. Click a
shape to change the draft location; location search also switches the map to
the chosen location's room. There is no separate **Choose on map** button in the
item editor. Changes are only saved with the save icon (**Save changes**, or **Create item** for a new item).
The save and cancel icon buttons sit in a footer that stays pinned to the bottom
of the screen while the form scrolls.

The location column filter also offers **Choose on map**. Click shapes to toggle
multiple locations, including across rooms, then close the map with its × icon (**Close map**). Like the existing
filter list, changes apply immediately and include sub-locations; they never move
items. This works in both Items and the recycle bin.

The searchable picker matches on the full breadcrumb, so
`electronics` reaches every bin under that bench, and every token must match the
start of a word — `bin b3` and `b3 bin` find the same node, while `bin` doesn't
drag in every Cabinet. Arrows move the highlight, Enter picks, Escape closes.
Forms retain the chosen location until another result is selected; typing alone
does not change it, and Escape or leaving the field restores its displayed path.
Parent pickers include **Top level (no parent)** and exclude the location being
edited and its descendants. All matching locations are reachable by scrolling.

Before you type, item location pickers (**Move to**, the item editor, and
bulk-entry defaults) open inside the current selection: **Table D** lists Table D
and its drawers, and a drawer lists its sibling drawers. The first row,
**‹ Back to …**, widens the list one level at a time, ending at all locations.
Typing always searches every location. Parent pickers in the location editor
always open on the full list.

**Delete never permanently destroys an item.** It sets a `retiredAt` timestamp;
the record and its id survive, because the assistant grounds recommendations on
ids and a reused id would resolve to the wrong physical object. There is
deliberately no route that destroys an item.

Retirement is a shared field rather than an equipment status, so consumables
retire the same way. `isRetired` in `packages/shared` is the one predicate used
by search, assistant candidates, and the bin.

**New item** and **Bulk entry** sit in the Items view header beside the title and
item count. A new item starts with no kind and no categories: choose
**Equipment** or **Consumable** and at least one category before **Create item**.
**Bulk entry** expands inline below the header and above the grid,
rather than opening a separate page. Collapsing it keeps any unsubmitted rows
while you stay on Items.
It takes one item per line — `name, kind, status/stock, training, tags`
— where only the name is required and everything else falls back to defaults
picked in the form. A live preview shows exactly what will be created, and the
batch is committed in a single write or not at all.
**Default categories** accepts multiple selections and applies the complete set
to every new row. Bulk entry also preselects nothing: choose at least one default
category, and either a **Default kind** or a kind on each line. Lines with no kind
and no default are flagged in the preview.

### Navigation and bookmarks

Navigation uses real URLs and browser history:

| URL | View |
|---|---|
| `/` | Shared Search & ask interface, with category browsing |
| `/?q=solder&item=itm-solder` | A search with an item detail open |
| `/?mode=ask&q=Build+a+planter` | Shared input ready to Ask about a project |
| `/assistant` | Legacy link; redirects to the shared interface in Ask mode, preserving query parameters |
| `/maps?room=loc-common-makerspace` | Common Makerspace floor plan |
| `/maps?room=loc-advanced-makerspace&location=loc-advanced-table-3` | Advanced Makerspace with Table U selected (stable location ID) |
| `/manage/items` | Items grid |
| `/manage/items/new` | New item form |
| `/manage/items/<id>/edit` | Edit an item |
| `/manage/locations?room=loc-common-makerspace&location=loc-common-table-8` | Location tree and SVG shape editor for Table C |
| `/manage/categories` | Categories |
| `/manage/repairs` | Repair queue (`fixed=1` includes fixed and done entries); old `/manage/flags` links redirect here |
| `/manage/maintenance` | Maintenance schedules and history |
| `/manage/recycle-bin` | Recycle bin |
| `/manage/settings` | App-wide settings, including the AI features toggle |

Grid filters are query parameters (`q`, repeated `kind`, `category`, `location`,
and `state`); sorting uses `sort` and `order=asc|desc`. `bulk=1` expands inline
Bulk entry. Back, Forward, and reload
restore these views. Typing in search replaces the current history entry rather
than adding one per character.

Staff bookmarks retain their destination while waiting for sign-in. A URL never
grants staff access. Passwords, assistant prompts/responses, checkbox selections,
and unsaved form drafts are not stored in URLs.

Leaving an edited item or a new-item draft opens an **Unsaved changes** dialog.
**Stay on page** keeps the draft; **Discard changes** continues to the requested
page without saving. This covers navigation links, Cancel, and Back/Forward.
Reloading or closing the tab uses the browser's standard warning, and sign-out
also asks before discarding a draft. Unchanged or successfully saved forms do not
warn; failed saves keep the draft protected.

Vite's dev and preview servers support direct links. A production frontend host
must serve `index.html` for client-side routes (without rewriting `/api` calls or
asset requests); the API remains under `/api`.

Writes are guarded so the catalog can't be left in a state that won't load:

- An item can't reference a category or location that doesn't exist
- A location can't be moved inside its own subtree
- A location holding items or sub-locations can't be deleted
- A category still in use can't be deleted
- Kind-specific fields can't be bulk-applied to the wrong kind
- Retiring is a status, never a delete — the record and its ID survive

Every guard is enforced server-side; the UI only mirrors it.

## Storage

Two backends behind one `CatalogRepository` interface, selected by `STORAGE`:

| `STORAGE` | Backend | Use |
|---|---|---|
| `json` (default) | Files under `data/runtime` | Local dev, no Azure needed |
| `cosmos` | Azure Cosmos DB | Deployed |

Cosmos uses a **single container partitioned on `/type`** (`item`/`location`/`category`/`repair`). One container at 400 RU/s fits the free tier's 1000 RU/s; a container per type would need a 400 RU/s minimum each and blow past it. Documents left in the retired `flag` partition are ignored.

Records are stored as-is. `Item` is a discriminated union whose arms carry different required fields, so documents avoid the nullable-column-plus-CHECK dance a relational store would need. Referential integrity stays where it already was — `findCatalogProblems` plus the route guards — since Cosmos has no foreign keys.

To provision Azure (Cosmos, photo storage, and the hosted app; see [Hosting](#hosting)):

```powershell
# validate without changing anything
.\scripts\deploy-infra.ps1 -SubscriptionId <your-sub-id> -WhatIf

# first deployment: choose a region with Cosmos capacity
.\scripts\deploy-infra.ps1 -SubscriptionId <your-sub-id> -CosmosLocation eastus2

# subsequent deployments reuse the existing account's region and the app's secrets
.\scripts\deploy-infra.ps1 -SubscriptionId <your-sub-id>

# to develop locally against the same data, add the printed values to .env, then
# load the seed data into a new, empty database
npm run seed:cosmos
```

Infrastructure lives in [`infra/`](infra/) as Bicep, deployed at subscription scope so it owns the resource group too:

```
infra/
  main.bicep                Resource group + module wiring
  modules/cosmos.bicep      Account, database, container, data-plane roles
  modules/photos.bicep      Private Blob container and data access roles
  modules/identities.bicep  App and GitHub-deploy managed identities
  modules/app.bicep         Log Analytics, Container Apps environment, the app
```

The photo Storage account name uses an 11-character prefix and ARM's
13-character `uniqueString` suffix, staying within Azure's 24-character maximum.

The deploy script refuses to run against the Microsoft corporate tenant, registers the resource providers a new subscription lacks, and passes your object id in for the Cosmos data-plane role assignment. That role is not optional: **Cosmos data-plane RBAC is separate from Azure RBAC**, so subscription Owner grants no data access at all.

On retries (including `-WhatIf`), the script looks up the account named in the
resource group's `cosmos` module deployment and preserves its actual location,
even if the earlier deployment failed after account creation. An explicit
`-CosmosLocation` that conflicts with that account is rejected before deployment;
the script does not move, delete, rename, or replace the account. If there is no
existing account recorded by that deployment, Cosmos defaults to `-Location`
(`eastus`) unless `-CosmosLocation` is supplied.

For `InvalidResourceLocation` reporting an existing account in `eastus2`, rerun
with `-CosmosLocation eastus2`, keeping `-Location` at the resource group's
original region. Also supply the existing account's region when using Bicep
directly or if deployment history has been removed. Upgrading Bicep does not
resolve a resource location conflict.

Notes on the template:

- **Free tier can only be set at creation.** An existing account can't be converted, and there's one per subscription. Pass `enableFreeTier=false` if the slot is already used.
- **Account name is derived from the subscription and group**, not random, so re-running reconciles instead of orphaning the account and burning the free slot.
- **`disableLocalAuth: true`** — keys are off, so Entra ID is the only way in and there's no secret to leak or rotate.
- **`totalThroughputLimit: 1000`** caps the account as a hard stop against surprise charges.
- **`cosmosLocation` is separate from `location`.** Cosmos capacity varies by region — East US returned `ServiceUnavailable` for a new account while East US 2 worked — and a resource group's location can't be changed after creation.

Auth uses `DefaultAzureCredential` when `COSMOS_KEY` is empty — managed identity in Azure, your `az login` locally. Leave it empty.

## Hosting

The app runs on **Azure Container Apps** as one container that serves both the
API and the built web app from the same address. The kiosk is a browser pointed
at that address; without internet it can still browse its saved catalog, but
reports and edits need a connection.

| Piece | Choice |
|---|---|
| Image | `ghcr.io/chloeseitz27/garage-equipment-tracker`, built by the Deploy workflow; public, like the repo |
| App | `garage-get-it` in East US 2, always exactly 1 replica (0.25 vCPU, 0.5 GiB) |
| Address | The default `https://garage-get-it.<environment>.eastus2.azurecontainerapps.io`; a custom domain can come later |
| Data access | Managed identity `garage-app-identity`, with Cosmos data access and blob access to the photo container; no keys |
| Secrets | Session secret (generated), staff passphrase, optional Teams webhook URL, stored as Container Apps secrets |
| Logs | Log Analytics workspace `garage-logs`, 30-day retention |

One replica is deliberate: the API runs the hourly maintenance check and its
rate limits in-process, so a second replica would duplicate both. Expect roughly
$5–15 a month for the always-on replica, plus a few dollars for logs beyond the
free allowance.

### First deployment

1. **Build the image.** Merging to `main` runs CI, then the Deploy workflow,
   which pushes `ghcr.io/chloeseitz27/garage-equipment-tracker:<commit>` and
   `:latest`. (Or run it by hand: `gh workflow run deploy.yml`.)
2. **Make the package public**, once, at
   [package settings](https://github.com/users/chloeseitz27/packages/container/garage-equipment-tracker/settings)
   → Danger Zone → Change visibility. Container Apps pulls the image without
   credentials; the deploy script checks this first.
3. **Deploy:** `.\scripts\deploy-infra.ps1 -SubscriptionId <your-sub-id>`. It
   checks resource provider states in one batch, starts missing registrations
   without waiting on each individually, and waits up to 10 minutes for them
   together before deploying.
   It asks for a staff passphrase (8+ characters), generates the session secret,
   creates the app, and prints its URL. With `gh` signed in as a repo admin, it
   also sets the repository variables the Deploy workflow uses
   (`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`,
   `AZURE_RESOURCE_GROUP`, `AZURE_CONTAINER_APP`). It always prints the values
   first, including when automatic GitHub setup fails.
   GitHub setup attempts every variable, warns about any that fail, and
   continues with the remaining setup instructions rather than stopping.

Each infrastructure deployment prints a UTC-timestamped name such as
`garage-infra-20261204T1711021234567Z`. Runs appear separately in the Azure
portal under **Subscriptions > your subscription > Deployments**, rather than
overwriting the default deployment history entry. Resource names stay the same
on redeployment.

#### Set GitHub Actions variables by hand

Your Azure deployment account and GitHub account do **not** need to match.
Sign in to Azure with `az login` using the account that owns the subscription,
then skip all GitHub CLI setup:

```powershell
.\scripts\deploy-infra.ps1 -SubscriptionId <your-sub-id> -SkipGitHubSetup
```

In your browser, sign in to GitHub with an account that can manage this
repository's Actions variables. Open **Settings > Secrets and variables >
Actions > Variables > New repository variable** and copy each printed value:

| Repository variable | Value |
|---|---|
| `AZURE_CLIENT_ID` | Client ID of `garage-deploy-identity`, printed by the script; not your personal Azure user ID |
| `AZURE_TENANT_ID` | Azure tenant ID for the deployment subscription |
| `AZURE_SUBSCRIPTION_ID` | Azure deployment subscription ID |
| `AZURE_RESOURCE_GROUP` | Deployed resource group (`garage-inventory` by default) |
| `AZURE_CONTAINER_APP` | Deployed container app (`garage-get-it`) |

These are **repository variables**, not secrets or `production` environment
variables. The workflow checks `AZURE_CLIENT_ID` before starting the deployment
job, so an environment-only value cannot enable it. No Azure password, client
secret, or GitHub CLI sign-in is needed for manual setup.

If infrastructure deployed but automatic GitHub setup failed, use the values
already printed; you do not need to redeploy. After saving the variables, run
**Actions > Deploy > Run workflow** to deploy immediately.

From then on, **every merge to `main` deploys itself** once CI passes. The
workflow signs in as `garage-deploy-identity` through GitHub's OIDC token (no
stored password), which is trusted only for this repository's `production`
environment and can change only the container app. It rolls the app to the
commit's image and waits for the new revision to report healthy.

### Changing settings

Rerunning the deploy script reuses the existing secrets, so staff stay signed in.
Pass new values to change them:

```powershell
# change the staff passphrase
.\scripts\deploy-infra.ps1 -SubscriptionId <id> -StaffPassphrase (Read-Host -AsSecureString)

# post repair and maintenance messages to Teams (see Repair reports)
.\scripts\deploy-infra.ps1 -SubscriptionId <id> -RepairWebhookUrl (Read-Host -AsSecureString)
```

Secrets reach the deployment through a temporary parameters file that is deleted
immediately, never on the command line.

### Rolling back and troubleshooting

```powershell
# roll back to an earlier commit's image
az containerapp update -n garage-get-it -g garage-inventory --image ghcr.io/chloeseitz27/garage-equipment-tracker:<commit-sha>

# live logs
az containerapp logs show -n garage-get-it -g garage-inventory --follow
```

### Local development against the hosted data

Pointing a local `.env` at the same Cosmos account works, but set
`MAINTENANCE_CHECKS=off`. Only one process per database should run the due
checks; a local one (with `REPAIR_NOTIFIER=log`) would mark due tasks as posted
and Teams would never hear about them.

### Running the image locally

```powershell
docker build -t garage-get-it .
docker run -p 3001:3001 garage-get-it   # JSON storage seeded from data/seed; open http://localhost:3001
```

## Repair reports

Anyone can choose **Report a problem** on an item's details and pick what's
wrong: **Broken** or **Can't find it** for equipment, and **Can't find it** or
**Running low** for consumables. Broken reports need a description and can be
marked as a **safety hazard**; other details are optional. Every report
notifies volunteers and appears in **Manage → Repairs**, where staff move it
from open to in progress to fixed. Moving a repair to in progress requires a
name in **Who's on it**; the name stays when it's fixed and clears if it's
reopened. For signed-in staff, a bell in the header
shows how many repairs aren't fixed yet and opens the queue. Reports never change the item; use
**Edit item** to correct its location, status, or stock. This replaces the
earlier "Not here", "Running low", and "Out" buttons and the Flag queue.

Volunteers are notified in a Teams channel. Each report posts an Adaptive Card
with the item, location, description, and a link to the repair queue; safety
hazards are highlighted. To set it up:

1. In Teams, open **Workflows** and create a flow from the **Send webhook alerts
   to a channel** template, choosing the volunteer team and channel. This uses
   the "When a Teams webhook request is received" trigger, which needs no
   premium license.
2. Copy the workflow's URL into `.env` as `REPAIR_WEBHOOK_URL`, and set
   `REPAIR_NOTIFIER=webhook`. Set `PUBLIC_APP_URL` to add the repair-queue link.
3. Restart the API.

The workflow URL contains a signature that lets anyone holding it post to the
channel, so treat it as a secret; the API never includes it in logs or errors.
To also email the volunteer distribution group, add an email step to the same
workflow.

`REPAIR_NOTIFIER=log` (the default) prints each message to the API console
instead of sending it, and `none` turns notifications off. Messages include the
full location path, including staff-only locations, so only post them to a
trusted channel.

Reports are limited to 10 per IP every 10 minutes. The kiosk counts as one IP.
A failed notification is logged but never loses the report.

## Scheduled maintenance

Equipment can have any number of maintenance tasks, set up in the **Maintenance**
section of its item editor: a name, an interval (every N days, weeks, or
months), the next due date, and optional instructions. Schedules are staff-only
and never appear on the kiosk.

When a task comes due, it joins **Manage → Repairs** with a **Maintenance**
badge, posts to the same Teams channel as repair reports ("Maintenance due",
with the instructions), and counts toward the header bell. It moves from open
to in progress to **Done**, and both in progress and Done need a name in
**Who's on it**; Done also takes an optional note. Until it's done, it's posted
again every week ("Maintenance overdue"). Maintenance never changes the item's
status.

The next due date counts from the day the task was done: a two-week task done
three days late is next due two weeks after that. To postpone a task, set a
later **Next due** date in the editor. **Manage → Maintenance** lists every
schedule, soonest first, with its current state, the last time it was done,
and its full history.

The API checks for due maintenance when it starts and then hourly, using
calendar days in the Garage's time zone (America/New_York). A task never has
more than one entry that isn't done, so restarts and repeated checks don't
duplicate it. If a Teams post fails, the next check retries it. Retired items
and removed tasks stop producing entries. Run a single API instance; two
instances could each create an entry for the same due task.

## Item photos

The item editor's right sidebar has an **Image** tile above the location map.
Click its centered plus icon to choose a photo; click the preview to replace it.
Existing photo URLs remain readable, but the editor adds photos through upload
only. Use the **Clear image** icon in
the tile's top-right corner, shown only when an image is selected, to discard
a selection before saving. Clearing restores the plus
tile and prevents the discarded file from uploading. A selected file previews locally and uploads only
when the item is saved. Upload errors keep the draft; if the upload succeeds
but the item save fails, retrying reuses the uploaded photo. Photos appear in
search thumbnails and item details; failed detail/preview loads show an explicit
unavailable message.

Uploads accept still JPEG, PNG, and WebP files up to **10 MB**.
The decoder retains a 24-megapixel resource-safety limit.
The API checks the decoded format, rejects animation, applies camera orientation,
resizes to fit 1920 x 1920 without enlarging, and re-encodes WebP without source
metadata (including EXIF/GPS). SVG and other formats are not accepted.

Each upload also stores a 160 x 160 cropped thumbnail (`<id>.thumb.webp`),
which search results use instead of the full photo. Photos uploaded before
thumbnails existed get one generated and stored on first request. If a
thumbnail can't be stored or served, the full photo is used instead. External
photo URLs have no thumbnail and display as-is. Browsers cache both sizes
for a year; each upload has a new URL, so replacements never show stale images.

`PHOTO_STORAGE=local` stores files in gitignored `data/photos`; `PHOTO_DIR`
overrides that directory. Back it up alongside `data/runtime`. `npm run reset`
does not remove photos. `PHOTO_STORAGE=azure` uses `PHOTO_BLOB_ENDPOINT` and
`PHOTO_BLOB_CONTAINER` with `DefaultAzureCredential`. If unset, photo storage
defaults to Azure for `STORAGE=cosmos`, otherwise local. The example environment
explicitly selects local; use the deploy script's printed values for Azure.

The infrastructure template provisions a private, keyless Storage account and
container, grants your selected principal **Storage Blob Data Contributor** on
the container, and enables seven-day Blob soft delete. Grant that same role to
the API's managed identity when hosting it; subscription ownership alone is not
Blob data access. Photo bytes are served anonymously through `/api/photos/...`,
matching public item visibility; storage credentials and signed Blob URLs never
reach the browser. Keep the web app and `/api` on the same origin (Vite proxies
`/api` locally). Storage costs apply; no Azure deployment runs on app startup.

Each upload has a new immutable URL. Removing/replacing a photo changes only
the item assignment: files are retained to avoid breaking other references or
restored items. Upload and catalog save are not one transaction; a failed or
abandoned save after upload can leave an unreferenced file. Include photo files
in backups and manage unreferenced-file retention separately; there is no
automatic garbage collection.

## Local caching

The app uses two complementary catalog caches without changing the configured
storage backend:

| Layer | Behavior |
|---|---|
| Cosmos API repository | One process-wide snapshot of items, locations, and categories; **1-hour TTL** by default |
| Browser | Versioned `localStorage` snapshot for fast repeat loads and cached browsing; marks data stale after **5 minutes** |
| JSON local-development repository | Already holds its files in memory; no additional server cache |

`CATALOG_CACHE_TTL_MS` configures the Cosmos cache in milliseconds. Zero disables
reuse after a request completes; invalid or negative values fail explicitly.
Concurrent reads share one fetch of each collection. Item create/edit,
bulk operations (including retire/restore), and location/category
create/edit/delete immediately invalidate the complete server snapshot.
Failed writes also invalidate because storage may have committed before a
response was lost. Repair reports are not cached. All routes and assistant retrieval use
the same repository wrapper.

The one-hour TTL assumes **one API server and catalog writes through it**.
Changes made directly in Cosmos (including `seed:cosmos`) require a server
restart or expiry before they become visible; browser **Refresh catalog** does
not bypass the server cache. The cache does not add database transactions or
cross-process invalidation. For JSON resets or direct file edits, restart the
API to reload its in-memory data.

The browser shows saved data immediately, then revalidates on page load, window
focus, and reconnect. In development, **Refresh catalog** is also available as
the circular-arrow icon beside staff sign-in in the header; it spins while
refreshing unless reduced motion is preferred. The header icon is omitted from
production builds for staff and visitors. Automatic refreshes and the **Retry
catalog** action after an initial load failure remain available in production.
Connection notices below the header appear only when needed.
Successful staff catalog mutations
invalidate the saved snapshot and refetch. Another tab's saved catalog is
adopted by visitors without an echoing network request; staff re-fetch their
authenticated view without writing another storage event. Cross-tab invalidation
triggers a refresh. Incoming updates wait while staff have unsaved catalog forms,
bulk drafts, or map edits, except that revoked access immediately hides staff data.

Failed refreshes keep the current view and display a warning instead of replacing
the app with an error screen. An initial load failure with no saved data offers
**Retry catalog**. Cached locations, status,
and safety/training data are explicitly labelled as potentially outdated.
Staff editing requires an authenticated network catalog, never a redacted cached
snapshot. Writes still require the API: there is no offline write queue or simulated
success. The displayed timestamp is when the browser fetched the catalog,
**not** when the database was last changed; a server response may already be up
to the server TTL old.

Both caches use `@garage/shared` validation and preserve `retiredAt`, public
location kinds, public map metadata, and verbatim safety text. The browser key is
`garage-inventory:catalog:v3`; the old v2 snapshot is removed on load.
Malformed saved data is reported and removed; blocked storage or quota failures
are reported while network-backed use can continue in memory. Only public
catalog data is persisted; private location data stays in memory only. Sign-out
immediately redacts the view, clears assistant results, and notifies other tabs.
Sign-in, focus, and reconnection re-check access. Sessions, searches, reports, and
assistant inputs/responses are not cached. Clearing this site's local storage clears its saved catalog.
Clear it when switching the backend behind the same origin.

This is data caching, not offline app installation: loading the HTML/JS still
requires the web server, and there is no service worker. Kiosk idle reset remains
unimplemented; when added, it should refresh the catalog while clearing visitor
input, not the saved public catalog.

## Not built yet

- Kiosk idle reset, browse-by-location walking UI for visitors
- The hosted assistant provider is implemented but has not been run against real
  credentials

## Conventions worth knowing

- **Never write to `data/seed` from the app.** The app reads and writes
  `data/runtime` only, so demo edits never show up as a working-tree diff.
- **Location paths are derived, never stored.** `getLocationPath` in
  `packages/shared` is the only place that walks the tree.
- **Item IDs are permanent and never reused**, including after retirement —
  the assistant grounds recommendations on them.
- **The assistant may choose items; it may never author facts about them.**
  Names, locations, training, and safety text are read from the catalog record
  after the model responds. IDs that don't resolve are dropped and logged.
- **The LLM API key never reaches the browser.** No `VITE_`-prefixed secrets,
  ever — Vite inlines those at build time.
