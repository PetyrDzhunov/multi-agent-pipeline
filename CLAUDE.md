# Rules for this repository

A browser demo of a LangGraph multi-agent pipeline and how it handles failing agents.

## Where things are

- `README.md`: what the demo does and how to run it
- `docs/architecture.md`: the graph, the failure handling and why it works that way
- `.claude/skills/independent-review/SKILL.md`: how changes are reviewed

## Working on it

- Work from a GitHub issue, on a branch. The pull request names the issues it closes.
- Check your own work before you say it's done: `npm test`, then `npm run build && npm run test:e2e`. Look at the page as well.
- Every pull request is reviewed by a new agent with a fresh context (`/independent-review`). It posts its findings on the pull request. Fix or answer each one before merging.
- Never commit keys. Visitors' keys stay in memory.

## Writing

- Everything is in English, in plain, short sentences.
- Files in `docs/` start with a Summary, a created date and a last-changed date. Update them with every change.
- Keep this file under 200 lines.
- If you change how a failure is handled, update the table on the page, the one in `README.md` and `docs/architecture.md`.
