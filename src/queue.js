import { MergifyCache } from "./cache.js";
import { debug } from "./debug.js";
import {
    getPullRequestData,
    isGitHubPullRequestPage,
    isMergifyBotComment,
    MERGIFY_APP_LOGIN,
    readEmbeddedPullRequestPayload,
    readPrStatusFromDocument,
    timelineComments,
} from "./dom.js";
import { getLogoSvg, parseSvg } from "./logo.js";
import { buildOverviewRow } from "./overviewRow.js";
import {
    conditionMark,
    isUntargetedBaseCheckPage,
    parseQueueConditionsPage,
    readCheckStates,
} from "./queueConditions.js";
import {
    buildQueueSection,
    CONDITIONS_SECTION_ATTR,
    octicon,
    placeQueueConditionsSection,
    QUEUE_PAYLOAD_STATES,
    sectionStartsExpanded,
    sectionView,
} from "./queueConditionsSection.js";
import {
    describeQueueRequestHold,
    readQueueDetail,
    readQueueRequestHold,
    stackRequestAbove,
} from "./queueDetail.js";
import { resetStackState } from "./stacks.js";

const QUEUE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true" focusable="false"><path d="M2 4a1 1 0 1 0 0-2 1 1 0 0 0 0 2Zm3.75-1.5a.75.75 0 0 0 0 1.5h8.5a.75.75 0 0 0 0-1.5h-8.5Zm0 5a.75.75 0 0 0 0 1.5h8.5a.75.75 0 0 0 0-1.5h-8.5Zm0 5a.75.75 0 0 0 0 1.5h8.5a.75.75 0 0 0 0-1.5h-8.5ZM3 8a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm-1 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"/></svg>`;

const LOGS_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0Zm0 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 4.75a.75.75 0 0 1 1.5 0v3.44l1.97 1.97a.75.75 0 1 1-1.06 1.06l-2.19-2.19a.75.75 0 0 1-.22-.53Z"/></svg>`;

export function formatEta(etaIso, now = Date.now()) {
    if (etaIso == null) return "";
    const eta = Date.parse(etaIso);
    if (Number.isNaN(eta)) return "";
    const deltaMs = eta - now;
    if (deltaMs < 0) {
        const overdueMin = Math.round(-deltaMs / 60000);
        return `overdue by ${overdueMin}m`;
    }
    if (deltaMs <= 5000) return "any moment";
    if (deltaMs < 60000) return `~${Math.round(deltaMs / 1000)}s`;
    return `~${Math.round(deltaMs / 60000)}m`;
}

export const MERGED_MESSAGES = [
    "Merged while you weren't looking ✨",
    "Another one bites the queue 🎶",
    "Delivered. You're welcome 😎",
    "Merged faster than you can say 'LGTM'",
    "One less PR on your plate 🍽️",
    "Clean merge, zero drama ✅",
    "Shipped it! Back to coffee ☕",
    "This PR has left the queue 🚀",
    "Merged. No humans were harmed 🤖",
    "Queue in, merge out. Easy 🎯",
    "That's a wrap on this one 🌯",
    "Deployed to main, guilt-free 🌟",
];

// Descriptions that indicate the PR is actually in the merge queue
export const QUEUED_DESCRIPTIONS = [
    "In merge queue",
    "Queued for merge",
    "Running merge queue checks",
    "Merge queue checks ended",
];

export let lastKnownQueueState = false;
// What the pull request is waiting on to enter the queue, read from the
// "Mergify Merge Queue" check run (see queueConditions.js). null when the
// check lists nothing unmet: a pull request that matches its conditions, one
// the queue already holds, or a page we could not read.
export let lastKnownQueueConditions = null;
// Whether that check says no queue rule targets the pull request's base
// branch: a row drawn from an earlier check goes, where a check about
// something else keeps it.
let lastKnownQueueUntargeted = false;
// Whether the merge-box conditions row is unfolded on THIS pull request. Kept
// in memory only, so a rebuild of the row keeps it and the next pull request
// starts at the row's default: persisting it would bring the tree back on
// every pull request, differently for each teammate. null until a click, the row's
// own default (unfolded only when no rule can match) until then.
let conditionsSectionExpanded = null;
// A queue command this page just posted on a pull request whose conditions
// matched: { pull, at }. Until the queue confirms (a payload queued since),
// the row says the pull request is joining, rather than reading a check and a
// status comment the queue is still rewriting.
let queueJoinRequest = null;
const QUEUE_JOIN_WINDOW_MS = 3 * 60 * 1000;
// A payload's queued_at may be stamped slightly before the click reached us.
const QUEUE_JOIN_CLOCK_SKEW_MS = 60 * 1000;
export let queueStateInitialized = false;
export let queuePollTimer = null;
export const QUEUE_POLL_INTERVAL = 15000;

// Marker for the rows we inject. Use a data attribute rather than an id so
// the row can coexist multiple times across the legacy merge box and the new
// merge-status sidebar without clashing on uniqueness. Also avoids matching
// GitHub's native <section id="mergify"> for the Mergify GitHub App check.
export const MERGE_BOX_ROW_ATTR = "data-mergify-merge-box-row";

// Tells the Overview page's summary card row, a "default" one that also draws
// the queue's state, apart from the merge box's.
const OVERVIEW_ROW_ATTR = "data-mergify-overview-row";

export function resetQueueState() {
    lastKnownQueueState = false;
    lastKnownQueueConditions = null;
    lastKnownQueueUntargeted = false;
    conditionsSectionExpanded = null;
    queueJoinRequest = null;
    queueStateInitialized = false;
    if (queuePollTimer) {
        clearTimeout(queuePollTimer);
        queuePollTimer = null;
    }
    stopEtaTicker();
    resetStackState();
}

export async function fetchQueueStateIfNeeded() {
    if (queueStateInitialized) return;
    queueStateInitialized = true;
    await fetchQueueState();
}

export function scheduleQueueStatePoll() {
    if (queuePollTimer) return;
    queuePollTimer = setTimeout(async () => {
        queuePollTimer = null;
        if (!isGitHubPullRequestPage()) return;
        const previousState = lastKnownQueueState;
        const previousConditions = lastKnownQueueConditions;
        const previousUntargeted = lastKnownQueueUntargeted;
        await fetchQueueState();
        if (
            previousState !== lastKnownQueueState ||
            previousConditions !== lastKnownQueueConditions ||
            previousUntargeted !== lastKnownQueueUntargeted
        )
            updateAllMergifyRows();
        if (isGitHubPullRequestPage()) scheduleQueueStatePoll();
    }, QUEUE_POLL_INTERVAL);
}

export function isMergifyQueueCheckQueued(text) {
    return QUEUED_DESCRIPTIONS.some((desc) => text.includes(desc));
}

export function isPullRequestOpen() {
    const status = readPrStatusFromDocument(document);
    // Assume open when the page carries no readable state: the row is worth
    // showing on an unrecognized page, and every closed-PR behaviour it gates
    // is a removal.
    if (status === null) return true;
    return status === "open" || status === "draft";
}

export function isPullRequestDraft() {
    return readPrStatusFromDocument(document) === "draft";
}

// True when the PR opener is the Mergify GitHub App. The embedded payload
// names the author outright and is authoritative wherever it exists; the
// header-meta path stays for the DOM generation that has no payload, scoped to
// the header so a Mergify bot *comment* further down the timeline can't be
// mistaken for the PR author.
export function isPullRequestAuthoredByMergify() {
    const payload = readEmbeddedPullRequestPayload();
    if (payload) return payload.author?.login === MERGIFY_APP_LOGIN;

    const header = document.querySelector(".gh-header-meta");
    return header ? isMergifyBotComment(header) : false;
}

// A merge-queue batch PR is the draft the engine opens to run a batch's CI:
// draft AND authored by the Mergify App. The head-branch prefix is per-rule
// config, so it is deliberately not part of the signal.
export function isMergeQueueBatchPr() {
    return isPullRequestDraft() && isPullRequestAuthoredByMergify();
}

// A batch PR page for the purpose of the informational links. While open a
// batch PR is a draft (isMergeQueueBatchPr); once closed the draft pill is gone,
// so fall back to Mergify authorship. This also matches closed Mergify
// config/backport PRs, whose queue and logs links point nowhere useful anyway.
export function isBatchPrContext() {
    return (
        isMergeQueueBatchPr() ||
        (!isPullRequestOpen() && isPullRequestAuthoredByMergify())
    );
}

export function wasMergedByMergify() {
    const timelineItems = document.querySelectorAll(".TimelineItem");
    for (const item of timelineItems) {
        if (!item.textContent.includes("merged commit")) continue;
        if (item.querySelector('a[href="/apps/mergify"]')) return true;
    }
    // The Overview page (an opt-in preview since 2026-11) has no merge event
    // in its timeline: its summary card names who merged, as a link to their
    // profile.
    return !!document.querySelector(
        'section[aria-label="Recommended action"] a[href="/mergify[bot]"]',
    );
}

export function getMergedMessage() {
    // Use PR number as seed for consistent message per PR
    const data = getPullRequestData();
    const index = Number.parseInt(data.pull, 10) % MERGED_MESSAGES.length;
    return MERGED_MESSAGES[index];
}

export function isMergifyEnabledOnTheRepo(hasMergifyConfiguration) {
    const appIconUrl = "https://avatars.githubusercontent.com/in/10562";
    const appIconFound = document.querySelector(`img[src^="${appIconUrl}?"]`);
    if (appIconFound) {
        const { org, repo } = getPullRequestData();
        const mergifyCache = new MergifyCache();
        const cachedValue = mergifyCache.get(org, repo);
        // Mergify is detected - update cache if it differs
        if (cachedValue !== true) {
            mergifyCache.update(org, repo, true);
        }
        return true;
    }
    return hasMergifyConfiguration;
}

