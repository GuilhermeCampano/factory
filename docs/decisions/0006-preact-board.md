# 0006. The board's views are Preact components, with no build step

- **Status:** Proposed, 2026-12-10 (the owner picked Preact; awaiting the PR's review)
- **Tickets:** the board flickered on live updates (seen in the playground's live run)

## Context

The board is one page (`public/index.html`) whose script drew every part of it with a small `h()` helper that made real DOM elements. Each live update (an agent starting or stopping, a result, an error, and a board message about every 30 seconds while idle) called `replaceChildren` on the crew and the stations, so every card was a new element. The card under the mouse and the card under the cursor lost their state: their `.lift` hover transition ran again, and the card dropped and lifted on every update. Half-written text in the side menu survived only because the side menu skipped updates while you typed.

The board has no build step, ships with the factory and works offline. Nothing is loaded from a CDN (Mermaid and the fonts come from the factory's own install).

## Decision

- The views are Preact (`preact`, pinned exactly in `package.json`), served from the factory's own install at `/vendor/preact.mjs` and `/vendor/preact-hooks.mjs`. The page names them in an import map, and its script is a module.
- Each part of the page is one Preact root, drawn again from the board's state whenever it changes: the crew, the station track, the stations, the board's notice, the key hints, the help line, the page (an epic, Activity, Deploy, Settings, the target editor), the side menu, the Menu and each dialog. Preact patches only what changed, and rows are keyed (cards by number, agents by name, stations by name), so a card stays the same element across updates.
- Parts with their own state or their own reads are components with hooks: a stop's answer (`AskBox`), the merge box and the Evidence tab (they read the evidence page), an agent's session (its message box), the lightbox, the enlarged diagram, and Mermaid diagrams (Mermaid owns what is inside its `<pre>`).
- The existing `h(tag, attrs, ...children)` calls stay as they were: `h` now makes Preact elements. htm (tagged templates) was not added: the views were already written as `h()` calls, so converting them would have changed every line of the page without changing what it does.
- Form fields are uncontrolled (`defaultValue`), so drawing a form again as you type never moves the caret; a form that must start afresh (Discard, Save, another target) is keyed by a new number.

## Consequences

- A live update leaves the hovered card, the focused card, scroll positions, open `<details>` and typed text as they were. `e2e/board.spec.mjs` checks it: it tags every row, makes the server send an update, and expects every row and a half-written message to remain.
- The visual baselines did not change: the views draw the same markup.
- Preact is a runtime dependency of about 15 kB. Updating it is a `package.json` change, checked by the e2e suite; the smoke test checks that every module in the import map is served.
- State still lives in the page's own variables (the board, the open page and side menu, the drafts), and a change calls the part's draw function. Moving that state into components or signals is possible later, part by part.

## Options considered

- **morphdom or idiomorph** (diff the old DOM against new DOM). Smallest change, but every update still builds the whole page as real elements, and event listeners and component state have no home.
- **lit-html.** Templates without a virtual DOM, but no component state, and the views would all be rewritten as templates.
- **Svelte.** Compiles away, but needs a build step, which the board doesn't have.
- **Preact with htm.** The same runtime as chosen, with templates instead of `h()` calls: a rewrite of every view for no change in behaviour.
