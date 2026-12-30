# A multi-agent pipeline you can break

Paste a text. A planner picks the reviewers it needs, they work at the same time, and a judge checks what they say. Then break any agent and watch what the others do. Built with [LangGraph](https://github.com/langchain-ai/langgraphjs), it runs in your browser, with no server and no API key.

**[Open the live demo](https://multi-agent-pipeline-jdzl.onrender.com/)** · [How it works](docs/architecture.md)

![Evidence fails three times, the other reviewers finish, and the verdict names the missing check](docs/screenshot.png)

## What happens when an agent fails

| What fails | With the safety net | Without it |
|---|---|---|
| An agent crashes once | It gets up to two more tries | The whole run ends |
| An agent never answers | Each try has a time limit, then counts as a crash | The run waits forever |
| A reviewer is down | The others finish, and the verdict names the missing check | The whole run ends |
| A reviewer makes things up | Its report goes back once, then the finding is thrown out | The invented finding is in the verdict |
| The planner is down | A standard plan calls every reviewer | The whole run ends |
| The judge is down | You see the findings, marked as not judged | The whole run ends |

A verdict with a gap never calls a text ready. That rule is in code, not in a prompt.

## How it works

```mermaid
flowchart LR
  T[Text] --> P[Planner]
  P --> C[Clarity] & E[Evidence] & S[Structure] & O[Tone] & N[Consistency]
  C & E & S & O & N --> J[Judge]
  J -- invented quotes, once --> E
  J --> V[Verdict]
```

- **Two sets of agents, one graph.** By default the agents are plain rules that really read your text, slowed down so you can follow them. Enter a Claude API key and Claude Haiku 5.5 plays the same roles. The key goes from your browser to the Claude API and is never stored.
- **The faults are real to the graph.** The switch wraps one agent so it misbehaves. The graph isn't told which.

[How it works in more detail](docs/architecture.md) covers the state, the failure handling and its limits.

| Path | Contents |
|---|---|
| `src/pipeline/graph.ts` | The LangGraph graph, with all failure handling |
| `src/pipeline/rules.ts`, `claude.ts` | The two sets of agents |
| `src/pipeline/faults.ts` | The switch that breaks one of them |
| `src/ui`, `src/App.tsx` | The page |
| `tests`, `scripts/e2e.mjs` | Unit tests and a browser test |

## Run it

Needs Node 22.

```sh
npm ci
npm run dev
npm test
npx playwright install chromium   # once, for the browser test
npm run build && npm run test:e2e
```

## Built with

TypeScript, LangGraph.js, React and Vite. Hosted as a static site on Render. The work was planned in [issues](https://github.com/PetyrDzhunov/multi-agent-pipeline/issues?q=is%3Aissue), and an independent agent reviewed each [pull request](https://github.com/PetyrDzhunov/multi-agent-pipeline/pulls?q=is%3Apr).

MIT licence.
