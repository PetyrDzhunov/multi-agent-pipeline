# How the pipeline works

- **Summary:** The graph, the state its agents share, how each failure is handled, and what the demo doesn't do.
- **Created:** 2026-12-30
- **Last changed:** 2026-12-30

## The graph

`src/pipeline/graph.ts` has three nodes: `planner`, `review` and `judge`.

1. **Planner.** Returns the reviewers a text needs, each with a focus, and a reason for each one it skips.
2. **Review.** The edge after the planner returns one `Send` per reviewer. LangGraph runs them in the same step and waits for the last one before it moves on.
3. **Judge.** Compares every quote with the text. If a reviewer quoted words that aren't there, its report goes back with an explanation, once. Otherwise the judge agent rules on the findings.

Reviewers finish in any order, so their reports go into the state through a reducer that merges them by reviewer name. No report can overwrite another reviewer's.

## The agents

An agent is a function with a fixed input and output (`Agents` in `types.ts`). `rules.ts` implements them with plain rules, and `claude.ts` with Claude Haiku 5.5 and structured outputs. The graph can't tell which set it's running.

## Failure handling

| Mechanism | Where it comes from | What it does here |
|---|---|---|
| `retryPolicy` | LangGraph | Three attempts, waiting 0.6 s and then 1.2 s |
| `timeout` | LangGraph | Aborts one attempt: 2 s for rules, 60 s for Claude (20 s when you make an agent hang) |
| `errorHandler` | LangGraph | Runs after the last attempt and writes a fallback to the state |
| Checking the output | This project | Unknown reviewers, invented quotes and rulings on findings that don't exist are rejected, and so is output with the wrong shape |

Some choices behind that:

- **Failure is data.** A failed reviewer writes a `failed` report, so the judge knows what's missing.
- **The decision is made in code.** The judge agent picks findings and writes the summary. Whether the text is "ready" follows from what's left, and it can't be if a check is missing.
- **Good work survives.** If a reviewer can't correct its report, the findings that hold up are kept and the invented ones are thrown out.
- **Some errors aren't retried.** A rejected API key would fail every agent, so it ends the run at once.
- **Handlers name the next step.** In LangGraph.js 1.8, an error handler doesn't inherit the edges of the node it stands in for. Each one returns a `Command` with a `goto`. Without it, a failed planner ends the run without an error.

## Limits

- Matching quotes shows that a problem is about words in the text. It doesn't show that the problem is real. That's what the judge agent is for.
- The rules are simple and only know English. Text in another alphabet, and most text in a few common languages, ends the run instead of passing every check. Other languages can slip through and be called ready.
- Nothing is saved, so a run can't continue after the page is closed.
- With Claude, a run with every reviewer takes 7 calls, and at most 36 if everything needs every retry.
