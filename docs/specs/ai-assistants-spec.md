# Design — Teams Agent and Staff AI

**Status:** Agreed design, not yet built
**Last updated:** 2026-11-28
**Parent specs:** [`product-spec.md`](product-spec.md), [`chatbot-spec.md`](chatbot-spec.md), [`technical-spec.md`](technical-spec.md)

---

## 1. Summary

Two new AI surfaces, both answering from the same grounded catalog:

| | Teams agent | Staff AI in the web app |
|---|---|---|
| Built with | Microsoft Copilot Studio, inside Microsoft's tenant | GitHub Copilot SDK, inside the Garage API |
| Who | Garage people in Microsoft's Teams (pilot) | Garage staff signed in to the web app |
| Does | Find items, suggest tools for a project, report repairs, book Garage rooms | Draft item descriptions, tags, and "good for" entries |
| Paid by | Copilot Studio; free for people with a Microsoft 365 Copilot license | Each staff member's own Copilot subscription |
| Identity | People sign in to Teams; the agent uses one shared key to reach the Garage | Shared staff passphrase, plus a per-person GitHub connection that only unlocks AI |

The kiosk Project Assistant is unchanged and stays on the GitHub Models free
tier, with rate limits and a friendly "try again later" message when limits
are reached.

## 2. Principles carried over

From the chatbot spec, applying to both surfaces:

- **Grounded or absent.** Items, locations, training levels, and safety text
  come from catalog records, never from a model. Item IDs returned by a model
  are re-resolved against the catalog, and unknown IDs are dropped.
- **No generated safety guidance.** Neither surface writes safety notes or
  training requirements, even as drafts.
- **No silent writes.** AI proposes and people confirm. Staff AI only fills
  form drafts. The agent saves repair reports and room bookings only after the
  person confirms a summary.
- **No assertions of availability.** Status and stock remain one click away.
- **Minimal retention.** The Garage app stores no conversation transcripts.

## 3. Platform

### 3.1 Hosting

One API, hosted in **Azure Container Apps**, serves the kiosk, the Teams agent,
and staff. The local-only setup is retired.

- The container uses a managed identity with Cosmos data access and **Storage
  Blob Data Contributor** on the photo container. The current Bicep grants
  these only to the deploying user.
- The default Container Apps address is used for now (`PUBLIC_APP_URL`); a
  custom domain can come later.
- The kiosk becomes a browser pointed at the hosted app. Without internet it
  can still browse its saved catalog, but reports and edits need a connection.
- **Secrets:** the deploy script generates a random `SESSION_SECRET` and
  requires a staff passphrase, storing both as Container Apps secrets. Default
  secrets therefore never reach Azure. The API itself does not refuse to start
  with defaults.

### 3.2 Shared catalog tools

A new module, `apps/api/src/ai/tools`, defines catalog tools once:

| Tool | Used by | Notes |
|---|---|---|
| `searchItems(query)` | Agent, staff | Same fuzzy search as the kiosk; excludes retired items |
| `getItem(id)` | Agent, staff | Item, location path, training, safety text, web link |
| `listLocationContents(locationId)` | Agent, staff | Active items at or beneath a location |
| `suggestForProject(description)` | Agent | Wraps the existing grounded recommendation pipeline |
| `reportRepair(itemId, problem, description, hazard)` | Agent | Uses the existing repair route and notifications |
| `listBookableRooms()` | Agent | Room-level locations that have an Outlook room address (§4.5) |
| `draftItemText(name, existing fields)` | Staff | Description, tags, "good for"; never safety or training |

Agent-facing tools return the **public projection**: staff-only locations
appear as "Ask staff." Staff tools return real locations.

### 3.3 Repair notifications

