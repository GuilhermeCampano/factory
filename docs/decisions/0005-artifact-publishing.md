# 0005. Evidence reaches a Claude artifact through the owner's interactive session, not the factory's agents

- **Status:** Proposed, 2026-12-10 (EVD-02 spike result; the owner confirms on the playground run)
- **Tickets:** EVD-02 (#57) spike; EVD-03 (#58) Saolora publisher follows from it

## Question

Can the factory's headless agents (Agent SDK sessions, started by the server) publish a card's evidence page to a
Claude artifact, such as Saolora's Feature Evidence artifact? If yes, how do they authenticate; if no, what is the
fallback?

## Result: no, not by default

From Claude Code's own documentation, read 2026-12-10:

- **Authentication.** Publishing needs a session backed by a claude.ai account (`/login`) on a Pro, Max, Ultra, Team
  or Enterprise plan. "Sessions using an API key, gateway token, or cloud-provider credential cannot publish." The
  factory's agents run on whatever credentials the server has; an API key can never publish.
- **Surface.** The `Artifact` tool is available in the Claude Code CLI and the desktop app, and is "off by default in
  the Agent SDK, the GitHub Action, and MCP-server contexts, when you run Claude Code with `-p`". The factory runs every
  agent through the Agent SDK, so its agents don't get the tool. The settings and environment variables only turn
  artifacts off (`enableArtifact: false`, `CLAUDE_CODE_DISABLE_ARTIFACT=1`); none is documented to turn them on in the
  SDK.
- **Organization policy.** Artifacts also need the organization's policy to allow them (loaded from
  `api.anthropic.com`), and are unavailable with CMEK, HIPAA or Zero Data Retention.
- **What does reach a headless session.** claude.ai connectors (such as Claude Docs) do load in `claude -p` and Agent SDK
  sessions when the session is signed in with a claude.ai account. They are documents, not the evidence page.

Not tried live: the spike ran in a cloud session that has no claude.ai-signed-in Agent SDK. The playground run (TRY-03)
checks one point on the owner's machine: that an SDK session signed in with `/login` still has no `Artifact` tool. If it
has one, this record is superseded and the Verifier publishes directly.

## Decision

1. **The factory renders, the owner's session publishes.** The factory already writes the evidence page as one static
   file (EVD-01: `.factory/evidence/<n>/index.html`, record and screenshots inside, no external requests besides fonts,
   well under the 16 MiB page limit for normal runs). Publishing it is one prompt in the owner's own interactive
   Claude Code, which is signed in with claude.ai:
   `claude "Publish .factory/evidence/<n>/index.html to the artifact <url>, as the page for <card>"`.
   The board shows that command on the card's evidence once the page exists, and the PR links the artifact once the
   owner gives its URL back (EVD-03).
2. **Until it is published, the fallback stands.** The PR gets the case table (`evidence.publish: ["board", "pr"]`)
   and links the board's evidence page. Nothing waits on the artifact: a card hands over without it.
3. **The factory never asks for a claude.ai login or a token for its agents.** An agent that could publish would also
   publish to the owner's account unsupervised; keeping it in the owner's session keeps the owner as the one who shares.

## Consequences

- Saolora's Feature Evidence pages stay one click (one prompt) away rather than automatic. That matches ADR 0004: what
  leaves the repo goes out on the owner's action.
- EVD-03 is a small change: an `artifact` publisher that records the artifact URL per card and adds the link to the PR,
  plus the command on the board.
- If the SDK gains an opt-in for the `Artifact` tool, the same publisher can run it in a dedicated read-only session.

## Options considered

- **Give the agents a claude.ai login.** Not supported for the Agent SDK's `Artifact` tool, and it would let any agent
  share content as the owner.
- **Drive the claude.ai artifact API directly.** There is no public publishing API (the Compliance API lists and
  deletes artifacts; it doesn't create them), and scraping a private endpoint is not something to build on.
- **Commit the page to the repo and use GitHub Pages.** Works headless, but puts screenshots in git history and
  publishes outside claude.ai; Saolora's evidence lives in its artifact today.
