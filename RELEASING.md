# Releasing the browser extension

Two-stage flow keyed off the immutable-releases policy on
`Mergifyio/*` — once a release is published, its asset list is
locked. So the firefox/chrome/safari artifacts are attached to the
release **as a draft**, before the maintainer clicks Publish.

Anyone who can push to the repository can release, with no approval.
Only the release App, whose key the workflow reads on `main` alone,
creates a tag, so a tag is always a commit of `main`, and a store gets
only the files the workflow built from that commit.

Versions are explicit semver (`X.Y.Z`). The web stores need
monotonic version numbers, so pick the next version by hand; there
is no auto-compute.

## Stage 1 — build the draft

1. Go to **Actions** → **Release** → **Run workflow** (top right of
   the workflow page), on `main`: any other branch is refused.
2. Enter **tag**: the semver version to release, e.g. `1.4.2`. It is
   used as the git tag, the release title, and the `VERSION` stamped
   into the build (artifact names and manifest).
3. Leave **discard** unticked and click **Run workflow**.

The workflow builds the three artifacts from the head of `main` on
`macos-26` (Xcode is needed for the Safari `.pkg`): the zips in a job
that holds no credential, then the Safari `.pkg` from its zip, signed in
a job that runs no npm code. Then, as the release App, it creates the
tag and the draft release, with the assets attached and notes
auto-generated from the PRs merged since the last published release.
Takes ~3 minutes. A run that fails leaves
neither a tag nor a draft: run the workflow again with the same tag.

## Giving up a draft

Run the workflow again with the same **tag** and **discard** ticked. It
deletes the draft and its tag, and refuses a published release. The
version can then be released again, from a newer `main`. Deleting the
draft in the Releases UI is not enough: its tag stays, and only the
release App can delete it.

## Stage 2 — review and publish

1. Go to **Releases** → the new draft.
2. Review the auto-generated notes; edit if needed (drafts are
   mutable).
3. Confirm all three asset names are listed:
   - `mergify-firefox-<tag>.zip`
   - `mergify-chrome-<tag>.zip`
   - `mergify-safari-<tag>.pkg`
4. Click **Publish release**.

Publishing fires `release: published`, which runs the second half of
the workflow. It first asserts the three assets are present and are
the ones stage 1 built from the tagged commit, from the build
provenance stage 1 attests. Then it pushes those exact reviewed bytes
to the three stores from three independent jobs (no rebuild). The
release is immutable from this point on.

So don't replace an asset of a draft: no store would get the release.
Give the draft up and build it again.

## What publishing pushes to the stores

The store jobs run only on Publish (never on the draft stage) and
only for full releases — a release marked **pre-release** is skipped,
so you can stage one without shipping it to the stores.

- **Chrome Web Store** — the job signs in as the store's service
  account (below), uploads `mergify-chrome-<tag>.zip` through the
  Chrome Web Store API and publishes it: the version goes live once the
  store's review approves it.
- **Firefox Add-ons (AMO)** — `web-ext sign --channel listed`, with
  web-ext locked in `release-tools/firefox/`, submits
  `mergify-firefox-<tag>.zip` to Mozilla's review queue. The job exits
  as soon as the version is queued; Mozilla approval is asynchronous
  and happens later on AMO. (web-ext can only sign a source directory,
  so the job unzips the reviewed asset and web-ext repackages the same
  files: identical contents, fresh archive container.)
- **Safari** — `publish-safari-extension.sh` notarizes the pkg with
  `notarytool --wait` and staples it. **Tradeoff:** notarization runs
  *after* Publish, so the stapled pkg can't replace the asset already
  attached to the now-immutable release. The GitHub `.pkg` stays
  unstapled; what persists is the Apple-side notarization (Gatekeeper
  verifies it via an online check, so the unstapled pkg still passes
  on a machine with network access). Stapling here is only a no-op
  belt-and-suspenders.

The Firefox job never fetches web-ext from npm while it holds the AMO
credentials: it installs it with `npm ci` from the lockfile in
`release-tools/firefox/`. Renovate keeps that lockfile current, but it
lists web-ext's next major on its Dependency Dashboard issue and opens
the pull request only once someone ticks it there, since a major can
change the command line the job passes. Check the job's arguments
against web-ext's changelog before ticking it.

The three jobs are independent: if one store fails (e.g. an expired
token, a rejected version), the others still ship and the failed job
goes red so you know exactly which store to retry. To retry a single
store after a fix, re-run that one job from the Actions run.

## Required secrets

Every credential is in one of the repository's **environments**
(Settings → Environments), never in a repository or organization
secret, which a workflow of any branch can read:

