# HYDRA — Repository Audit

Audit of the reference repository **`Jakeschincariol/day-trader-skill`** and what HYDRA may reuse.

| Field | Value |
|---|---|
| Repository | https://github.com/Jakeschincariol/day-trader-skill |
| License | MIT |
| Copyright | © 2026 Jake Schincariol |
| Stack | Python 3.8+, standard library only (no pip dependencies) |
| Audience | Claude Code skills for day trading |
| Platform | Claude Code skills (`.claude/skills` style) with broker MCP connectors |
| Audit date | 2026-12-15 |
| Method | GitHub API tree listing; README, LICENSE, and every `SKILL.md` inspected (frontmatter, headings, "What it never does" sections) |

This document records what was verified versus what is inferred from names/summary text. Nothing in the repository is copied into HYDRA without attribution.

---

## 1. Repository structure

```
day-trader-skill/
├── README.md
├── LICENSE
└── .claude/skills/
    ├── trader-scanner/SKILL.md
    ├── trader-news/SKILL.md
    ├── trader-entry/SKILL.md
    ├── trader-exit/SKILL.md
    ├── trader-timemachine/SKILL.md
    ├── trader-risk/SKILL.md
    ├── trader-budget/SKILL.md
    ├── trader-broker/SKILL.md
    ├── trader-alerts/SKILL.md
    ├── trader-analyst/SKILL.md
    └── trader-pelosi/SKILL.md
```

Each skill is a self-contained directory whose `SKILL.md` describes inputs, workflow, tooling, and safety boundaries. Tooling scripts use the Python standard library only.

---

## 2. Skill inventory

| Skill | Purpose (as documented) | Execution-related | HYDRA decision |
|---|---|---|---|
| `trader-scanner` | Scan markets for "setups" | Yes (trade framing) | **Exclude** framing; reuse multi-symbol scan mechanics later |
| `trader-news` | News aggregation and event tagging for a ticker | No | **Adapt** into `news-intelligence` |
| `trader-entry` | Entry timing and levels | Yes | **Exclude** |
| `trader-exit` | Exit timing and levels | Yes | **Exclude** |
| `trader-timemachine` | Historical replay / what-if | No | **Adapt** into post-MVP `historical-simulation`/`scenario-analysis` |
| `trader-risk` | Risk gating of trades | Yes | **Exclude**; HYDRA shows risk metrics without gating |
| `trader-budget` | Position sizing / capital allocation | Yes | **Exclude** |
| `trader-broker` | Broker connectivity (Alpaca/IBKR) | Yes | **Exclude** outright |
| `trader-alerts` | Price alerts tied to trades | Yes | **Exclude** MVP; alerts may return later as neutral price alerts |
| `trader-analyst` | Analysis write-up of a ticker | Partially | **Adapt** into research synthesis style |
| `trader-pelosi` | Congressional trading disclosures | No | **Exclude** (not relevant to HYDRA scope) |

All eleven skills state explicit boundaries ("What it never does") and refuse actions outside their remit. That refusal discipline is a pattern HYDRA adopts.

---

## 3. Workflows

The README describes a staged day-trading workflow driven by chained skills:

1. `scanner` finds candidate setups.
2. `news` enriches with events.
3. `analyst` writes the thesis.
4. `risk` + `budget` gate and size the trade.
5. `entry`/`exit` produce execution levels.
6. `broker` places the order (MCP to Alpaca/IBKR).
7. `alerts` monitors.
8. `timemachine` replays historical outcomes.

The architecture is a **stage pipeline with JSON artifacts** passed between skills. That idea (structured handoff between stages) is directly reusable; the stages themselves are trading-oriented and are not.

---

## 4. Data sources used

| Source | Use | Type | License/status |
|---|---|---|---|
| Yahoo Finance chart API | Quotes/OHLCV | Unofficial JSON endpoint | No public license; ToS-restricted |
| Stooq CSV | Historical prices | Public CSV | Free, attribution expected |
| Nasdaq Trader symbol lists | Universe of tickers | Public text files | Free |
| SEC EDGAR XBRL / submissions / 8-K | Fundamentals, filings | Official JSON/XML | Public domain, User-Agent required |
| House Clerk PTR PDFs | Congressional trades | Official PDFs | Public |
| Alpaca / IBKR | Broker execution | MCP connectors | Requires accounts/keys |

HYDRA uses the same pattern of layered free sources but with Indonesian-first coverage (Yahoo `.JK` verified working, Frankfurter/ECB, CoinGecko, GDELT, OJK/Bareksa-derived fund data).

---

## 5. Dependencies and portability

