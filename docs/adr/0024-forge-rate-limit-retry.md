# 0024. A forge's "429 too many requests" is waited for

- Status: implemented
- Date: 2026-12-16
- Related: thread "Corriger la connexion à une forge auto-hébergée"

## Context

A GitLab account failed with "The forge answered 429". GitLab (unlike GitHub) sends 429 without any `x-ratelimit-remaining` header, so the forge connector did not recognise it as a rate limit and gave up at once, in the middle of a reading that makes one request per repository page.

## Decision

- Every 429 is a rate limit (`forge.rate_limited`, "the forge's request limit is reached, trying again later").
- Before reporting it, a request is repeated up to 3 times, waiting `Retry-After` seconds when given (else 2, 4, 8), at most 20 s each time.

## How

`connectors/forge/server/remote.rs` (`get`). Test: `too_many_requests_are_retried_then_reported` (a forge that asks to wait once, and one that never stops). No data model change.

## Consequences

A reading may take up to about a minute longer when a forge is rate limiting; the next scheduled reading continues from what was kept.

## Progress

- [x] retry, error code, test