export async function getMergifyConfigurationStatus() {
    const mergifyCache = new MergifyCache();
    const { org, repo } = getPullRequestData();
    const cachedValue = mergifyCache.get(org, repo);
    if (cachedValue) {
        return true;
    }

    const response = await fetch(
        `/search?q=repo%3A${org}%2F${repo}+%28.mergify.yml+OR+.mergify%2Fconfig.yml+OR+.github%2Fmergify.yml%29&type=code`,
    );
    const html = await response.text();

    // Parse into a DOM
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");
    const h2 = doc.querySelector("h2#search-results-count");
    debug(h2?.textContent.trim());

    // Find and match the <h2>
    const match = doc
        .querySelector("h2#search-results-count")
        ?.textContent.trim()
        .match(/^(?<count>\d+) files?$/);

    debug(match);
    const found = Boolean(match && Number.parseInt(match.groups.count, 10) > 0);
    debug(found);
    debug(cachedValue);

    if (cachedValue !== found) {
        debug("update");
        mergifyCache.update(org, repo, found);
    }
    return found;
}

export function isPullRequestQueued() {
    // Read from expanded checks list if available
    const checksSection = document.querySelector(
        'section[aria-label="Checks"]',
    );
    if (checksSection) {
        const listItems = checksSection.querySelectorAll("li");
        if (listItems.length > 0) {
            let queued = false;
            for (const li of listItems) {
                if (!li.textContent.includes("Mergify Merge Queue")) continue;
                // Check the description text to distinguish "queued" from "evaluating"
                if (isMergifyQueueCheckQueued(li.textContent)) {
                    queued = true;
                    break;
                }
            }
            lastKnownQueueState = queued;
        }
    }
    return lastKnownQueueState;
}

// The /checks page sidebar links the check run as
// `href="…/checks?check_run_id=<id>">`, a newline and indentation, then
// `<span>Mergify Merge Queue</span>`. The match runs on the page's main
// thread at every poll, and the page puts text contributors control (check
// run names and summaries, repeated in an escaped JSON copy ahead of the
// sidebar) before that link. So every repetition is bounded (a check run id
// is 64-bit: at most 20 digits) and no two can claim the same characters:
// `(\d+)[^>]*` backtracks quadratically on a long digit run and freezes the
// tab.
const MERGE_QUEUE_CHECK_RUN_RE =
    /check_run_id=(\d{1,20})(?!\d)[^<>]{0,1000}>\s*<span>Mergify Merge Queue/;

// The id of the "Mergify Merge Queue" check run in the /checks page HTML,
// or null when the pull request has none.
export function findMergeQueueCheckRunId(checksHtml) {
    const match = checksHtml.match(MERGE_QUEUE_CHECK_RUN_RE);
    return match ? match[1] : null;
}

export async function fetchQueueState() {
    const urlAtFetch = window.location.pathname;
    const data = getPullRequestData();
    debug("fetchQueueState: starting for", data.org, data.repo, data.pull);
    try {
        // Step 1: Fetch the checks page to find the Mergify Merge Queue check run ID
        const checksResponse = await fetch(
            `/${data.org}/${data.repo}/pull/${data.pull}/checks`,
        );
        if (window.location.pathname !== urlAtFetch) return lastKnownQueueState;
        if (!checksResponse.ok) {
            debug(
                "fetchQueueState: checks page returned",
                checksResponse.status,
            );
            return lastKnownQueueState;
        }

        const checksHtml = await checksResponse.text();
        debug(
            "fetchQueueState: checks page loaded,",
            checksHtml.length,
            "chars",
        );
        const checkRunId = findMergeQueueCheckRunId(checksHtml);
        if (!checkRunId) {
            debug("fetchQueueState: no Mergify Merge Queue check run found");
            lastKnownQueueState = false;
            lastKnownQueueConditions = null;
            lastKnownQueueUntargeted = false;
            return lastKnownQueueState;
        }

        debug("fetchQueueState: found check_run_id", checkRunId);

        // Step 2: Fetch the specific check run page to get the description
        const runResponse = await fetch(
            `/${data.org}/${data.repo}/runs/${checkRunId}`,
        );
        if (window.location.pathname !== urlAtFetch) return lastKnownQueueState;
        if (!runResponse.ok) {
            debug("fetchQueueState: run page returned", runResponse.status);
            return lastKnownQueueState;
        }

        const runHtml = await runResponse.text();
        if (window.location.pathname !== urlAtFetch) return lastKnownQueueState;
        lastKnownQueueState = isMergifyQueueCheckQueued(runHtml);
        lastKnownQueueUntargeted = isUntargetedBaseCheckPage(runHtml);
        const conditions = parseQueueConditionsPage(
            runHtml,
            `/${data.org}/${data.repo}/runs/${checkRunId}`,
        );
        if (conditions?.entry && !lastKnownQueueState) {
            conditions.checkStates = await _fetchCheckStates(data);
            if (window.location.pathname !== urlAtFetch)
                return lastKnownQueueState;
        }
        // Keep the previous tree when the new one is the same, so the poll's
        // identity check above only re-renders on a real change.
        if (
            JSON.stringify(conditions) !==
            JSON.stringify(lastKnownQueueConditions)
        ) {
            lastKnownQueueConditions = conditions;
        }
        debug("fetchQueueState: result =", lastKnownQueueState);
    } catch (error) {
        debug("Failed to fetch queue state:", error);
    }
    return lastKnownQueueState;
}

// Which checks GitHub shows running or failed on the pull request, from the
// JSON its merge box loads: the conditions the tree marks with GitHub's
// spinner or red x. Empty when it cannot be read; the tree then marks them as
// still to do.
async function _fetchCheckStates(data) {
    try {
        const response = await fetch(
            `/${data.org}/${data.repo}/pull/${data.pull}/page_data/status_checks`,
            {
                headers: {
                    Accept: "application/json",
                    "X-Requested-With": "XMLHttpRequest",
                },
            },
        );
        if (!response.ok) return {};
        return readCheckStates(await response.json());
    } catch (error) {
        debug("fetchQueueState: no check states:", error);
        return {};
    }
}

// What may come before the trigger: the engine allows whitespace, after
// removing control characters and format characters such as a zero-width
// space or a word joiner.
// What the engine strips from a comment before matching a command: control
// characters but tab and line breaks, and format characters such as a
// zero-width space or a word joiner.
const INVISIBLE_CHARACTERS =
    /(?![\t\n\r])\p{Cc}|[\u00ad\u0600-\u0605\u061c\u06dd\u070f\u08e2\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/gu;
// A command as the engine matches it: the trigger as a mention or as the URL
// of Mergify's account, then the command. `requeue` is a deprecated alias of
// `queue`.
const QUEUE_COMMAND_REGEX =
    /^\s*(?:@|https:\/\/github\.com\/)mergify(?:io)? (dequeue|requeue|queue)\b/i;

// The text a command is matched on, as the engine sees it. The trigger and
// the command fit in a few dozen characters: the rest of a long paragraph
// is not worth stripping on every lookup.
function _visibleText(node) {
    return node.textContent.slice(0, 256).replace(INVISIBLE_CHARACTERS, "");
}

function _leadingNode(node) {
    for (const child of node.childNodes) {
        if (child.nodeType !== Node.TEXT_NODE || _visibleText(child).trim()) {
            return child;
        }
    }
    return null;
}

// The command a comment body opens with, "queue" or "dequeue", else null. The
// engine runs one only when the comment's markdown starts with the trigger:
// never named mid-sentence, as Mergify's own reports
// and people asking about it do ("post a `@mergifyio queue` comment"), nor
// inside a quote, a list, a heading or a code span, whose markers the
// rendered text no longer shows. So the body must open on a paragraph whose
// first node is plain text or the mention link.
function _openingCommand(body) {
    let lead = _leadingNode(body);
    if (lead?.nodeName === "P") lead = _leadingNode(lead);
    if (!lead || (lead.nodeType !== Node.TEXT_NODE && lead.nodeName !== "A")) {
        return null;
    }
    const match = QUEUE_COMMAND_REGEX.exec(_visibleText(lead.parentNode));
    if (!match) return null;
    const command = match[1].toLowerCase();
    return command === "requeue" ? "queue" : command;
}

// The last queue command a person posted, with the comment holding it.
function _lastCommand() {
    // The engine runs a command from a comment only (issue_comment events),
    // never from the description, a review or what the composer previews.
    const comments = timelineComments();
    for (let i = comments.length - 1; i >= 0; i--) {
        // The Overview page's comment body is a bare .markdown-body.
        const body = comments[i].querySelector(".comment-body, .markdown-body");
        if (!body) continue;
        // The engine never runs its own comments as commands.
        if (isMergifyBotComment(comments[i])) continue;
        const command = _openingCommand(body);
        if (command) return { comment: comments[i], command };
    }
    return null;
}

export function findLastMergifyCommand() {
    const last = _lastCommand();
    if (!last) return null;
    // Mergify acknowledges a command with a 👍. The Overview page labels
    // each reaction button with its emoji and count ("👍 1 reaction").
    const acknowledged = !!last.comment.querySelector(
        'button.social-reaction-summary-item[value^="THUMBS_UP"], button[aria-label^="👍"]',
    );
    return { command: last.command, acknowledged };
}

export function deriveQueueButtonState() {
    if (!isPullRequestOpen()) {
        return wasMergedByMergify() ? "merged" : "closed";
    }
    // A batch PR renders no action buttons at all — Mergify owns the branch,
    // so queueing or commanding it would invalidate the batch.
    if (isMergeQueueBatchPr()) return "batch";
    const checkRunQueued = isPullRequestQueued();
    // The check holds a queue request out of the queue only when there is one.
    const held = !checkRunQueued && Boolean(lastKnownQueueConditions?.hold);
    const lastCmd = findLastMergifyCommand();
    // Only show pending state when the command hasn't been acknowledged yet.
    // Once Mergify thumbs-ups the comment, it was processed — trust the check run.
    if (lastCmd && !lastCmd.acknowledged) {
        if (lastCmd.command === "queue" && !checkRunQueued) {
            // A draft can't actually be queued, so don't show a perpetual
            // "queuing…" spinner for a stale queue command on a draft.
            return isPullRequestDraft() ? "draft" : "queuing";
        }
        if (lastCmd.command === "dequeue" && (checkRunQueued || held))
            return "dequeuing";
    }
    if (checkRunQueued) return "queued";
    // A draft PR that isn't queued can't be added — grey out the "Add to merge
    // queue" action. Checked AFTER the queued/dequeue logic so a PR that's
    // already in the queue keeps its dequeue affordance even as a draft (e.g.
    // converted to draft while queued); draft only disables the add action.
    if (isPullRequestDraft()) return "draft";
    return held ? "requested" : "unqueued";
}

// The Overview editor's Comment button carries GitHub's telemetry tag. GitHub
// renamed the attribute in November 2026, and a page from an older deploy
// still serves the old one.
const OVERVIEW_COMMENT_SUBMIT_SELECTOR = [
    'button[data-telemetry-action="pull_requests.comments.submit"]',
    'button[data-dd-action-name="pull_requests.comments.submit"]',
].join(",");

// The pull request's new-comment composer: { field, submit }, or null when the
// page has none. The classic view serves a server-rendered form; the Overview
// page (an opt-in preview since 2026-11) serves a React markdown editor whose
// textarea id is generated per render, so it is found from its submit button.
export function findCommentComposer() {
    const classicField = document.querySelector("#new_comment_field");
    const classicSubmit = Array.from(
        document.querySelectorAll("#partial-new-comment-form-actions button"),
    ).find((el) => el.textContent.trim() === "Comment");
    if (classicField && classicSubmit) {
        return { field: classicField, submit: classicSubmit };
    }
    // Last match: reply and edit editors render inside the comment list,
    // above the page's own composer at its foot.
    const submits = document.querySelectorAll(OVERVIEW_COMMENT_SUBMIT_SELECTOR);
    for (const submit of Array.from(submits).reverse()) {
        const field = submit.closest("fieldset")?.querySelector("textarea");
        if (field) return { field, submit };
    }
    return null;
}

// Returns whether the command was submitted.
export function postCommand(command) {
    const composer = findCommentComposer();
    if (!composer) {
        debug(
            `No comment composer on the page: @mergifyio ${command} not posted`,
        );
        return false;
    }
    const { field } = composer;
    field.removeAttribute("disabled");
    // The Overview editor is a controlled React textarea: React keeps the
    // Comment button inactive until it registers an edit, which takes an
    // `input` event. The prototype's setter, because a page-world `.value =`
    // goes through React's own value tracker, which then sees no change.
    const setValue = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(field),
        "value",
    ).set;
    setValue.call(field, `@mergifyio ${command}`);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    // Looked up only now: on the Overview page, the first @mention typed into
    // an empty composer makes React replace the Comment button, and a click
    // on the detached one posts nothing.
    const submit = findCommentComposer()?.submit;
    if (!submit) return false;
    submit.removeAttribute("disabled");
    submit.click();
    return true;
}