- **Python 3.8+ standard library only**; no requirements file or pip installs.
- Scripts rely on `python3` being available on the host and are invoked by the agent.
- Broker access is via MCP servers (external processes), not Python packages.
- Not runnable as-is on Cloudflare Workers (Python subprocess model, filesystem assumptions).

---

## 6. Claude Code-specific elements (not portable)

| Element | Where | Issue for OpenCode/HYDRA |
|---|---|---|
| `${CLAUDE_SKILL_DIR}` | Skill body path references | No documented OpenCode equivalent; use relative paths from the skill directory |
| `argument-hint` frontmatter | Some skills | Not part of OpenCode frontmatter |
| `.claude-plugin` marketplace metadata | Repo-level | Claude-only packaging |
| Broker MCP connectors | trader-broker | Irrelevant and forbidden in HYDRA |
| Subprocess execution of Python scripts | All tool-using skills | Workers cannot spawn processes |

Verified OpenCode conventions (from `opencode.ai/docs/skills`): project skills at `.opencode/skills/<id>/SKILL.md`, global at `~/.config/opencode/skills`; compatibility paths `.claude/skills` and `.agents/skills`; skill ID derived from the directory path; frontmatter `name` is display-only; `description` is required for discovery; supporting files are referenced relative to the skill directory.

---

## 7. Strengths

1. **Deterministic tooling.** Calculations happen in Python, not in the model.
2. **Explicit safety boundaries.** Every skill declares what it never does.
3. **Structured handoffs.** JSON artifacts between stages allow replay and testing.
4. **Data freshness checks** and source citations in the output style.
5. **No heavy dependencies.** Runs anywhere Python exists.
6. **Paper-first safety posture** before broker execution.
7. **Historical replay** concept (`timemachine`) is genuinely useful.
8. **SEC XBRL** fundamentals are authoritative and reusable.

## 8. Weaknesses

1. **Execution-first design.** Broker integration, entries, exits, sizing, and trade gating are central; HYDRA must exclude all of it.
2. **Claude Code coupling.** Path variables, frontmatter, and marketplace packaging do not transfer.
3. **US-centric.** Tickers, SEC, Nasdaq lists, Alpaca/IBKR; no IDX, IDR, or Indonesian funds.
4. **Unofficial primary quotes** (Yahoo) without fallback.
5. **Python subprocess model** incompatible with Workers.
6. **No test suite documented**; no CI.
7. **Single-asset focus per skill**; no unified multi-asset fact sheet.
8. **Congress tracking** is interesting but outside HYDRA's scope and privacy posture.

---

## 9. Reuse matrix

| Concept from reference | HYDRA destination | Decision | Attribution |
|---|---|---|---|
| Stage pipeline with JSON artifacts | `AGENT_ORCHESTRATION.md` (fact sheet) | **Adopt concept** | MIT notice retained |
| Deterministic calculations in code | All skills | **Adopt concept** | – |
| "What it never does" boundaries | Per-skill docs | **Adopt concept** | – |
| Data freshness validation | Adapter envelope | **Adopt concept** | – |
| News dedupe/event tagging | `news-intelligence` | **Adapt concept** | MIT notice |
| Historical replay (`timemachine`) | `historical-simulation` (post-MVP) | **Adapt concept** | MIT notice |
| SEC XBRL fundamentals | `fundamental-analysis` (US only) | **Adapt concept** | SEC public domain |
| Paper-first safety | Product principle | **Adopt concept** | – |
| Scanner setup framing | – | **Exclude** | – |
| Entry/exit levels | – | **Exclude** | – |
| Risk gating / position sizing | – | **Exclude** | – |
| Broker execution | – | **Exclude** | – |
| Price alerts tied to trades | – | **Exclude** (MVP) | – |
| Pelosi/congress tracking | – | **Exclude** | – |

No code is copied in the MVP. If any code is ever adapted, the file must carry:

```
Based on day-trader-skill (https://github.com/Jakeschincariol/day-trader-skill)
Copyright (c) 2026 Jake Schincariol
Licensed under the MIT License.
```

---

## 10. License and attribution

MIT License text (verbatim notice preserved in `THIRD_PARTY_NOTICES.md` at the repository root):

> MIT License
> Copyright (c) 2026 Jake Schincariol
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.

Attribution obligations apply only to reused code/portions, not to ideas; HYDRA nevertheless credits the repository in `THIRD_PARTY_NOTICES.md`.

---

## 11. Verification log

| Item | Status |
|---|---|
| File tree | Verified via GitHub API |
| README workflow | Verified |
| LICENSE (MIT, 2026 Jake Schincariol) | Verified |
| All 11 SKILL.md present | Verified |
| Frontmatter/headings/boundaries | Verified |
| Per-skill internal scripts | Partially inspected; not executed |
| Exact line-level contents of every skill | Not fully reviewed; re-check before any code adaptation |
