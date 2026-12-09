# Mergify browser extension

[DEVELOPMENT.md](DEVELOPMENT.md) covers the build and the tests, and the
`github-dom-testing` skill (`.agents/skills/`) where a new test goes.

## This repository is public

Everything written here is published: the code and its comments, the test
fixtures, branch names, commit messages, and each pull request's title,
description and comments. The merge queue squashes a pull request with its
title and description as the commit message on `main`.

Write what the change does for the code in front of the reader. Why it was
decided, and anything else internal, stays on the Linear ticket. Published
text names none of:

- **Mergify's private and internal repositories**: links into them, their
  pull requests (`monorepo#…`), commits, paths, functions, classes and
  constants. Say what the engine does that the extension relies on ("the
  engine strips invisible characters before it matches a command"), never
  where it does it. `gh repo view Mergifyio/<name> --json visibility` tells
  whether a repository is public.
- **Linear**: a ticket's id or title, a link into the workspace.
- **Customers**: names, organizations, repositories, incidents, support
  ticket or thread ids.
- **Infrastructure and operations**: hostnames, internal URLs, dashboards,
  costs, on-call details.
- **What is not announced**: unreleased features, the roadmap, pricing.
- **Employees**, beyond their public GitHub handle.

Three lines of a commit message are mechanisms and stay, each bare on its own
line with no sentence about it: the closing keyword with the ticket's id
(`Fixes MRGFY-…`), a `Depends-On: <pull request URL>` header, and the
`Co-Authored-By:` trailer. The ticket's id goes nowhere else but the branch
name, which is named for the change, never after the ticket's title.

A test fixture records what the page showed: the sandbox repository's
description and the synthetic pull request's title and body included, so
they carry no ticket id either.

A reference already published on someone else's pull request is fixed after
asking its author: an amend's stack note and the revision history would
describe it again.

`npm run check:internal-leaks` scans every tracked file for the patterns a
reference takes (a ticket's id, a private repository, a Python path, an
internal hostname), and CI runs it on the files and on the pull request's
title and description. A private function's name reads like any other word,
so a clean run does not prove the text is clean.

`scripts/pre-push`, once installed as `DEVELOPMENT.md` says, runs the same
scan on the commits a push sends, their messages and the files they change,
so a reference stops before it reaches GitHub, where a force-push leaves the
old commit reachable by its SHA. The hook is local: `--no-verify` skips it
and an outside contributor's clone does not have it, so the CI job is what
enforces the rule.

## Screenshot what a change draws

When your change alters what the extension draws on a GitHub page, post
before-and-after screenshots of it on its pull request without waiting to be
asked: right after the push that opens the pull request, and again after a
later push that changes what it draws. A reviewer then sees the change without
loading the extension. A change that draws nothing different (a refactor, a
test, the build) gets none.

The screenshots show the scenarios in `src/__tests__/fixtures/scenarios/`:
when none shows a state the change draws, add it in the same pull request, as
the `github-dom-testing` skill says. The internal
`capture-browser-extension-screenshots` skill renders them, and the internal
`pull-request-screenshots` skill posts them and keeps one screenshot comment
on the pull request, the latest, at the bottom. An image shows nothing but
what the extension draws: no account, organization, repository or pull
request title of the page it is drawn on.

When no screenshot can be made, post a comment saying why through the same
posting skill, which replaces the earlier screenshot comments. An agent without
these skills, an outside contributor's for one, says in a comment that no
screenshot is coming. A screenshot is asked for when possible, never a merge
gate.