export function postCommandAndUpdate(command) {
    if (!postCommand(command)) return;
    if (command === "queue" && lastKnownQueueConditions?.met) {
        queueJoinRequest = { pull: getPullRequestData().pull, at: Date.now() };
    } else if (command === "dequeue") {
        // Cancelled before the queue answered: nothing is joining any more.
        queueJoinRequest = null;
    }
    for (const row of document.querySelectorAll(`[${MERGE_BOX_ROW_ATTR}]`)) {
        updateMergifyRow(row);
    }
    syncQueueConditionsSections();
}

// Whether the queue command posted from this page still waits for the queue
// to answer it: no payload queued since the click, nor a hold, within the
// window. The click needed conditions that matched, so a hold came after it.
function _joiningQueue(payload) {
    const request = queueJoinRequest;
    if (!request) return false;
    if (
        request.pull !== getPullRequestData().pull ||
        Date.now() - request.at > QUEUE_JOIN_WINDOW_MS
    ) {
        queueJoinRequest = null;
        return false;
    }
    const queuedAt = Date.parse(payload?.queued_at ?? "");
    const answered =
        (payload &&
            QUEUE_PAYLOAD_STATES.has(payload.state) &&
            queuedAt >= request.at - QUEUE_JOIN_CLOCK_SKEW_MS) ||
        _queueRequestHold(payload) !== null;
    if (answered) queueJoinRequest = null;
    return !answered;
}

// What holds the pull request's queue request out of the queue, besides its
// conditions: its status report's payload says it, its merge queue check too,
// the only one to say it before there is a report. Null beside a payload in
// another state: the pull request is in the queue, or left it.
function _queueRequestHold(payload) {
    if (payload && payload.state !== "waiting") return null;
    return (
        readQueueRequestHold(payload) ?? lastKnownQueueConditions?.hold ?? null
    );
}

export function buildMergeBoxButton(
    command,
    label,
    tooltip,
    disabled,
    variant,
) {
    const button = document.createElement("button");
    button.setAttribute("type", "button");
    button.setAttribute("title", tooltip);
    if (disabled) {
        button.setAttribute("disabled", "disabled");
    }
    button.onclick = () => postCommand(command);
    button.style.cssText = `
        border: none;
        border-radius: 6px;
        box-sizing: border-box;
        cursor: pointer;
        font-family: inherit;
        font-size: 14px;
        font-weight: 600;
        height: 32px;
        line-height: 21px;
        padding: 0 12px;
        white-space: nowrap;
        flex-shrink: 0;
    `;

    if (variant === "primary") {
        button.style.backgroundColor =
            "var(--button-primary-bgColor-rest, #238636)";
        button.style.color = "var(--button-primary-fgColor-rest, #ffffff)";
        button.style.border =
            "1px solid var(--button-primary-borderColor-rest, transparent)";
    } else if (variant === "danger") {
        button.style.backgroundColor =
            "var(--button-danger-bgColor-rest, #da3633)";
        button.style.color = "var(--button-danger-fgColor-rest, #ffffff)";
        button.style.border =
            "1px solid var(--button-danger-borderColor-rest, transparent)";
    } else {
        button.style.backgroundColor =
            "var(--button-default-bgColor-rest, #21262d)";
        button.style.color = "var(--button-default-fgColor-rest, #e6edf3)";
        button.style.border =
            "1px solid var(--button-default-borderColor-rest, #30363d)";
        button.style.fontWeight = "normal";
    }

    if (disabled) {
        button.style.opacity = "0.5";
        button.style.cursor = "not-allowed";
    }

    button.textContent = label;
    return button;
}

// Grey out a button while keeping its tooltip hoverable: a real `disabled`
// attribute suppresses hover/pointer events (hiding the explanation), so mark
// it aria-disabled, dim it, and neutralize the click instead.
function neutralizeButton(btn) {
    btn.setAttribute("aria-disabled", "true");
    btn.style.opacity = "0.5";
    btn.style.cursor = "not-allowed";
    btn.onclick = (event) => event.preventDefault();
}

// `conditions` are the queue entry conditions the check reports: an add
// button for a pull request that does not match them yet is drawn grey, the
// way GitHub greys its own merge button, and says the request will wait.
// `hold` is what else holds the pull request's queue request out of the queue
// (_queueRequestHold): its request then waits on that, not on its conditions.
export function buildQueueButton(state, conditions, hold = null) {
    let btn;
    switch (state) {
        case "queuing":
        case "dequeuing":
            btn = buildMergeBoxButton(
                state === "queuing" ? "queue" : "dequeue",
                state === "queuing"
                    ? "Adding to merge queue…"
                    : "Removing from merge queue…",
                "Waiting for Mergify to process…",
                true,
                "secondary",
            );
            break;
        case "draft":
            btn = buildMergeBoxButton(
                "queue",
                "Add to merge queue",
                "Draft pull requests can't be queued — mark it ready for review first",
                false,
                "primary",
            );
            neutralizeButton(btn);
            break;
        case "queued":
            btn = buildMergeBoxButton(
                "dequeue",
                "Remove from merge queue",
                "Remove the pull request from the merge queue",
                false,
                "danger",
            );
            btn.onclick = () => postCommandAndUpdate("dequeue");
            break;
        case "requested": {
            // The queue command is recorded: offering to add the pull request
            // again would say it is not. It is not in the queue either, so
            // this is GitHub's "Disable auto-merge", not a red removal.
            // A dequeue on a stack member holding a copy of the request raised
            // above cancels that request, for every member it covers.
            const above = stackRequestAbove(
                hold,
                Number(getPullRequestData().pull),
            );
            btn = buildMergeBoxButton(
                "dequeue",
                above
                    ? "Cancel queue request for the stack"
                    : "Cancel queue request",
                above
                    ? `Cancel the queue request raised on #${above}, for the whole stack up to #${above}`
                    : hold
                      ? "Cancel the pull request's queue request"
                      : "The pull request enters the merge queue once its queue conditions match: cancel the request",
                false,
                "secondary",
            );
            btn.onclick = () => postCommandAndUpdate("dequeue");
            break;
        }
        default: {
            // A check naming a hold reads `met: false` whatever its conditions.
            const unmet = conditions?.met === false && !conditions.hold;
            btn = buildMergeBoxButton(
                "queue",
                "Add to merge queue",
                unmet
                    ? "Add the pull request to the merge queue: it enters once its queue conditions match"
                    : "Add the pull request to the merge queue",
                false,
                unmet ? "secondary" : "primary",
            );
            btn.onclick = () => postCommandAndUpdate("queue");
            break;
        }
    }
    btn.setAttribute("data-mergify-queue-btn", state);
    return btn;
}

