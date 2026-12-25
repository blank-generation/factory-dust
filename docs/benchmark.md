# Benchmark Plan

**Status:** planned. No results yet.

**Hypothesis:** with enough structure around it, a small local model can complete routine engineering tasks about as reliably as a frontier model, at a lower cost.

## Configurations

| Name            | Planner and reviewer | Worker         | Purpose                                            |
| --------------- | -------------------- | -------------- | -------------------------------------------------- |
| Factory Dust    | Frontier             | Local model    | The system under test                              |
| Frontier worker | Frontier             | Same frontier  | Same pipeline, so only the worker model differs    |
| Frontier only   | None                 | Frontier agent | What people do today: one coding agent, same tests |

The worker endpoint must be on loopback, so the "Frontier worker" configuration needs a local OpenAI-compatible proxy that forwards to the frontier provider. "Frontier only" runs outside Factory Dust.

## Tasks

Use 20 tasks across at least three repositories, chosen and written down before any run:

- 5 small edits, 5 bug fixes, 5 small features with tests, and 5 refactors or test additions
- each has a fixed base commit, a written objective, and a hidden acceptance test that no model sees
- none was used while developing prompts or tools

Run every task three times in each configuration, with the same budgets and time limit. Use fixed model versions, and record them.

## Metrics

| Metric              | How it is measured                                                                   |
| ------------------- | ------------------------------------------------------------------------------------ |
| Completion rate     | The hidden acceptance test passes. The system's own `completed` status is not enough |
| False completions   | Marked `completed`, but the hidden test fails                                        |
| Cost per task       | Frontier tokens multiplied by the provider's price on the run date                   |
| Cost per success    | Total cost, including failed runs, divided by successful tasks                       |
| Execution time      | Task creation to final status                                                        |
| Token consumption   | Input and output tokens, reported separately for local and frontier models           |
| Human interventions | Logged by hand: any clarification, restart, or manual edit                           |

Report the hardware, and state that local inference is counted as free of API cost, not free of energy or hardware cost. Publish every run, including failures.

## Collecting tokens and time

Factory Dust stores usage for each agent run in SQLite:

```sql
SELECT t.id, t.status, a.role, a.model,
       SUM(json_extract(a.usage_json, '$.inputTokens'))  AS input_tokens,
       SUM(json_extract(a.usage_json, '$.outputTokens')) AS output_tokens,
       ROUND((julianday(t.updated_at) - julianday(t.created_at)) * 86400, 1) AS seconds
FROM tasks t
JOIN agent_runs a ON a.task_id = t.id
GROUP BY t.id, a.role, a.model;
```

Runs that were interrupted or that failed before the provider reported usage have no token count. List them separately rather than counting them as zero.
