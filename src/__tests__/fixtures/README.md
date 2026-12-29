# Test fixtures

The extension parses DOM that GitHub serves — and GitHub serves several DOMs
at once: A/B rollouts on github.com and older generations on GitHub Enterprise
Server. Fixtures are therefore organized by **DOM era**, and the contract
suite (`../githubDomContract.test.js`) runs every detector against every page
of every era.

## Layout

```
fixtures/
  github_pr_mergify_comment.html   # hand-made timeline fragment
  searchConfigFound.html             # /search results page (config lookup)
  searchConfigNotFound.html
  github_dom_2025_02/                # legacy DOM (closest stand-in for GHES)
    manifest.json
    github_pr_opened.html
    ...
  github_dom_2026_07/                # github.com React DOM, 2026-07 (+ Overview pages 2026-11-10)
    manifest.json
    github_pr_opened.html
    ...
  github_dom_2026_11/                # github.com DOM of 2026-11-25: Overview editor's renamed telemetry tag (+ cancelled-request pages 2026-11-26, merge status panel 2026-12-09)
    manifest.json
    ...
  scenarios/                         # page states screenshots of the extension show
    queue_request_holds.json
```

Root-level files are fragments or non-PR pages loaded with
`loadFixture(name)` / `injectFixtureInDOM(name)`. Era directories hold
sanitized full-page PR captures loaded with
`injectEraFixtureInDOM(era, page)`. `scenarios/` is described under
[Scenarios](#scenarios).

## Eras

An era is a directory named `github_dom_<suffix>` — a github.com capture date
(`github_dom_2025_02`) or a GHES generation (`github_dom_ghes_3_16`). Adding a
directory with a `manifest.json` enrolls it in the contract suite with no
test-code changes; the suite also fails if the manifest and the `.html` files
in the directory don't match exactly.

Keep old eras: GHES deployments serve GitHub's older DOM for years, so an era
is only removed when no supported GHES version serves that DOM generation
anymore. An A/B variant is not a new era — record the affected page as an
additional page in the current era (e.g. `github_pr_opened_sidebar.html`) with
its own manifest entry.

## manifest.json

Per-era metadata plus per-page expectations. `state` is the PR's real state;
the other fields are **what the extension's detectors must derive from this
page's DOM**. Where a detector cannot see a truth on some era (a signal the
DOM no longer carries), the manifest pins that honestly — fixing the extension
then flips the manifest value, a visible one-line diff. Known pinned gaps are
listed in each era's `description`.

| field | meaning |
| -- | -- |
| `path` | PR path the page was captured from; set as the test URL |
| `state` | the PR's real state: `open` \| `draft` \| `merged` \| `closed`. Every state reader must resolve exactly this, on every era |
| `mergifyDetectableFromPage` | page alone proves Mergify is on the repo (app avatar); false on quiet pages of enabled repos where checks are collapsed |
| `authoredByMergify` | header-scoped Mergify-authorship detection outcome |
| `mergedByMergify` | merged-commit timeline entry authored by Mergify |
| `overviewMergedTitle` | the Overview page's summary card carries GitHub's "Merged" title, which the merge queue's merged state is appended to |
| `overviewCard` | what the Overview page's summary card holds from top to bottom once Mergify's row is in it, GitHub's sections by their label; `null` on a page without the card |
| `queued` | a Mergify Merge Queue check reports the PR as queued |
| `baseRef` | base branch readable from the page, or `null` |
| `mergeBoxRowVariants` | `data-mergify-merge-box-row` values the injector must create; `[]` when the page has no anchor |
| `statusCommentId` | the `issuecomment-<id>` the payload poll fetches when no edit textarea is materialized: the latest Mergify status report (an h3 opening on the state's emoji, the status card's image, or an engine up to 8.17's "Merge Queue Status" h1); `null` when there is none |
| `lastCommand` | what `findLastMergifyCommand()` returns: the last `queue` / `dequeue` command on the timeline (a comment opening on the trigger, never one Mergify wrote) and whether it carries a 👍, which Mergify adds once it ran it, as `{ "command", "acknowledged" }`, or `null` |
| `queueButtonState` | what `deriveQueueButtonState()` renders for this page — the outcome the detectors above add up to. `batch` is the one that suppresses the command buttons on a merge-queue batch PR |
| `postsCommand` | `postCommand()` finds the page's new-comment composer, fills it with the `@mergifyio` command and clicks its Comment button: the classic form or the Overview page's React editor. `false` only on a page with no composer |
| `pullRequestAuthor` | the profile path (`/<login>`, or `/apps/<slug>` for an app) of the pull request's author, the only account whose comments the Mergify Stacks panel reads: the opening post's author, or on a page that renders none (the Overview page) the author GitHub's embedded payload names; `null` when the page carries neither |
| `authorCommentIds` | the `issuecomment-<id>`s written by that account, oldest first |

## Recording a new era

Captures must be logged in (GitHub renders the merge box only for a viewer
with write access), which embeds the capturing account into the page — so
**every fixture is sanitized before it lands in this public repo**, and new
captures come from synthetic PRs on sandbox repos, not from live PRs. The
capture + sanitization pipeline lives in the internal
`record-github-fixtures` skill; it drops a ready era directory here, after which only the manifest's ground truth needs writing.
When its sanitizer learns a new rule, run it again over every `.html` file
here, not only the new capture: older captures still carry whatever it used
to miss.

## Scenarios

A scenario is a state of a pull request page that a screenshot of what the
extension draws shows: a recorded page of an era, and what github.com answers
the extension on it. `scenarios/` holds them, one JSON file per set of states;
`../scenarios.js` lists them and builds each one's answers, and
`../scenarios.test.js` renders each with the extension, which must draw the
words the scenario shows and ask github.com for nothing the scenario does not
answer. A pull request that changes what the extension draws adds the states
it changes here, in the set they belong to or in a new file, which the test
enrolls with no test-code changes.

| field | meaning |
| -- | -- |
| `description` | the set's: what its states have in common |
| `payload` | the set's: the queue state payload every scenario of the set starts from |
| `scenarios[].name` | the state, in words; unique in its set |
| `scenarios[].page` | `{ "era", "file" }`: the recorded page, a page of that era's manifest, which gives its path and its status comment |
| `scenarios[].row` | the `data-mergify-merge-box-row` variant the screenshot shows: `default`, the merge box or the Overview page's summary card, or `sidebar`, the merge status panel |
| `scenarios[].checkTitle` | the title of the Mergify Merge Queue check run |
| `scenarios[].payload` | the fields the state sets over its set's payload (a shallow merge): the payload the check run's summary carries, and the page's status comment's source too when the manifest names one (`statusCommentId`) |
| `scenarios[].shows` | words the extension draws for the state in that merge box, in its row or the conditions section above it |

What github.com answers on a scenario's page (`githubAnswers`): the recorded
page at its path, the pull request's checks page linking the Mergify Merge
Queue check run, that run under its title with the payload in its summary,
the checks the merge box lists, none of them running or failed, and, when the
page has a status comment, that comment's source with the payload. Any other
path is a 404, which fails the scenario's test.

Scenarios are public like every fixture: a state names nothing but the sandbox
page it is recorded on and what Mergify writes about it, never a private
repository, its commits or its code, nor a ticket.