// Append the Refresh button to a container. On a batch PR it is
// omitted — Mergify owns the branch, so any command here would invalidate the
// batch.
function appendRefreshButton(container) {
    if (isMergeQueueBatchPr()) return;
    container.appendChild(
        buildMergeBoxButton(
            "refresh",
            "Refresh",
            "Trigger Mergify to reevaluate the pull request",
            false,
            "secondary",
        ),
    );
}

function _buildRefreshIconButton() {
    const button = buildMergeBoxButton(
        "refresh",
        "",
        "Refresh",
        false,
        "secondary",
    );
    button.setAttribute("aria-label", "Refresh");
    button.style.width = "32px";
    button.style.padding = "0";
    button.style.display = "grid";
    button.style.placeItems = "center";
    button.appendChild(octicon("sync"));
    return button;
}

// Append the queue and logs links via the caller's appendLink(href, text, svg),
// honoring batch-PR restrictions: the queue link points at the batch peek
// drawer while the batch PR is open and is dropped once it closes (the batch
// has drained — nothing to open); the logs link points at the batch-filtered
// activity log on batch PRs — kept on closed ones, where the batch's event
// history is the post-mortem trail.
function appendBatchAwareLinks(appendLink) {
    const batch = isBatchPrContext();
    if (!batch || isPullRequestOpen()) {
        appendLink(getMergeQueueLink(), "Queue", QUEUE_ICON_SVG);
    }
    appendLink(
        batch ? getBatchActivityLogLink() : getPullRequestActivityLogLink(),
        "Logs",
        LOGS_ICON_SVG,
    );
}

// Path-scoped dashboard base for the current repo. The dashboard routes on
// /orgs/<org>/repos/<repo>/…; the retired ?login=&repository= query form no
// longer resolves.
function getDashboardRepoBase() {
    const data = getPullRequestData();
    return `https://dashboard.mergify.com/orgs/${encodeURIComponent(data.org)}/repos/${encodeURIComponent(data.repo)}`;
}

// Activity log scoped to the current repo and filtered by one PR-number
// param. Targets /activity-log directly — the retired /event-logs URL only
// survives as a redirect + param-translation shim for old bookmarks.
// preset=Past1month widens the page's default 1-hour window, which would
// render empty for events older than an hour; same convention as the
// dashboard's own queue → activity-log deep link.
function getActivityLogLink(pullFilterName) {
    const data = getPullRequestData();
    const params = new URLSearchParams({
        [pullFilterName]: data.pull,
        preset: "Past1month",
    });
    return `${getDashboardRepoBase()}/activity-log?${params}`;
}

// Activity log filtered to the current PR's own events.
export function getPullRequestActivityLogLink() {
    return getActivityLogLink("pull_request");
}

// Activity log pivoted to a batch's lifecycle events via its batch_pull
// filter — a batch PR has no per-PR event log, so this replaces
// getPullRequestActivityLogLink() on batch PRs (a drained batch's post-mortem
// being the main use).
export function getBatchActivityLogLink() {
    return getActivityLogLink("batch_pull");
}

// Base branch of the current PR, read from the classic PR UI. The
// `.commit-ref.base-ref` span is titled "owner/repo:branch"; ref names can't
// contain ":", so everything after the first colon is the branch (which may
// itself contain "/").
export function getBaseRef() {
    const payload = readEmbeddedPullRequestPayload();
    if (payload?.baseBranch) return payload.baseBranch;

    const title = document
        .querySelector(".commit-ref.base-ref")
        ?.getAttribute("title");
    if (!title?.includes(":")) return null;
    return title.slice(title.indexOf(":") + 1);
}

export function getMergeQueueLink() {
    const data = getPullRequestData();

    // On a batch PR, deep-link to that batch's peek drawer via batch_pr=<the
    // batch PR number we're on>. The batch PR's base ref is exactly the queue's
    // target branch, so reading it (instead of hardcoding one) keeps
    // non-default-branch queues in scope. The dashboard resolves batch_pr to
    // the drawer, and degrades to the branch-scoped queue view for a drained
    // batch or an older dashboard.
    if (isMergeQueueBatchPr()) {
        const params = new URLSearchParams();
        const baseRef = getBaseRef();
        if (baseRef) params.set("branch", baseRef);
        params.set("batch_pr", data.pull);
        return `${getDashboardRepoBase()}/queues/status?${params}`;
    }

    return `${getDashboardRepoBase()}/queues?branch=main&pull-request-number=${data.pull}`;
}

// Read the current payload from mqPayload via lazy require to sidestep the
// circular dependency (mqPayload.js imports fetchQueueState from this module).
function _currentPayload() {
    try {
        const cur = require("./mqPayload.js").getCurrent();
        return cur && cur.source === "payload" ? cur.payload : null;
    } catch (_e) {
        return null;
    }
}

// The id of the status report the current payload was read from, 0 when
// unknown.
function _currentReportId() {
    try {
        return Number(require("./mqPayload.js").getPayloadCommentId()) || 0;
    } catch (_e) {
        return 0;
    }
}

// States in which the PR is not in the queue yet, so what keeps it out is
// worth showing next to the button that would put it in, or that cancels its
// held request.
const PRE_QUEUE_STATES = new Set(["unqueued", "queuing", "requested"]);

function legacyConditions(state) {
    if (!PRE_QUEUE_STATES.has(state)) return null;
    return lastKnownQueueConditions;
}

function buildLegacyDefaultRow() {
    const state = deriveQueueButtonState();
    const conditions = legacyConditions(state);

    const row = document.createElement("div");
    row.setAttribute(MERGE_BOX_ROW_ATTR, "default");
    row.dataset.mergifyShape = "legacy";
    row.dataset.mergifyConditionsKey = JSON.stringify(conditions);
    row.className =
        "bgColor-muted borderColor-muted border-top rounded-bottom-2";
    row.style.cssText =
        "display:flex;align-items:center;gap:8px;padding:var(--base-size-16,16px)!important;flex-wrap:wrap;";

    if (state !== "merged" && state !== "closed" && state !== "batch") {
        const buttons = document.createElement("div");
        buttons.style.cssText = "display:flex;gap:6px;";
        buttons.appendChild(
            buildQueueButton(state, conditions, conditions?.hold),
        );
        appendRefreshButton(buttons);
        row.appendChild(buttons);
    }

    const info = buildBrandAndLinks();

    if (state === "merged") {
        const status = document.createElement("span");
        status.style.color = "var(--fgColor-muted, #7d8590)";
        status.textContent = getMergedMessage();
        // The brand anchor is the last child of the info div returned by
        // buildBrandAndLinks(); insert the merged status before it so the
        // visual order (queue link, logs link, merged message, brand) is
        // preserved.
        info.insertBefore(status, info.lastChild);
    }

    row.appendChild(info);

    return row;
}

function buildLegacySidebarRow() {
    const state = deriveQueueButtonState();
    const conditions = legacyConditions(state);

    const row = document.createElement("div");
    row.setAttribute(MERGE_BOX_ROW_ATTR, "sidebar");
    row.dataset.mergifyShape = "legacy";
    row.dataset.mergifyConditionsKey = JSON.stringify(conditions);
    // Two-line layout that matches the surrounding native sections (border
    // rules on top and bottom, no muted background); action buttons on line
    // one, queue/logs on the left of line two and Mergify brand on the right.
    row.className = "border-top border-bottom color-border-subtle";
    row.style.cssText =
        "display:flex;flex-direction:column;gap:8px;padding:var(--base-size-16,16px)!important;margin-top:var(--base-size-24,24px);";

    if (state !== "merged" && state !== "closed" && state !== "batch") {
        const buttons = document.createElement("div");
        buttons.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
        buttons.appendChild(
            buildQueueButton(state, conditions, conditions?.hold),
        );
        appendRefreshButton(buttons);
        row.appendChild(buttons);
    }

    const secondLine = document.createElement("div");
    secondLine.style.cssText =
        "display:flex;align-items:center;justify-content:space-between;gap:8px;";

    // Sidebar's second line keeps queue+logs (and any merged-message badge)
    // on the left, with the Mergify brand pinned to the right via
    // justify-content:space-between. Mirrors PR #494's structure so the
    // dashboard-link tests pass.
    const links = document.createElement("div");
    links.style.cssText =
        "display:flex;align-items:center;gap:12px;font-size:14px;";
    function appendLink(href, text, iconSvg) {
        const link = document.createElement("a");
        link.href = href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.style.cssText =
            "color:var(--fgColor-accent, #58a6ff);text-decoration:none;display:inline-flex;align-items:center;gap:4px;";
        link.appendChild(parseSvg(iconSvg));
        link.appendChild(document.createTextNode(text));
        links.appendChild(link);
    }
    appendBatchAwareLinks(appendLink);
    if (state === "merged") {
        const status = document.createElement("span");
        status.style.color = "var(--fgColor-muted, #7d8590)";
        status.textContent = getMergedMessage();
        links.appendChild(status);
    }
    secondLine.appendChild(links);

    const brand = document.createElement("a");
    brand.href = "https://dashboard.mergify.com";
    brand.target = "_blank";
    brand.rel = "noopener noreferrer";
    brand.title = "Open Mergify dashboard";
    brand.style.cssText =
        "display:flex;align-items:center;gap:6px;color:var(--fgColor-default, #e6edf3);text-decoration:none;font-weight:600;";
    const svgEl = parseSvg(getLogoSvg());
    svgEl.setAttribute("width", "20");
    svgEl.setAttribute("height", "20");
    brand.appendChild(svgEl);
    const brandText = document.createElement("span");
    brandText.textContent = "Mergify";
    brand.appendChild(brandText);
    secondLine.appendChild(brand);
    row.appendChild(secondLine);

    return row;
}