- `release-signing`: the Apple signing identity stage 1 signs the
  Safari `.pkg` with. Takes jobs of `main` only.
- `release-tag`: the release App's key. Takes jobs of `main` only.
- `stores`: the credentials stage 2 publishes with. Takes jobs of a
  version tag only.

Set one with:

```
gh secret set <name> --repo Mergifyio/browser-extension --env <environment>
```

The release won't reach a store until its secrets are set in `stores`;
a missing secret just fails that one store's job.

| Secret | Used by | What it is |
| --- | --- | --- |
| `BROWSER_EXT_GOOGLE_EXTENSION_ID` | Chrome | The extension's ID in the Web Store. |
| `BROWSER_EXT_GOOGLE_PUBLISHER_ID` | Chrome | The developer-account (publisher) id, not the extension id. Required by the Web Store API v2. Find it in the dashboard URL: `chrome.google.com/webstore/devconsole/<publisher-id>`. |
| `BROWSER_EXT_MOZILLA_ISSUER` | Firefox | AMO API key (JWT issuer), from addons.mozilla.org → Manage API Keys. |
| `BROWSER_EXT_MOZILLA_JWT_SECRET` | Firefox | AMO API secret (JWT secret) for that key. |
| `BROWSER_EXT_APPLE_CONNECT_KEY_P8` | Safari | Base64 of the App Store Connect API key `AuthKey_ASA5Z72QVK.p8`. Generate with `base64 -i AuthKey_ASA5Z72QVK.p8 \| pbcopy`. |

Stage 1 signs the Safari `.pkg` with the two secrets of `release-signing`:
`BROWSER_EXT_APPLE_CERTIFICATE_P12` (base64 of a `.p12` holding the
`Developer ID Application` + `Developer ID Installer` identities and
their private keys) and `BROWSER_EXT_APPLE_CERTIFICATE_PASSWORD` (its
export password). The team id, issuer id and key id are hardcoded in
`publish-safari-extension.sh`; only the `.p8` key itself comes from the
secret above.

## The Chrome Web Store's service account

The Chrome job stores no Google credential. It signs in as the Google
Cloud service account
`gha-chrome-web-store@oidc-438117.iam.gserviceaccount.com` with its
GitHub ID token (`id-token: write`, on that job only), through the
workload identity provider `release.yaml` names, and gets a 10-minute
access token for the Chrome Web Store API.

The Chrome Web Store developer dashboard names that account under
**Account**, which takes one service account per publisher: removing it
there stops the release from publishing to Chrome.

The provider admits only an ID token of:

- this repository, by its ID;
- a `release` event;
- a job of `.github/workflows/release.yaml` at a tag;
- a GitHub-hosted runner.

So renaming `release.yaml`, publishing from another workflow or event,
or moving the job to a self-hosted runner breaks the sign-in.

## Manual fallback

If you need to push a store by hand (e.g. a job is red and you'd
rather not re-run it), the original manual paths still work:

- **Chrome Web Store** — upload `mergify-chrome-<tag>.zip` via the
  Web Store Developer Dashboard.
- **Firefox Add-ons** — upload `mergify-firefox-<tag>.zip` via AMO.
- **Safari** — notarize and staple the pkg locally:
  ```
  ./publish-safari-extension.sh ./mergify-safari-<tag>.pkg
  ```

## Do not

- **Don't click "Draft a new release" in the Releases UI**, nor run
  `gh release create` from your laptop. GitHub refuses to publish a
  release whose tag the release App did not create, and one published
  on a tag it did create has no build artifacts: it is immutable, so
  its version is lost.

## If stage 2 fails

The release is already published and immutable, so what you do depends
on *which* job went red.

- **`assert artifacts attached` failed** — the release has no build
  artifacts, i.e. it was created outside the workflow (e.g. straight
  from the Releases UI), or an artifact is not the one stage 1 built.
  The store jobs are gated on this assert, so they didn't run. Re-run
  the job if its log shows GitHub failed to answer. Otherwise release
  the next version: GitHub never takes the tag of a published release
  again, even once the release is deleted.
- **A store job failed** (`publish to Chrome Web Store`, `publish to
  Firefox Add-ons (AMO)`, `notarize and staple the Safari pkg`) — the
  release itself is fine; only that one store didn't get the new
  version. Usually a bad/expired secret or a store-side rejection, and
  for Chrome a refused sign-in (see the service account above). Fix
  the cause, then **re-run just that job** from the Actions run (or use
  the manual fallback above). Do **not** delete the release — the other
  stores already shipped and the bytes are immutable.
