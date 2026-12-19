# 0027. A forge commit counts when the forge attributes it to the account

- Status: implemented
- Date: 2026-12-16
- Related: Alex's GitHub account read 5 repositories and 0 of his commits while GitLab worked

## Context

A commit counted only when its author address was one of the account's addresses. For GitHub those are the profile address, `/user/emails` (needs the *Email addresses* permission, which a fine-grained token may lack) and the no-reply address. A commit made with another address (a local `git config user.email`) matched none, so the tile stayed empty although GitHub shows the contributions.

## Decision

GitHub and Forgejo tell which account a commit belongs to (`author.login`). When the link has no typed addresses, a commit counts if its address matches or its forge login is the account's. Typed addresses keep their meaning: only them count. GitLab does not give the login in its list: addresses only.

## Options considered

- Ask for the address in the form: rejected, it is the thing Alex could not see was wrong.
- Search the user's events API for repositories where he contributed without being a member (nixpkgs): bigger change, not done here.

## How

`Commit.login`, `Ask.typed`, `counts()` in `connectors/forge/server/`; README and SPEC.

## Consequences

Repositories the account is not a member of (a public project contributed to by pull request) are still not read.

## Progress

- [x] login match, unit test, docs
