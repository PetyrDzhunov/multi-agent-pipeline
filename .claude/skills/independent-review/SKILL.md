---
name: independent-review
description: Reviews a pull request or branch of this repository with a fresh context and posts the findings on GitHub. Use before merging any change.
context: fork
argument-hint: "[pull request number]"
---

Review the change as someone who has never seen it. Find what is wrong. Don't fix anything.

1. Read the issue the pull request closes, then the whole diff against its base.
2. Read the files around the diff. Run `npm ci`, `npm test`, `npm run build` and `npm run test:e2e`.
3. Try to break it. For a pipeline change, write a throwaway test for each way an agent can fail. For a page change, use it in a browser, on a phone width too.
4. Check that the README, `docs/` and the text on the page still match what the code does.

Report only problems you can point to:

- **Must fix:** wrong results, lost work, a failure that is hidden from the visitor, a leaked key, a false statement.
- **Should fix:** likely to confuse a visitor or the next developer.

Give the file and line, what happens, how to reproduce it, and a suggested fix. Leave out style preferences and praise.

Before you report, reproduce every "Must fix" yourself. Remove what you can't reproduce, or mark it as unconfirmed.

Post the result as one pull request review with a comment on each line. If you found nothing, say what you tried.