function buildLegacyRow(variant = "default") {
    if (variant === "sidebar") return buildLegacySidebarRow();
    return buildLegacyDefaultRow();
}

export function buildMergifyRow(variant = "default") {
    if (variant === "overview") return _buildOverviewCardRow();
    const payload = _currentPayload();
    if (payload) return buildRichRow(payload, variant);
    return buildLegacyRow(variant);
}

export function updateAllMergifyRows() {
    const rows = document.querySelectorAll(`[${MERGE_BOX_ROW_ATTR}]`);
    for (const row of rows) updateMergifyRow(row);
    syncQueueConditionsSections();
    syncManualMergeNotes();
}

// What GitHub's red "Merging is blocked" panel says to a viewer the branch's
// rules keep from merging: on a repository where only Mergify may update the
// base branch, the merge queue's documented "exclusive mode", it sits right
// above Mergify's row and its "Add to merge queue".
const PROTECTED_REF_TEXT = "Cannot update this protected ref";
const MANUAL_MERGE_NOTE_ATTR = "data-mergify-manual-merge-note";

// Says, between GitHub's block and Mergify's row, that the block is the merge
// going through Mergify. A sibling of the row rather than a child, so that
// rebuilding the row keeps it.
function syncManualMergeNotes() {
    const rows = document.querySelectorAll(`[${MERGE_BOX_ROW_ATTR}]`);
    if (rows.length === 0) return;
    // Only where Mergify's merge queue takes this pull request, as its check
    // or its status comment says: a repository using Mergify for other rules
    // may restrict its branch to someone else.
    const applies =
        isPullRequestOpen() &&
        !isMergeQueueBatchPr() &&
        Boolean(
            _currentPayload() ||
                lastKnownQueueState ||
                lastKnownQueueConditions,
        );
    let base;
    for (const row of rows) {
        const container = row.parentElement;
        const existing = container.querySelector(
            `:scope > [${MANUAL_MERGE_NOTE_ATTR}]`,
        );
        if (!applies || !container.textContent.includes(PROTECTED_REF_TEXT)) {
            existing?.remove();
            continue;
        }
        base ??= getBaseRef() ?? "this branch";
        if (
            existing?.dataset.base === base &&
            existing.nextElementSibling === row
        )
            continue;
        existing?.remove();
        container.insertBefore(buildManualMergeNote(base), row);
    }
}

function buildManualMergeNote(base) {
    const note = document.createElement("p");
    note.setAttribute(MANUAL_MERGE_NOTE_ATTR, "");
    note.dataset.base = base;
    note.style.cssText =
        "display:flex;align-items:center;gap:8px;margin:0;padding:12px var(--base-size-16,16px);font-size:14px;line-height:21px;color:var(--fgColor-muted, #59636e);";
    const logo = parseSvg(getLogoSvg());
    logo.setAttribute("width", "16");
    logo.setAttribute("height", "16");
    logo.style.flexShrink = "0";
    note.appendChild(logo);
    note.appendChild(
        document.createTextNode(
            `Merging into ${base} by hand is blocked: Mergify merges it through the merge queue.`,
        ),
    );
    return note;
}

// What the merge-box row shows: the queue's state from the status report's
// payload once the pull request is queued (merged and dequeued included), the
// queue conditions before that and while a queue command waits on them, or
// what else holds that command's request out of the queue.
function _sectionModel() {
    if (isMergeQueueBatchPr()) return null;
    const payload = _currentPayload();
    // Before the merge-queue states: a status comment left by an earlier
    // queue entry (removed, say) is not the answer to this click.
    if (isPullRequestOpen() && _joiningQueue(payload)) return { joining: true };
    if (payload && QUEUE_PAYLOAD_STATES.has(payload.state)) {
        // A status comment keeps its last state after the PR is closed.
        if (payload.state !== "merged" && !isPullRequestOpen()) return null;
        const data = getPullRequestData();
        return {
            queue: {
                state: payload.state,
                queuedAt: payload.queued_at ?? null,
                eta: payload.estimated_time_of_merge ?? null,
                specPr: _pullNumber(payload.speculative_check_pr),
                required: payload.required_conditions ?? [],
                mergedMessage:
                    payload.state === "merged" ? getMergedMessage() : null,
                repoPath: `/${data.org}/${data.repo}`,
                activityLogUrl: getPullRequestActivityLogLink(),
                detail: readQueueDetail(payload),
            },
        };
    }
    if (!isPullRequestOpen() || isPullRequestDraft()) return null;
    const hold = _queueRequestHold(payload);
    if (hold) return { hold, pull: Number(getPullRequestData().pull) };
    const conditions = payload
        ? waitingConditions(payload)
        : legacyConditions(deriveQueueButtonState());
    return conditions ? { conditions } : null;
}

function _pullNumber(value) {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) && n > 0 && String(n) === String(value)
        ? n
        : null;
}

// "queued 12m ago · merging in ~20m", for the row and its ticker: plain
// text, as GitHub's own subtitles are.
// Once out of the queue, when it left, not when it was queued: "removed 12m
// ago", "merged 5m ago"; nothing when the payload does not say.
const LEFT_VERBS = { merged: "merged", dequeued: "removed" };

function _queueTimes(payload) {
    if (LEFT_VERBS[payload.state]) {
        const leftAt = Date.parse(payload.left_at ?? "");
        if (Number.isNaN(leftAt)) return [];
        const minutes = (Date.now() - leftAt) / 60000;
        const ago =
            minutes < 1 ? "just now" : `${formatDurationMinutes(minutes)} ago`;
        return [document.createTextNode(`${LEFT_VERBS[payload.state]} ${ago}`)];
    }
    const text = buildEtaMetaContent({ ...payload, state: "times" })
        .map((node) => node.textContent)
        .join("");
    return text ? [document.createTextNode(text)] : [];
}

// The card at the top of GitHub's pull request Overview page (an opt-in
// preview since 2026-11), the one with GitHub's own Merge button. That page
// has no merge box until its Merge status panel is opened, and it does not
// remember the panel, so the card is where Mergify's rows go. It is there in
// every pull request state; its classes are hashed per deploy, so its
// section's label is the hook.
export function findOverviewSummaryCards() {
    return Array.from(
        document.querySelectorAll('section[aria-label="Recommended action"]'),
        (section) => section.parentElement,
    ).filter(Boolean);
}

// Mergify's row in that card, and the note on GitHub's block above it, go above
// GitHub's strip: hovering "Checks" there opens a panel over whatever is under
// it, a button included. Moves nothing once they are in place, or the page's
// mutation observer would spin.
export function placeOverviewRows(card) {
    let above = card.querySelector(
        ':scope > section[aria-label="Recommended action"]',
    );
    if (!above) return;
    for (const attr of [MANUAL_MERGE_NOTE_ATTR, MERGE_BOX_ROW_ATTR]) {
        const row = card.querySelector(`:scope > [${attr}]`);
        if (!row) continue;
        if (above.nextElementSibling !== row) above.after(row);
        above = row;
    }
}

// GitHub's bottom merge box, the container the Mergify row is attached to.
function _mergeBoxContainers() {
    return Array.from(
        document.querySelectorAll('[data-testid="mergebox-partial"]'),
    )
        .map(
            (partial) =>
                partial.querySelector(
                    '[data-testid="mergebox-border-container"]',
                ) || partial.querySelector(".border.rounded-2"),
        )
        .filter(Boolean);
}

// GitHub's own row in the Overview page's summary card for a merged pull
// request already says who merged it and when, under the title "Merged". Its
// item id changes once the branch is deleted, its classes are hashed: the
// title's words are the hook.
const MERGED_BY_QUEUE_ATTR = "data-mergify-merged-by-queue";
const OVERVIEW_ITEM_TITLE_SELECTOR =
    'section[aria-label="Recommended action"] [data-testid="for-you-item-title"]';

export function findOverviewMergedTitles() {
    return Array.from(
        document.querySelectorAll(OVERVIEW_ITEM_TITLE_SELECTOR),
    ).filter(
        (title) =>
            Array.from(title.childNodes)
                .filter((node) => !node.hasAttribute?.(MERGED_BY_QUEUE_ATTR))
                .map((node) => node.textContent)
                .join("")
                .trim() === "Merged",
    );
}

// Says "by the merge queue" after GitHub's "Merged" rather than in a row of
// Mergify's own that would repeat the rest of it, and takes the words back from
// any title they no longer apply to.
function _syncOverviewMergedTitles(model) {
    const titles =
        model?.queue?.state === "merged" ? findOverviewMergedTitles() : [];
    for (const words of document.querySelectorAll(
        `[${MERGED_BY_QUEUE_ATTR}]`,
    )) {
        if (!titles.includes(words.parentElement)) words.remove();
    }
    for (const title of titles) {
        if (title.querySelector(`:scope > [${MERGED_BY_QUEUE_ATTR}]`)) continue;
        const words = document.createElement("span");
        words.setAttribute(MERGED_BY_QUEUE_ATTR, "");
        words.textContent = " by the merge queue";
        title.appendChild(words);
    }
}

// Called on every injection tick: adds, rebuilds, moves back or removes the
// row, and leaves it alone when nothing changed so the page's mutation
// observer does not spin.
export function syncQueueConditionsSections() {
    const model = _sectionModel();
    const pull = _pullRequestKey();
    _syncOverviewMergedTitles(model);
    for (const container of _mergeBoxContainers()) {
        const existing = container.querySelector(
            `:scope > [${CONDITIONS_SECTION_ATTR}]`,
        );
        const section = model ? _sectionFor(model, existing, pull) : null;
        if (!section) {
            // No answer is not an answer: between two states the check and
            // the status comment are rewritten one after the other, and the
            // row would blink out. It goes only once it cannot apply any more.
            if (
                existing &&
                !_stateStillApplies(
                    existing.getAttribute(CONDITIONS_SECTION_ATTR),
                    existing.dataset.mergifyPull,
                )
            )
                existing.remove();
            continue;
        }
        _ensureAdjacentRowsStyle();
        placeQueueConditionsSection(container, section);
    }
}