A new `webhook` `RepairNotifier` posts each new repair report as an Adaptive
Card to a **Teams Workflows** webhook (the "When a Teams webhook request is
received" trigger), which posts it to a volunteer channel. The trigger needs no
premium license. Email to the distribution group can be added to the same
workflow later if some volunteers aren't in Teams. This replaces the
`log` placeholder.

## 4. Teams agent (Copilot Studio)

### 4.1 Ownership and audience

- You build the agent in the full Copilot Studio, in a Microsoft environment
  you can access. That version supports outside tools and Outlook.
- It's shared only with Garage people until it's settled who covers Copilot
  Credits. Use by people with a Microsoft 365 Copilot license is free; other
  use consumes the environment's Copilot Credits.
- Copilot Studio manages conversation memory, so follow-up questions work
  without any storage in the Garage app.

### 4.2 Connecting to the Garage

- The API exposes the agent tools as an **MCP server**, added to the agent as a
  Copilot Studio MCP tool.
- **Authentication:** one shared API key, entered once by you in Copilot
  Studio, that unlocks only agent-level tools, never staff routes.
- **If Microsoft blocks saved credentials:** Copilot Studio admins can require
  end-user credentials, which rules out a saved key. In that case the agent
  tools run without a key, protected by rate limits. This exposes nothing new:
  the catalog is already publicly readable once hosted, and the kiosk already
  accepts anonymous repair reports. There is no per-person Garage sign-in.
- **Rate limits** are per key (or global, if keyless), because all Teams
  traffic arrives through one connection. Starting point: 30 repair reports
  and 600 tool calls per hour.

### 4.3 Finding items and project suggestions

Answers use Adaptive Cards: item name, location path, a training marker, safety
text when present, and a link to the item in the web app. Project suggestions
keep the kiosk's two tiers: in the Garage, and not available here.

### 4.4 Repair reports

The agent gathers the item and the problem (broken, can't find it, or running
low, as on the kiosk), shows a confirmation card (with a safety-hazard checkbox
for broken items), and calls `reportRepair` only after confirmation.
Reports are **anonymous**, the same as kiosk reports; the reporter's identity
is not sent. Volunteers are notified through the Teams channel (§3.3).

### 4.5 Room booking

- Room-level locations get an optional **Outlook room address**, edited in
  Manage → Locations. Staff maintain one list, alongside the room maps, and
  `listBookableRooms` gives it to the agent.
- The agent finds free times and books through Copilot Studio's Outlook
  connector **as the signed-in person**, with the room added as a resource. It
  confirms before booking. The Garage app stores no bookings.
- **Fallback:** if the Garage rooms aren't bookable Outlook rooms, the agent
  links to however rooms are booked today.
- Equipment reservations remain out of scope. The product spec's non-goal
  changes from "reservations or scheduling of equipment" to equipment only,
  with space booking delegated to Outlook.

## 5. Staff AI in the web app

### 5.1 Connecting GitHub

- Staff keep the shared passphrase for staff access. AI features add a
  **Connect GitHub** step, using a **GitHub OAuth App registered under your
  account**.
- The token is held only on the server, in the staff session, never sent to
  the browser, and discarded at sign-out and after the session's idle timeout.
  This matters at the shared kiosk.
- Staff without Copilot, or whose GitHub enterprise blocks the app, don't see
  AI features. There is no project-paid fallback.

### 5.2 Runtime

The API embeds the Copilot SDK (`@github/copilot-sdk`):

- `mode: "empty"`, which turns off the runtime's built-in shell and file tools.
  The default mode is meant for coding agents and must not be used.
- `availableTools` limited to the staff catalog tools in §3.2.
- A per-session `gitHubToken`, so usage bills to that staff member's Copilot.
- A session idle timeout of about 15 minutes.

### 5.3 First feature: item text drafts

Tracks [#8](https://github.com/chloeseitz27/Garage-Equipment-Tracker/issues/8).
After a name is entered, suggest a description, tags/aliases, and "good for"
entries. Suggestions fill only empty fields, are clearly marked, never
overwrite text a person entered, and never touch safety notes or training.
Catalog questions and repair summaries can come later.

## 6. Build order

| Step | Scope | Needs Microsoft approval? |
|---|---|---|
| 1 | Finish and merge repair reports, with the Teams Workflows webhook notifier | No |
| 2 | Host the API in Azure Container Apps, with managed identity and deploy-managed secrets | No |
| 3 | Staff AI: GitHub OAuth App, Copilot SDK runtime, item text drafts | No |
| 4 | MCP server, then a Copilot Studio agent pilot with Garage people: find items, project suggestions, repair reports | Copilot Studio access |
| 5 | Outlook room addresses on locations, then room booking in the agent (or link-out fallback) | Copilot Studio access; rooms bookable in Outlook |

Steps 1–3 can proceed while the open items below are confirmed.

## 7. Still to confirm

These are facts to check, not open design decisions:

1. Which Microsoft environment you can build the Copilot Studio agent in, and
   whether its admins allow saved (maker-provided) credentials (§4.2).
2. Whether the Garage rooms are bookable Outlook rooms (§4.5).
3. Who covers Copilot Credits before the agent is shared beyond Garage people
   (§4.1).
4. The GitHub OAuth scopes the Copilot SDK needs, and whether staff accounts'
   enterprise policies allow the OAuth App (§5.1).
