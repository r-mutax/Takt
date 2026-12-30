# Learnings Inbox

Two-stage learning capture workflow for Takt:

1. **Stage 1 (Auto-Capture -> Inbox)**: Recurring pitfalls found during code review or implementation are appended below under `## Inbox` as concise checklist items (`- [ ] <YYYY-MM-DD> [<area>] <concise lesson>`). Never record secrets, credentials, or `.env` values.
2. **Stage 2 (Human-Approved Promotion)**: Periodically review `## Inbox`, promote durable lessons into `AGENTS.md`, `.agents/skills/`, or `docs/adr/`, mark them `- [x]`, and move them to `## Promoted / Archived`.

## Inbox

<!-- Example: - [ ] 2026-01-01 [tools] Always validate workspace bounds before spawning commands -->
- [ ] 2026-12-30 [security] Never call `.test()` or `.exec()` on a shared `/g` or `/y` RegExp in validators; use a non-global regex for boolean checks so `lastIndex` state cannot bypass subsequent inputs.
- [ ] 2026-12-30 [tools] In Node.js HTTP stream handlers, attach `res.on('error', ...)` immediately upon receiving `IncomingMessage` before any early `res.resume()`/`res.destroy()` teardown branches to prevent unhandled stream error events.

## Promoted / Archived