// Where the conditions row lands right above Mergify's row or the
// protected-ref note (a classic box without a checks row), both would draw a
// rule between them: the lower one goes. A stylesheet rule rather than a style
// set per tick, so that rebuilding either row needs nothing more.
const ADJACENT_ROWS_STYLE_ID = "mergify-adjacent-rows-style";
function _ensureAdjacentRowsStyle() {
    if (document.getElementById(ADJACENT_ROWS_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = ADJACENT_ROWS_STYLE_ID;
    // !important: the row's top rule is Primer's border-top utility, which
    // is itself !important.
    style.textContent = `[${CONDITIONS_SECTION_ATTR}] + :is([${MERGE_BOX_ROW_ATTR}], [${MANUAL_MERGE_NOTE_ATTR}]) { border-top: 0 !important; }`;
    document.head.appendChild(style);
}

// The page's pull request, told apart from the same number in another
// repository: GitHub navigates between the two without a page load.
function _pullRequestKey() {
    const { org, repo, pull } = getPullRequestData();
    return `${org}/${repo}#${pull}`;
}

// Whether a state drawn on pull request `pull` (its _pullRequestKey) still holds
// when its sources say nothing.
function _stateStillApplies(state, pull) {
    return (
        !lastKnownQueueUntargeted &&
        pull === _pullRequestKey() &&
        isPullRequestOpen() &&
        !isPullRequestDraft() &&
        !isMergeQueueBatchPr() &&
        !_queueStateLostItsPayload(state)
    );
}

// A queue state drawn from the status comment's payload does not outlive the
// payload: mqPayload drops it only on a definite read without one (a
// cancelled command rewrites the comment), never on a failed read. Nor does
// a hold outlive both the payload and the check that named it.
function _queueStateLostItsPayload(state) {
    if (state === "held") return !_queueRequestHold(_currentPayload());
    return (
        (QUEUE_PAYLOAD_STATES.has(state) || state === "joining") &&
        !_currentPayload()
    );
}

function _sectionFor(model, existing, pull) {
    const expanded = conditionsSectionExpanded ?? sectionStartsExpanded(model);
    // The times text is left out: the ticker keeps it current in place.
    const key = JSON.stringify([model, expanded]);
    if (existing && existing.dataset.mergifyKey === key) return existing;
    const section = buildQueueSection(model, {
        expanded,
        onToggle: (next) => {
            conditionsSectionExpanded = next;
            section.dataset.mergifyKey = JSON.stringify([model, next]);
        },
        times: () => _modelTimes(model),
    });
    if (!section) return null;
    section.dataset.mergifyKey = key;
    section.dataset.mergifyPull = pull;
    existing?.remove();
    return section;
}

function _modelTimes(model) {
    if (!model?.queue) return [];
    return _queueTimes({
        state: model.queue.state,
        queued_at: model.queue.queuedAt,
        estimated_time_of_merge: model.queue.eta,
        left_at: model.queue.detail?.leftAt ?? null,
    });
}

// What each row of the Overview page's summary card draws: { key, model, state,
// pull }, the last three null when it has no queue state to tell.
const _overviewDrawn = new WeakMap();

function _buildOverviewCardRow() {
    const row = document.createElement("div");
    row.setAttribute(MERGE_BOX_ROW_ATTR, "default");
    row.setAttribute(OVERVIEW_ROW_ATTR, "");
    row.className = "borderColor-muted border-top";
    _updateOverviewCardRow(row);
    return row;
}

// The state to draw in the card: the page's, or the one already drawn while its
// sources say nothing, as in the merge box. None where GitHub's own row says
// the queue merged the pull request.
function _overviewModel(drawn) {
    const model = _sectionModel();
    if (model?.queue?.state === "merged" && findOverviewMergedTitles().length)
        return null;
    if (sectionView(model)) return model;
    return drawn?.model && _stateStillApplies(drawn.state, drawn.pull)
        ? drawn.model
        : null;
}

function _updateOverviewCardRow(row) {
    const payload = _currentPayload();
    if (payload) _etaPayload = payload;
    const drawn = _overviewDrawn.get(row);
    const model = _overviewModel(drawn);
    const view = sectionView(model);
    // Folded until a click, whatever the state: the card is a summary.
    const expanded = conditionsSectionExpanded ?? false;

    let button;
    if (!payload) button = deriveQueueButtonState();
    else if (payload.state === "merged") button = "merged";
    else button = deriveQueueButtonStateFromPayload(payload.state);
    const conditions = payload
        ? lastKnownQueueConditions
        : legacyConditions(button);
    const hold = payload
        ? _queueRequestHold(payload)
        : (conditions?.hold ?? null);
    const links = [];
    appendBatchAwareLinks((href, text) => links.push({ href, text }));
    const note = !payload && button === "merged" ? getMergedMessage() : null;

    // Rebuilt only on a change, as every row is: see _richRowHash.
    const keyFor = (unfolded) =>
        JSON.stringify([
            model,
            unfolded,
            button,
            conditions?.met,
            conditions?.hold,
            hold,
            links,
            note,
        ]);
    const key = keyFor(expanded);
    if (drawn?.key === key) return;

    const buttons = [];
    if (!["batch", "merged", "closed"].includes(button)) {
        buttons.push(
            _buildRefreshIconButton(),
            buildQueueButton(button, conditions, hold),
        );
    }
    const pull = _pullRequestKey();
    const next = { key, model, state: view?.state ?? null, pull };
    row.setAttribute("role", "region");
    row.setAttribute("aria-label", view?.label ?? "Mergify");
    row.replaceChildren(
        ...buildOverviewRow({
            view,
            note,
            links,
            buttons,
            expanded,
            onToggle: (unfolded) => {
                conditionsSectionExpanded = unfolded;
                next.key = keyFor(unfolded);
            },
            times: () => _modelTimes(model),
        }),
    );
    _overviewDrawn.set(row, next);
}

export function updateMergifyRow(row) {
    if (row.hasAttribute(OVERVIEW_ROW_ATTR)) {
        _updateOverviewCardRow(row);
        return;
    }
    const variant = row.getAttribute(MERGE_BOX_ROW_ATTR) || "default";
    const currentShape = row.dataset.mergifyShape || "legacy";
    const payload = _currentPayload();
    const incomingShape = payload ? "rich" : "legacy";

    if (incomingShape !== currentShape) {
        stopEtaTicker();
        const replacement = payload
            ? buildRichRow(payload, variant)
            : buildLegacyRow(variant);
        row.replaceWith(replacement);
        debug("Mergify row swapped:", currentShape, "→", incomingShape);
        return;
    }

    if (incomingShape === "rich") {
        // Idempotency guard: skip the DOM swap when the row already reflects
        // this payload. updateAllMergifyRows() runs on every tryInject tick
        // (which fires from the body MutationObserver), so an unconditional
        // replaceChildren here re-triggers that observer and spins a
        // self-sustaining rAF loop — freezing the tab and eating clicks on
        // the row's buttons. Time-based ETA text is owned by the ETA ticker,
        // so it's intentionally excluded from the hash.
        const newHash = _richRowHash(payload, variant, getPullRequestData());
        if (row.getAttribute("data-mergify-hash") === newHash) {
            _etaPayload = payload;
            return;
        }
        const next = buildRichRow(payload, variant);
        // Snapshot the children before replaceChildren starts moving them.
        // Spread already eagerly iterates, but Array.from makes the snapshot
        // explicit so the live-NodeList shape can't trip up a future reader
        // (or static analyzer) reasoning about iteration-during-mutation.
        row.replaceChildren(...Array.from(next.childNodes));
        row.setAttribute("data-mergify-hash", newHash);
        _etaPayload = payload;
        debug("Mergify rich row patched:", payload.state);
        return;
    }

    _legacyPatch(row, variant);
}

function _legacyPatch(row, variant = "default") {
    const derived = deriveQueueButtonState();
    if (
        row.dataset.mergifyConditionsKey !==
        JSON.stringify(legacyConditions(derived))
    ) {
        row.replaceWith(buildLegacyRow(variant));
        debug("Mergify legacy row rebuilt for its queue conditions");
        return;
    }
    const oldBtn = row.querySelector("[data-mergify-queue-btn]");
    if (derived === "merged" || derived === "closed" || derived === "batch") {
        if (oldBtn) {
            const newRow = buildLegacyRow(variant);
            row.replaceWith(newRow);
            debug("Mergify legacy row rebuilt for state:", derived);
        }
        return;
    }
    if (!oldBtn) return;
    if (oldBtn.getAttribute("data-mergify-queue-btn") === derived) return;
    const conditions = legacyConditions(derived);
    const newBtn = buildQueueButton(derived, conditions, conditions?.hold);
    oldBtn.replaceWith(newBtn);
    debug("Legacy queue button state:", derived);
}

// Walk the condition tree and produce a flat list of short labels describing
// what's still blocking the merge. Met conditions are skipped entirely.
// "any of" groups collapse to a single "any of: a, b, c" line so the user
// sees that ONE alternative is enough; all-of groups flatten transparently.
function _collectBlockers(nodes) {
    const out = [];
    for (const n of nodes) {
        if (n.match) continue;
        if (!n.subconditions || n.subconditions.length === 0) {
            out.push(n.description);
            continue;
        }
        const desc = (n.description || "").toLowerCase();
        if (desc.includes("any of") || desc.includes("not")) {
            // Format inline so the disjunction/negation is visible at a glance.
            const childTexts = n.subconditions
                .filter((c) => !c.match)
                .map((c) =>
                    c.subconditions && c.subconditions.length > 0
                        ? `(${_collectBlockers([c]).join(" · ")})`
                        : c.description,
                );
            out.push(`${n.description} ${childTexts.join(", ")}`);
        } else {
            // "all of" or unnamed group — flatten unmet children transparently.
            out.push(..._collectBlockers(n.subconditions));
        }
    }
    return out;
}

export function renderConditionsBlock(conditions) {
    if (!conditions || conditions.length === 0) return null;
    const blockers = _collectBlockers(conditions);

    const heading = document.createElement("span");
    if (blockers.length === 0) {
        const allMet = document.createElement("span");
        allMet.style.color = "var(--fgColor-success, #1a7f37)";
        allMet.textContent = "✓ All required conditions met";
        heading.appendChild(allMet);
    } else {
        heading.textContent =
            blockers.length === 1
                ? "Blocking the merge:"
                : `Blocking the merge (${blockers.length}):`;
    }
    // No background fill — let the conditions block share the parent row's
    // surface so it reads as a continuation of the state row above, with
    // a subtle border + indent for separation.
    return _buildBlockersBlock(
        blockers,
        heading,
        "padding:6px var(--base-size-16,16px) 12px;border-top:1px dashed var(--borderColor-muted, #d1d9e0);",
    );
}

// Colours come from GitHub's own Primer variables so the block follows the
// viewer's light or dark theme; the fallbacks are the light theme's values.
function _buildBlockersBlock(blockers, headingContent, blockCss) {
    const block = document.createElement("div");
    block.setAttribute("data-mergify-conditions", "");
    block.style.cssText = blockCss;

    const heading = document.createElement("h4");
    heading.style.cssText =
        "margin:0 0 6px;font-size:12px;text-transform:none;letter-spacing:0;color:var(--fgColor-muted, #59636e);font-weight:600;display:flex;align-items:center;gap:6px;";
    heading.appendChild(headingContent);
    block.appendChild(heading);

    for (const text of blockers) {
        const row = document.createElement("div");
        row.setAttribute("data-mergify-condition", "");
        row.style.cssText =
            "display:flex;align-items:flex-start;gap:8px;padding:2px 0;color:var(--fgColor-default, #1f2328);font-size:12px;";
        const dot = conditionMark("todo");
        dot.style.marginTop = "2px";
        const label = document.createElement("span");
        label.style.cssText =
            "word-break:break-word;line-height:1.4;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;";
        label.textContent = text;
        row.appendChild(dot);
        row.appendChild(label);
        block.appendChild(row);
    }
    return block;
}

// A "waiting" status-comment payload never carries its conditions (the
// engine sends an empty required_conditions for that state), yet that is the
// moment the author wants them: they ran the command and nothing happens. The
// "Mergify Merge Queue" check run lists them, and the queue-state poll keeps
// reading it, so the waiting row borrows that list.
function waitingConditions(payload) {
    // A check that says the conditions match is about to hand over to the
    // queue: nothing to wait on. A held request waits on its hold instead.
    if (
        payload.state !== "waiting" ||
        lastKnownQueueConditions?.met ||
        _queueRequestHold(payload)
    )
        return null;
    return lastKnownQueueConditions;
}

const STATE_PILL_COPY = {
    // Not "Waiting": next to "Merge Queue" it read as waiting in the queue,
    // which the pull request has not entered.
    waiting: {
        label: "Requested",
        note: "enters the queue once its conditions match",
    },
    checking: { label: "Checking", note: "" },
    paused: { label: "Paused", note: "queue paused — checks suspended" },
    frozen: { label: "Frozen", note: "merge freeze in effect" },
    bisecting: {
        label: "Bisecting",
        note: "train split — isolating a failure",
    },
    merged: { label: "Merged", note: "" },
    dequeued: { label: "Dequeued", note: "removed from queue" },
};

const STATE_PILL_COLORS = {
    waiting: {
        // Theme variables: a fixed light grey vanished on GitHub's light theme.
        bg: "var(--bgColor-neutral-muted, #818b981f)",
        fg: "var(--fgColor-muted, #59636e)",
        border: "var(--borderColor-default, #d1d9e0)",
        pulse: false,
    },
    checking: {
        // GitHub's CI in-progress yellow.
        bg: "#dbab0922",
        fg: "#dbab09",
        border: "#dbab0966",
        pulse: true,
    },
    paused: {
        bg: "#bb800922",
        fg: "#e3b341",
        border: "#bb800966",
        pulse: false,
    },
    frozen: {
        bg: "#bb800922",
        fg: "#e3b341",
        border: "#bb800966",
        pulse: false,
    },
    bisecting: {
        bg: "#da363322",
        fg: "#f85149",
        border: "#da363366",
        pulse: true,
    },
    merged: {
        bg: "#3fb95022",
        fg: "#3fb950",
        border: "#3fb95055",
        pulse: false,
    },
    dequeued: {
        bg: "#da363322",
        fg: "#f85149",
        border: "#da363366",
        pulse: false,
    },
};

let _mqpStyleInjected = false;
function ensurePulseKeyframes() {
    if (_mqpStyleInjected) return;
    _mqpStyleInjected = true;
    const s = document.createElement("style");
    s.textContent = "@keyframes mqp-pulse { 50% { opacity: .4; } }";
    document.head.appendChild(s);
}

function buildStatePill(state) {
    const pill = document.createElement("span");
    pill.setAttribute("data-mergify-state-pill", "");
    pill.setAttribute("data-state", state);
    const c = STATE_PILL_COLORS[state];
    pill.style.cssText = `display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:20px;font-size:12px;font-weight:600;background:${c.bg};color:${c.fg};border:1px solid ${c.border};`;
    const dot = document.createElement("span");
    dot.style.cssText = `width:7px;height:7px;border-radius:50%;background:${c.fg};${c.pulse ? "animation:mqp-pulse 1.6s infinite;" : ""}`;
    pill.appendChild(dot);
    pill.appendChild(
        document.createTextNode(` ${STATE_PILL_COPY[state].label}`),
    );
    return pill;
}

function buildSpecPrLink(org, repo, prNumber) {
    const n = Number.parseInt(prNumber, 10);
    if (!Number.isFinite(n) || n <= 0 || String(n) !== String(prNumber))
        return null;
    const a = document.createElement("a");
    a.setAttribute("data-mergify-spec-pr", "");
    a.href = `/${org}/${repo}/pull/${n}`;
    a.title = `Open the draft pull request running CI for this merge`;
    a.style.cssText = [
        "display:inline-flex",
        "align-items:center",
        "gap:4px",
        "padding:3px 10px",
        "border-radius:6px",
        "border:1px solid var(--button-default-borderColor-rest, #30363d)",
        "background:var(--button-default-bgColor-rest, #21262d)",
        "color:var(--button-default-fgColor-rest, #e6edf3)",
        "font-size:12px",
        "font-weight:500",
        "text-decoration:none",
        "white-space:nowrap",
    ].join(";");
    a.textContent = `Batch PR #${n} →`;
    return a;
}

function buildBrandAndLinks() {
    const info = document.createElement("div");
    info.style.cssText =
        "display:flex;align-items:center;gap:12px;font-size:14px;margin-left:auto;";

    function appendLink(href, text, iconSvg) {
        const link = document.createElement("a");
        link.href = href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.style.cssText =
            "color:var(--fgColor-accent, #58a6ff);text-decoration:none;display:inline-flex;align-items:center;gap:4px;";
        link.appendChild(parseSvg(iconSvg));
        link.appendChild(document.createTextNode(text));
        info.appendChild(link);
    }
    appendBatchAwareLinks(appendLink);

    const brand = document.createElement("a");
    brand.href = "https://dashboard.mergify.com";
    brand.target = "_blank";
    brand.rel = "noopener noreferrer";
    brand.title = "Open Mergify dashboard";
    brand.style.cssText =
        "display:flex;align-items:center;gap:6px;margin-left:8px;color:var(--fgColor-default, #e6edf3);text-decoration:none;font-weight:600;";
    const svgEl = parseSvg(getLogoSvg());
    svgEl.setAttribute("width", "20");
    svgEl.setAttribute("height", "20");
    brand.appendChild(svgEl);
    const brandText = document.createElement("span");
    brandText.textContent = "Mergify";
    brand.appendChild(brandText);
    info.appendChild(brand);

    return info;
}

function buildButtonsRow(queueButtonState, hold) {
    const row = document.createElement("div");
    row.style.cssText =
        "display:flex;align-items:center;gap:8px;padding:var(--base-size-16,16px)!important;flex-wrap:wrap;";
    if (!["batch", "merged", "closed"].includes(queueButtonState)) {
        const buttons = document.createElement("div");
        buttons.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
        buttons.appendChild(
            buildQueueButton(queueButtonState, lastKnownQueueConditions, hold),
        );
        appendRefreshButton(buttons);
        row.appendChild(buttons);
    }
    row.appendChild(buildBrandAndLinks());
    return row;
}

// Format a duration in minutes as a short human-readable string. Stays in
// `Nm` for short queue times, switches to `Hh Mm` once it exceeds an hour,
// and to `Dd Hh` past a day so long-running queue waits stay legible
// (e.g. 822m → `13h 42m`, 1500m → `1d 1h`).
export function formatDurationMinutes(totalMinutes) {
    const m = Math.max(0, Math.round(totalMinutes));
    if (m < 60) return `${m}m`;
    if (m < 24 * 60) {
        const h = Math.floor(m / 60);
        const rem = m % 60;
        return rem === 0 ? `${h}h` : `${h}h ${rem}m`;
    }
    const d = Math.floor(m / (24 * 60));
    const remH = Math.floor((m % (24 * 60)) / 60);
    return remH === 0 ? `${d}d` : `${d}d ${remH}h`;
}

function buildEtaMetaContent(payload) {
    const parts = [];
    if (payload.queued_at) {
        const frag = document.createDocumentFragment();
        frag.appendChild(document.createTextNode("queued "));
        const queuedMin = (Date.now() - Date.parse(payload.queued_at)) / 60000;
        const strong = document.createElement("strong");
        strong.style.color = "var(--fgColor-default, #e6edf3)";
        // "0m ago" reads as broken: under a minute it is "just now".
        strong.textContent =
            queuedMin < 1
                ? "just now"
                : `${formatDurationMinutes(queuedMin)} ago`;
        frag.appendChild(strong);
        parts.push(frag);
    }
    const etaStr = formatEta(payload.estimated_time_of_merge);
    if (etaStr) {
        const frag = document.createDocumentFragment();
        frag.appendChild(document.createTextNode("merging "));
        const strong = document.createElement("strong");
        strong.style.color = "var(--fgColor-default, #e6edf3)";
        strong.textContent = etaStr;
        frag.appendChild(strong);
        parts.push(frag);
    }
    const waiting =
        payload.state === "times" ? null : waitingConditions(payload);
    const hold = _queueRequestHold(payload);
    if (hold) {
        // "waiting for the rest of the stack": the merge-box row's title,
        // after the "Requested" pill.
        const { title } = describeQueueRequestHold(
            hold,
            Number(getPullRequestData().pull),
        );
        parts.push(
            document.createTextNode(title[0].toLowerCase() + title.slice(1)),
        );
    } else if (waiting) {
        parts.push(
            document.createTextNode(
                // The merge-box row counts them; a second count here would
                // disagree with it as soon as the list is long.
                "queue conditions not met",
            ),
        );
    } else if (
        STATE_PILL_COPY[payload.state] &&
        STATE_PILL_COPY[payload.state].note
    ) {
        parts.push(
            document.createTextNode(STATE_PILL_COPY[payload.state].note),
        );
    }
    // Interleave separators.
    const out = [];
    parts.forEach((frag, i) => {
        if (i > 0) out.push(document.createTextNode(" · "));
        out.push(frag);
    });
    return out;
}

function buildStateRow(payload, org, repo) {
    const row = document.createElement("div");
    row.style.cssText =
        "display:flex;align-items:center;gap:10px;padding:10px var(--base-size-16,16px);border-top:1px solid var(--borderColor-muted, #30363d);";

    // Brand prefix so it's unambiguous that this row reflects Mergify's
    // merge-queue state, not some other GitHub status.
    const brand = document.createElement("span");
    brand.style.cssText =
        "display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;color:var(--fgColor-default, #e6edf3);";
    const svgEl = parseSvg(getLogoSvg());
    svgEl.setAttribute("width", "14");
    svgEl.setAttribute("height", "14");
    brand.appendChild(svgEl);
    brand.appendChild(document.createTextNode("Merge Queue"));
    row.appendChild(brand);

    row.appendChild(buildStatePill(payload.state));

    const meta = document.createElement("span");
    meta.setAttribute("data-mergify-eta", "");
    meta.style.cssText = "color:#7d8590;font-size:12px;";
    for (const node of buildEtaMetaContent(payload)) {
        meta.appendChild(node);
    }
    row.appendChild(meta);

    const specLink = buildSpecPrLink(org, repo, payload.speculative_check_pr);
    if (specLink) {
        const wrap = document.createElement("span");
        wrap.style.cssText = "margin-left:auto;";
        wrap.appendChild(specLink);
        row.appendChild(wrap);
    }
    return row;
}

function buildMergedRow() {
    const row = document.createElement("div");
    row.style.cssText =
        "display:flex;align-items:center;gap:12px;padding:var(--base-size-16,16px)!important;";
    row.appendChild(buildStatePill("merged"));
    const msg = document.createElement("span");
    msg.setAttribute("data-mergify-merged-msg", "");
    msg.style.cssText = "color:#7d8590;font-size:12px;";
    msg.textContent = getMergedMessage();
    row.appendChild(msg);
    row.appendChild(buildBrandAndLinks());
    return row;
}

function _linksRow() {
    const row = document.createElement("div");
    row.style.cssText =
        "display:flex;align-items:center;gap:12px;padding:var(--base-size-16,16px)!important;";
    row.appendChild(buildBrandAndLinks());
    return row;
}

function deriveQueueButtonStateFromPayload(state) {
    // Mirrors deriveQueueButtonState(): a batch PR renders no action buttons,
    // and this must win over the payload state — a batch payload can say
    // "checking", which would otherwise surface an active dequeue button.
    if (isMergeQueueBatchPr()) return "batch";
    // The status comment outlives the pull request until the engine rewrites
    // it: no command to offer on a closed one.
    if (!isPullRequestOpen()) return wasMergedByMergify() ? "merged" : "closed";
    if (
        state === "checking" ||
        state === "paused" ||
        state === "frozen" ||
        state === "bisecting"
    )
        return "queued";
    // "waiting" is a queue command waiting for the queue conditions, or for
    // what holds its request out of the queue. A
    // dequeue command posted after its report cancels it, which the report
    // says only once the engine rewrites it. One posted before the report
    // ended an earlier request: this one came from a checkbox or a queue rule.
    if (state === "waiting") {
        const last = _lastCommand();
        return last?.command === "dequeue" &&
            Number(last.comment.id.slice("issuecomment-".length)) >
                _currentReportId()
            ? "dequeuing"
            : "requested";
    }
    if (isPullRequestDraft()) return "draft";
    return "unqueued";
}

// Stable fingerprint of everything that determines a rich row's rendered
// structure, EXCEPT the live ETA text (which the ETA ticker refreshes on its
// own 1s cadence by touching only [data-mergify-eta]). updateMergifyRow uses
// this to skip the children swap when nothing changed — without it, every
// tryInject tick would replaceChildren, and since that is itself a tree
// mutation observed by the orchestrator's body MutationObserver, it would
// re-fire tryInject in a self-sustaining rAF loop that pegs the main thread
// and destroys the row's buttons mid-click. Mirrors the data-mergify-hash
// dedup already used by the context panel.
function _richRowHash(payload, variant, data) {
    const input = JSON.stringify({
        v: variant,
        org: data.org,
        repo: data.repo,
        // PR number is load-bearing: the queue/logs links and the merged
        // message are all keyed on it. Omitting it would let a reused row
        // survive an SPA nav between same-state PRs in one repo with stale
        // links, since resetForNavigation doesn't tear the merge-box row down.
        n: data.pull,
        s: payload.state,
        q: payload.queued_at,
        e: payload.estimated_time_of_merge,
        spr: payload.speculative_check_pr,
        rc: payload.required_conditions,
        // The cancel button and the sidebar's line say what holds the
        // request.
        h: payload.queue_request_hold,
        // The waiting row and the add button render the check run's
        // conditions, not the payload's, so a change there must not be
        // deduped away.
        wc: lastKnownQueueConditions,
        // The queue button also reads the page: draft, closed, a dequeue
        // command just posted. A change there that leaves the payload
        // untouched must not be deduped away either.
        b: deriveQueueButtonStateFromPayload(payload.state),
    });
    let h = 0;
    for (let i = 0; i < input.length; i++) {
        h = ((h << 5) - h + input.charCodeAt(i)) | 0;
    }
    return String(h);
}

export function buildRichRow(payload, variant = "default") {
    ensurePulseKeyframes();
    const data = getPullRequestData();
    const row = document.createElement("div");
    row.setAttribute(MERGE_BOX_ROW_ATTR, variant);
    row.setAttribute("data-mergify-hash", _richRowHash(payload, variant, data));
    row.dataset.mergifyShape = "rich";
    row.className =
        variant === "sidebar"
            ? "border-top border-bottom color-border-subtle"
            : "bgColor-muted borderColor-muted border-top rounded-bottom-2";

    // In the bottom merge box the queue's state is Mergify's own row above
    // (queueConditionsSection.js): this row keeps the actions and the links.
    // The merge-status sidebar has no such row and keeps the state line.
    const sidebar = variant === "sidebar";
    if (payload.state === "merged") {
        row.appendChild(sidebar ? buildMergedRow() : _linksRow());
        return row;
    }

    const queueBtnState = deriveQueueButtonStateFromPayload(payload.state);
    row.appendChild(buildButtonsRow(queueBtnState, _queueRequestHold(payload)));
    if (!sidebar) return row;
    row.appendChild(buildStateRow(payload, data.org, data.repo));
    if (!waitingConditions(payload)) {
        const conditions = renderConditionsBlock(payload.required_conditions);
        if (conditions) row.appendChild(conditions);
    }
    return row;
}

let _etaTimer = null;
let _etaPayload = null;

function _tickAllEtaMetas() {
    if (!_etaPayload) {
        stopEtaTicker();
        return;
    }
    const metas = document.querySelectorAll(
        `[${MERGE_BOX_ROW_ATTR}] [data-mergify-eta]`,
    );
    const times = document.querySelectorAll("[data-mergify-queue-times]");
    for (const span of times) {
        span.replaceChildren(..._queueTimes(_etaPayload));
    }
    if (metas.length === 0 && times.length === 0) {
        // No live rows to tick anymore (all detached).
        stopEtaTicker();
        return;
    }
    for (const meta of metas) {
        meta.replaceChildren(...buildEtaMetaContent(_etaPayload));
    }
}

export function startEtaTicker(payload) {
    stopEtaTicker();
    // The queued-at time ticks too, with or without an estimate.
    if (!payload?.estimated_time_of_merge && !payload?.queued_at) return;
    _etaPayload = payload;
    _etaTimer = setInterval(_tickAllEtaMetas, 1000);
}

export function stopEtaTicker() {
    if (_etaTimer != null) {
        clearInterval(_etaTimer);
        _etaTimer = null;
    }
    _etaPayload = null;
}
