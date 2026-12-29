# 0003 Dialogue model provider: OpenAI

Date: 2026-12-29
Approver: project owner (Victor Amega)

## Decision

OpenAI is the dialogue model provider (closes open question Q2).

## Consequences

- Task P3.9 (real model adapter) targets OpenAI. The exact API, model name, structured-output method and limits must be verified against OpenAI's current docs before coding and recorded in `docs/integration-evidence.md`.
- Default tests keep using the scripted fake; no paid calls in CI.
- Data flow: during a live call, the caller's words, the persona sheet, the scenario state and authorized facts are sent to OpenAI. Hidden facts are never sent. The owner confirms this data flow before the first live call.
- An `OPENAI_API_KEY` will be read from the environment only, never logged. No key is needed until live tests (decision 0002).
