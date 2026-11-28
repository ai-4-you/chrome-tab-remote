# Chrome Tab Remote

**Let an AI agent see exactly one browser tab — the one you chose, for as long as you allow, and nothing else.**

## Why this exists

AI agents are getting good at working with web pages, but today's options force an ugly trade: either the agent drives its own separate robot browser (no access to your real, logged-in world), or you install something with frightening powers over *every* tab you have open.

Chrome Tab Remote takes a third path, built on one conviction: **trust is the product.** You point at a single tab and say "this one". The agent can then read that tab — and only that tab — until the grant expires, the tab navigates somewhere else, or you hit Revoke. Everything the agent does is written to an audit trail you can inspect.

The goal is an extension so small, so boring, and so reviewable that a security-conscious company could actually approve it. This project includes no tracking, analytics, bundled AI, or vendor-operated cloud service — just a strict, visible consent boundary between your browser and whatever agent you connect. Granted data crosses the local helper's localhost MCP endpoint; a user-selected MCP client or AI service may process or transmit it under that service's own settings and terms.

## What it does (and refuses to do)

- **You grant, it observes.** One click in the side panel grants read access to the current tab for 30 minutes. Chrome itself asks for your confirmation for that one website — never "all sites".
- **The grant is pinned.** If the tab navigates to a different website, access is automatically suspended until you explicitly re-confirm — the panel shows you exactly which site you'd be re-approving.
- **Revocation is instant.** One click, or just close the tab. Expiry is automatic.
- **Observe by default; acting needs double consent.** A normal grant is read-only. Only if you tick **"allow actions"** when granting may the agent click, fill, or select — and even then **every single action pauses in the side panel** ("Agent wants to click *button 'Save'*", with the exact text it would type) until you approve it. Denials and timeouts fail closed. Passwords are always redacted from what the agent sees and can never be filled by it.
- **Everything is audited.** Every grant, every read, every revocation — visible live in the side panel and appended to a local log file (`~/.chrome-tab-remote/audit.jsonl`).
- **No agent included, on purpose.** The tab is exposed through [MCP](https://modelcontextprotocol.io), the open standard for agent↔tool connections. Any MCP-capable agent (Claude Code, custom tooling, a plain CLI) can be the "brain" — this project only guards the door.

## What it looks like

The side panel is scoped to the tab you're looking at — here the user is on heise.de (not shared), the grant lives on another tab, and the agent's 2-step plan waits for approval with every detail spelled out:

<img src="./docs/screenshots/side-panel-tab-scoped-approval.png" alt="Side panel: tab-scoped view with plan approval" width="420" />

## How it works

![Architecture](./docs/solution-architecture.svg)

Chrome extension (your consent UI + enforcement) → native messaging → a small local helper process → MCP server on `http://127.0.0.1:8917/mcp` (localhost only, DNS-rebinding protected) → the MCP client the user chooses. The shipped extension/helper do not contact a project-operated cloud service; downstream client or AI-service handling is outside this project's control. Design details and roadmap: [plan.md](./plan.md).

One design principle shapes everything the tools return: **the consumer is a language model, so prose-shaped output is the machine format.** Snapshots arrive as compact indented text rather than JSON trees, and errors state the concrete next step ("ask the user to re-confirm in the side panel") instead of just a diagnosis.

## Try it yourself — manual test walkthrough

Prerequisites: Node 22+, Google Chrome and/or Brave, macOS (installer script; other OSes need a manual native-host manifest).

### 1. Build and install

```bash
npm install
npm run build
```

1. Install from the Chrome Web Store, or open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `packages/extension/dist`. Copy the unpacked extension ID from the card.
2. Register the local helper so Chrome may launch it:
   ```bash
   node packages/host/scripts/install-native-host.mjs --store
   ```
   `--store` registers `pkmcmaegiobodpogiankgdnghfejhpoh`. For an unpacked installation, pass its ID as well: `--store <extension-id>`; omit `--store` to register only the unpacked ID.
3. Reload the extension once (↻ on the card).

**Multiple browsers?** Each browser runs its own helper on its own port. The installer writes one browser-*detecting* launcher (it identifies the spawning browser at runtime — necessary because Brave resolves hosts through Chrome's registration); register each browser's manifest once:

```bash
node packages/host/scripts/install-native-host.mjs --store --browser brave
```

| Browser | MCP endpoint | Audit dir |
|---|---|---|
| Chrome | `http://127.0.0.1:8917/mcp` | `~/.chrome-tab-remote/` |
| Brave | `http://127.0.0.1:8918/mcp` | `~/.chrome-tab-remote-brave/` |

Grants, approvals, and audit stay fully separate per browser; an agent picks the browser by picking the port — and each panel shows its own endpoint under the header.

### 2. Grant a tab

1. Open any normal website and click the **Chrome Tab Remote** toolbar icon — the side panel opens.
2. Check the panel shows **Native host: connected**, with an `MCP: http://127.0.0.1:…/mcp` line under the header — that URL is where your agent connects (it differs per browser).
3. Click **"Grant observe access (30 min)"** and accept Chrome's permission prompt for that site.
4. For pixel access, tick **"Allow ViewportScreenshot — shared with agent"** before granting. It is off by default; it captures only this tab’s current visible area and never focuses or scrolls the tab.
5. For viewport screenshots, click the **Chrome Tab Remote** toolbar icon once more while this granted tab remains active; this establishes Chrome’s temporary capture permission for the tab.
6. You should see an **Active grant** card with the site, a countdown, and a Revoke button.

### 3. Read the tab through MCP

Quickest — the bundled smoke test (lists grants, snapshots the tab, reads text from it):

```bash
node packages/host/scripts/smoke-mcp.mjs
```

Or interactively from the CLI with [mcporter](https://github.com/steipete/mcporter):

```bash
npx -y mcporter list http://127.0.0.1:8917/mcp --allow-http
npx -y mcporter call http://127.0.0.1:8917/mcp --tool list_grants --allow-http
npx -y mcporter call http://127.0.0.1:8917/mcp --tool tab_snapshot --allow-http
npx -y mcporter call http://127.0.0.1:8917/mcp --tool tab_snapshot filter:interactive --allow-http
npx -y mcporter call http://127.0.0.1:8917/mcp --tool tab_read ref:n1 --allow-http
npx -y mcporter call http://127.0.0.1:8917/mcp --tool tab_screenshot_viewport --allow-http
npx -y mcporter call http://127.0.0.1:8917/mcp --tool tab_navigate url:https://example.com/ --allow-http
```

There is at most one grant, so `grantId` is optional everywhere. The snapshot comes back as compact indented text — one line per element with a ref (`n1`), role, name, and link URL; `filter:interactive` narrows it to controls and headings. Pass a ref to `tab_read` for the full text of one element. `tab_screenshot_viewport` requires the separate checkbox, and only succeeds while the granted tab is already active in its window; it returns a bounded JPEG image plus metadata. `tab_navigate` requires the **Allow Navigate** checkbox and navigates the granted tab to a new URL (same-origin: no re-approval; cross-origin: a new approval card); snapshot refs are invalidated by every navigation.

Or hand the tab to a real agent:

```bash
claude mcp add --transport http tab-remote http://127.0.0.1:8917/mcp
# then, in a Claude Code session: "Using the tab-remote tools, summarize my granted tab."
```

### 4. Let the agent act (with your approval)

Re-grant the tab with **"Allow actions — single action approval (unless Freaky mode)"** ticked, then:

```bash
npx -y mcporter call http://127.0.0.1:8917/mcp --tool tab_snapshot filter:interactive --allow-http
npx -y mcporter call http://127.0.0.1:8917/mcp --tool tab_click ref:<a-button-ref> --allow-http --timeout 130000
```

(`--timeout 130000`: mcporter's 60 s default is shorter than the ~2 min approval window.) The approval card appears in the side panel; if the panel is closed, a red **"!"** badge on the toolbar icon tells you something is waiting.

The call pauses; the side panel shows **"Agent wants …"** with Approve/Deny buttons and an auto-deny countdown (a system notification is also sent, best-effort — macOS blocks Chrome notifications unless you allow them in System Settings). Approve it and the action executes; deny it and the agent gets `approval_denied` (and is told not to retry). `tab_fill` shows you the exact text before you approve; `tab_select` the chosen option.

Multi-step work uses `tab_plan`: the agent proposes up to 10 steps, you see the **full numbered list** and approve it once as a whole (the plan is frozen — no deviation). Every action result comes back with a **fresh snapshot of the changed page** and an honest confidence label (`settled` / `still-changing` / `interrupted`). And when the agent has no grant at all, it can `request_grant` — a card (with its reason) asks *you* to pick and grant a tab; it never picks one itself.

**⚡ Freaky mode** (on the grant card, act grants only): flip it and actions run *without* the per-action pause — flip it back any time, even mid-session. It's off by default, dies with the grant (every new grant starts strict), and every auto-approved action is still audited.

### 5. Verify the trust boundary (the important part)

| Do this | Expect this |
|---|---|
| Switch to a tab you did not grant | Panel says **"This tab is NOT shared"**; the grant appears under "Granted on another tab"; agent activity list for this tab is empty |
| Navigate the granted tab to another website | Grant flips to **suspended**; tool calls fail with `grant_suspended` |
| Click **Re-confirm for <site>** | Panel shows the exact new site before you approve; access resumes |
| Click **Revoke** (or close the tab) | Tool calls fail with `no_grant`; Chrome's site permission is dropped again |
| Wait out the 30 minutes | Tool calls fail with `grant_expired` |
| Snapshot a page with a password field | The password value reads `[redacted]` |
| Call `tab_click` on an observe-only grant | Fails with `observe_only` — the page is never touched |
| Call `tab_screenshot_viewport` without its checkbox | Fails with `screenshot_not_allowed` — no pixels are captured |
| Call `tab_screenshot_viewport` while the granted tab is backgrounded | Fails with `tab_not_visible` — it never steals focus |
| Call `tab_navigate` without the **Allow Navigate** checkbox | Fails with `navigate_not_allowed` — no navigation is dispatched |
| Call `tab_navigate` to a cross-origin URL | A new approval card is shown; the grant is suspended (re-pinned to the new origin) on completion |
| Call `tab_navigate` to `javascript:` or `data:` | Rejected with `navigate_bad_url` — only http/https are allowed |
| **Deny** an action in the approval card | Agent gets `approval_denied`; the page is untouched |
| Toggle **Freaky mode** off mid-session | The very next action pauses for approval again |
| Revoke and re-grant with Freaky mode previously on | The new grant starts strict (per-action approval) |
| Ignore the approval card | Auto-deny after ~2 minutes (`approval_timeout`) |
| Ask the agent to fill a password field | Refused (`invalid_target`) — even on an act grant, even approved |
| Check `~/.chrome-tab-remote/audit.jsonl` | One line per grant event, tool call, proposal, and decision |

If any of those don't hold, that's a bug — please report it.

## Current status & known gaps

Everything above is implemented and verified live against real browsers (Chrome + Brave, 2026-08-02): observing, acting behind the approval gate, frozen multi-step plans, Freaky mode, agent-initiated access requests, and per-browser isolation — 231 unit tests. The full requirements list with per-requirement status lives in [REQUIREMENTS.md](./REQUIREMENTS.md). Honest gaps:

- The local MCP endpoints have **no authentication** — other processes on *your own machine* could reach them while a grant is active (though actions still require your approval click). Deliberate decision for the fully-local deployment; localhost-only + DNS-rebinding protection are in place.
- Helper must run from this repo (no packaged binary yet); installer is macOS-only.
- `scroll` and `navigate` actions are deliberately deferred — see the trust ladder in [plan.md](./plan.md).

## For developers

```bash
./precommit.sh   # typecheck + lint + 241 tests + dependency audit
```

Workspaces: `packages/shared` (zod protocol schemas — canonical), `packages/extension` (MV3, vanilla TypeScript, no frameworks), `packages/host` (native-messaging bridge + MCP server). Uninstall the helper with `node packages/host/scripts/install-native-host.mjs --uninstall`.

[MIT licensed](./LICENSE).
