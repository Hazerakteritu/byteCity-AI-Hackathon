# Night Watch — Byte City AI Hackathon (Mission 01)

A real-time fraud **rule engine** for the fictional Byte City Bank, built for the
online preliminary of the Byte City AI Hackathon (RUET CSE Fest 2K27).

The grader streams simulated banking "nights" to the service. For every event the
service puts it in order, keeps the bank's state (balances, holds, freezes,
history), turns the risk desk's **rules written in plain English** into exact rules,
evaluates them, and returns the single correct decision.

## API

| Method | Path      | Purpose |
|--------|-----------|---------|
| GET    | `/health` | `{"status":"ok"}` with HTTP 200 |
| POST   | `/decide` | One event in, one decision out (`APPROVE` / `HOLD` / `DECLINE` / `ACK`, or a 400/409 error) |

## Setup and run

Requirements: **Node.js 18+**. There are no npm dependencies.

```bash
npm start            # starts on $PORT (default 3000)
npm test             # compiler cases + Night 0 replay + engine behaviour tests
```

`test/replay.js` reads `Night_Watch_Night_0.json` from the repository root (the
contest companion file, not committed). Pass another night file as an argument
to replay it.

## Deploy (Render)

`render.yaml` describes a free Render web service: start command
`node src/server.js`, health check `/health`. Render provides the HTTPS URL.

## How it works

```
POST /decide
   │
   ▼
validate.js ── 400 MALFORMED_JSON / MISSING_FIELD / INVALID_FIELD /
   │            UNKNOWN_TYPE / UNKNOWN_SESSION / UNKNOWN_ACCOUNT
   ▼
engine.js  Session (one per session_id)
   │  ├─ duplicate seq → same stored answer · different payload → 409 PAYLOAD_MISMATCH
   │  ├─ early seq waits (request held open) until earlier seqs are processed
   │  ├─ missing seq given up after gap_timeout_ms → late copy gets 409 STALE_SEQ
   │  └─ pipeline: money in → frozen → funds → rules → hold capacity → freeze → apply
   ▼
compiler.js  English rule text → { when, then, stop }   (cached per text)
features.js  event.* fields, built-in facts and f.* features from the night's history
rules.js     all / any / not, strict types, missing ⇒ false, priority + stop
```

| File | Role |
|------|------|
| `src/server.js` | HTTP server (Node `http`, no framework) |
| `src/validate.js` | Request schema checks and error codes |
| `src/engine.js` | Sessions, ordering, idempotency, decision pipeline, ledger, analyst verdicts |
| `src/compiler.js` | Deterministic English → rule compiler following the desk's conventions |
| `src/features.js` | Keyword table: event fields, built-in facts and every `f.*` feature |
| `src/rules.js` | Condition evaluation and decision combination |
| `test/*` | Compiler cases, Night 0 replay, engine behaviour tests |

### The rule compiler (the AI part)

Rules arrive as spoken English. The compiler is hand-written and deterministic (no
external model call, so compilation takes about a millisecond and cannot time out).
It relies on the published conventions of the rule language: numbers in digits,
fixed boundary words ("X or more" → `gte`, "less than X" → `lt`), quoted open-text
values, explicit grouping ("either … or", "both … and", "all of these:", "it is not
the case that …") and fixed outcome words. It works in four stages:

1. **Outcome**: find the decision, reason, freeze and stop words, then cut them from the text.
2. **Rewrite**: turn multi-word phrases into single tokens (`or more`, `is one of`, the four outgoing payment kinds and so on).
3. **Structure**: recursive descent over the tokens, which builds the `all` / `any` / `not` tree.
4. **Clause**: link each phrase to one keyword of the table (window, aggregation, key, event type) and read its operator and value.

Anything the keyword table does not define compiles to a missing fact, which is
always false (and true under `not`), as the rules require.

### Decisions that combine several rules

Rules run in priority order (ties broken by id); a matching rule with *stop* ends
evaluation. When several rules match, the most severe decision wins
(DECLINE > HOLD > APPROVE). `reason_codes` lists the matched rules' reasons in
evaluation order without duplicates (`["NONE"]` if none). The account is frozen
when the final decision is DECLINE and any matched DECLINE rule asks for it.

## Tech stack

- Node.js (JavaScript, CommonJS), built-in `http` module only
- Hosting: Render (free web service)

## AI tools used

- **Claude Code (Anthropic, Claude Opus 5.5)**: AI coding assistant used during the
  event to read the problem statement, design the architecture and write code and
  tests together with the team. Every part of the code was reviewed and explained
  to the team.
- The deployed service calls no AI API at runtime. The English → rule translation
  is a deterministic parser written during the event.

## Credits

No third-party libraries. Problem statement, rule language and Night 0 sample:
Byte City AI Hackathon organisers, Department of CSE, RUET.
