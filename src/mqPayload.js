import { debug } from "./debug.js";
import {
    getPullRequestData,
    isGitHubPullRequestPage,
    isMergifyBotComment,
    timelineComments,
} from "./dom.js";
import {
    fetchQueueState,
    lastKnownQueueConditions,
    QUEUE_POLL_INTERVAL,
} from "./queue.js";

export const PAYLOAD_VERSION = 1;

const PAYLOAD_STATES = new Set([
    "waiting",
    "checking",
    "paused",
    "frozen",
    "bisecting",
    "merged",
    "dequeued",
]);

// Mirrors engine's MERGIFY_COMMENT_PAYLOAD_REGEX (see hidden_payload.py).
// The `m` flag lets `^` anchor at the start of any line, so the marker
// block matches even when wrapped inside `<!--- ... -->`.
const MARKER_REGEX =
    /^DO NOT EDIT\n-\*- Mergify Payload -\*-\n(.+)\n-\*- Mergify Payload End -\*-/m;

// The status card's JSON, on one line. The engine escapes `<`, `>` and `&`
// in it, so the first ` -->` ends it.
const REPORT_REGEX = /<!-- mergify:report (.+?) -->/;
export const REPORT_SCHEMA = "mergify.report/2";
const REPORT_KIND = "merge_queue.status";

function _parseJson(text) {
    try {
        const raw = JSON.parse(text);
        return raw && typeof raw === "object" ? raw : null;
    } catch (err) {
        debug("mqPayload: invalid JSON", err);
        return null;
    }
}

function _hasState(raw) {
    return (
        PAYLOAD_STATES.has(raw.state) && Array.isArray(raw.required_conditions)
    );
}

function _parseV1(commentSource) {
    const match = MARKER_REGEX.exec(commentSource);
    const raw = match && _parseJson(match[1]);
    if (!raw) return null;
    if (typeof raw.version !== "number") return null;
    if (raw.version > PAYLOAD_VERSION) {
        debug(
            "mqPayload: payload version",
            raw.version,
            "exceeds supported",
            PAYLOAD_VERSION,
        );
        return null;
    }
    return _hasState(raw) ? raw : null;
}

// The v2 block uses v1's field names for the queue state, so the rest of
// the extension reads either one.
function _parseReport(commentSource) {
    const match = REPORT_REGEX.exec(commentSource);
    const raw = match && _parseJson(match[1]);
    if (!raw) return null;
    if (raw.schema !== REPORT_SCHEMA || raw.kind !== REPORT_KIND) {
        debug("mqPayload: report", raw.schema, raw.kind, "not supported");
        return null;
    }
    return _hasState(raw) ? raw : null;
}

// The queue state a status comment carries: its v2 block, the status card's
// JSON, or else its v1 block, the only one an engine without the card writes.
export function parsePayload(commentSource) {
    if (typeof commentSource !== "string") return null;
    const v1 = _parseV1(commentSource);
    const report = _parseReport(commentSource);
    if (!report) return v1;
    // A comment too long for the condition trees leaves them out of the v2
    // block only, the v1 block beside it keeping them.
    if (v1 && report.required_conditions.length === 0) {
        report.required_conditions = v1.required_conditions;
        if (report.dequeue_reason && v1.dequeue_reason?.conditions) {
            report.dequeue_reason = {
                ...report.dequeue_reason,
                conditions: v1.dequeue_reason.conditions,
            };
        }
    }
    return report;
}

// Pull the raw markdown source out of an inline edit-form <textarea>.
// GitHub renders these only when the user has opened/expanded the comment
// edit form (or sometimes preemptively on hover). When present, they hold
// the unrendered markdown — including HTML comments — verbatim.
function _readInlineTextareaSource(comment) {
    const ta = comment.querySelector(
        "textarea.CommentBox-input, textarea.js-comment-field",
    );
    if (!ta) return null;
    // Prefer the live `.value` (reflects user edits / engine updates)
    // and fall back to textContent for environments that don't set `.value`.
    const src = ta.value != null && ta.value !== "" ? ta.value : ta.textContent;
    return typeof src === "string" ? src : null;
}

// How the engine heads a status report comment, the one it rewrites when the
// queue command is cancelled included. Mergify's replies to commands open on a
// quote of the command instead, and its other comments on none of these.
// - Since 2026-10 (on-premise 8.18): an <h3> opening the comment on the
//   state's emoji, "🛑 Queue command cancelled", "✅ Merged into main…".
// - The status card (an org feature flag): the card's image, whose alt text
//   opens with "Merge Queue: ". A cancelled one is rewritten as the <h3> kind.
// - Before (on-premise up to 8.17): a "Merge Queue Status" <h1>.
const REPORT_HEADING_EMOJI = /^\p{Extended_Pictographic}/u;
const REPORT_CARD_SELECTOR = 'img[alt^="Merge Queue: "]';
const LEGACY_REPORT_HEADING = "Merge Queue Status";

function _isStatusReport(comment) {
    // The classic view's comment body is a .comment-body, the Overview page's
    // a bare .markdown-body.
    const body = comment.querySelector(".comment-body, .markdown-body");
    if (!body) return false;
    const opening = body.firstElementChild;
    return (
        (opening?.tagName === "H3" &&
            REPORT_HEADING_EMOJI.test(opening.textContent.trim())) ||
        !!body.querySelector(REPORT_CARD_SELECTOR) ||
        Array.from(body.querySelectorAll("h1")).some(
            (h) => h.textContent.trim() === LEGACY_REPORT_HEADING,
        )
    );
}

// The latest Mergify status report, its payload read synchronously when the
// comment's source is inline (no network): { payload, commentId, read: true }.
// Without it, { payload: null, commentId }, for the async fetch to read.
// Null when the page has no report.
//
// The latest report is the current queue session's, read even without a
// payload: once it is rewritten without one, neither an older session's
// report (one that ended "dequeued") nor Mergify's reply to a Refresh click
// below it stands in. `read` says its source was read, so a null payload
// means it carries none. A report the page does not show in a shape above
// leaves the row to the check, rather than to a guess.
export function findLatestStatusCommentSync(root = document) {
    const comments = timelineComments(root);
    for (let i = comments.length - 1; i >= 0; i--) {
        const comment = comments[i];
        // The author link's class, not any link to the app: a comment body
        // can link to /apps/mergify and quote a heading, never set a class.
        if (!isMergifyBotComment(comment) || !_isStatusReport(comment)) {
            continue;
        }
        const commentId = comment.id.slice("issuecomment-".length);
        const source = _readInlineTextareaSource(comment);
        if (source) {
            return { payload: parsePayload(source), commentId, read: true };
        }
        return { payload: null, commentId };
    }
    return null;
}

async function _fetchCommentMarkdown(commentId) {
    const data = getPullRequestData();
    if (!data?.org || !data.repo) return null;
    try {
        const r = await fetch(
            `/${data.org}/${data.repo}/issue_comments/${commentId}/edit_form`,
        );
        if (!r.ok) return null;
        const html = await r.text();
        const doc = new DOMParser().parseFromString(html, "text/html");
        const ta = doc.querySelector("textarea");
        return ta ? ta.value || ta.textContent || "" : null;
    } catch (e) {
        debug("mqPayload: edit_form fetch failed", e);
        return null;
    }
}

// `read` is true when the comment's source was fetched, so a null payload
// means the comment carries none, not that the fetch failed.
async function _resolveComment(commentId) {
    const markdown = await _fetchCommentMarkdown(commentId);
    if (!markdown) return { payload: null, commentId };
    return { payload: parsePayload(markdown), commentId, read: true };
}

// Resolve the latest Mergify status report's payload, falling back to a
// network fetch of the comment's edit_form when the inline textarea isn't
// materialized. Returns { payload, commentId, read? } or null when there's no
// status report at all.
export async function resolveLatestStatusCommentPayload(root = document) {
    const sync = findLatestStatusCommentSync(root);
    if (!sync || sync.read) return sync;
    return _resolveComment(sync.commentId);
}

let _onChange = null;
let _current = null;

// Payload-side state.
let _payloadGeneration = 0;
let _payloadPollTimer = null;
let _timelineObserver = null;
let _inPayloadMode = false;
// The comment the current payload was read from, while in payload mode. The
// engine edits one status comment in place for a whole queue session: that
// comment, or a newer session's report, read without a payload, or that
// comment leaving the page, ends it.
let _payloadCommentId = null;

// GitHub swaps the next pull request in without a reload (the next one of a
// stack, say), after the URL has changed: the payload read on the URL change
// can be the last pull request's, whose comment the new page does not have.
function _payloadCommentLeftThePage() {
    return (
        _payloadCommentId != null &&
        !document.getElementById(`issuecomment-${_payloadCommentId}`)
    );
}

// Fallback-side state (preserved from previous implementation).
let _fallbackTimer = null;
let _fallbackGeneration = 0;

function _equal(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}

function _emit(state) {
    if (!_onChange) return;
    if (_equal(state, _current)) return;
    _current = state;
    _onChange(state);
}

async function _runFallbackPoll() {
    const generation = _fallbackGeneration;
    const queued = await fetchQueueState();
    if (generation !== _fallbackGeneration) return;
    if (!_onChange) return;
    // The conditions ride along so a change in them alone (a review landing
    // on an unqueued PR) re-renders the rows; _emit dedupes on equality.
    _emit({
        source: "fallback",
        queued: !!queued,
        conditions: lastKnownQueueConditions,
    });
}

function _scheduleFallbackPoll() {
    if (_fallbackTimer != null) return;
    const generation = _fallbackGeneration;
    _fallbackTimer = setTimeout(async () => {
        _fallbackTimer = null;
        if (generation !== _fallbackGeneration) return;
        if (!isGitHubPullRequestPage()) return;
        await _runFallbackPoll();
        if (generation !== _fallbackGeneration) return;
        if (isGitHubPullRequestPage() && _onChange) _scheduleFallbackPoll();
    }, QUEUE_POLL_INTERVAL);
}

function _startFallback() {
    void _runFallbackPoll();
    _scheduleFallbackPoll();
}

function _stopFallback() {
    _fallbackGeneration++;
    if (_fallbackTimer != null) {
        clearTimeout(_fallbackTimer);
        _fallbackTimer = null;
    }
}

// Re-resolve the latest Mergify status comment and emit if its payload has
// changed. This is the freshness mechanism for payload mode. It MUST be
// triggered by both a periodic timer AND the timeline observer, because:
//
//   - The timeline observer (MutationObserver on document.body) catches DOM
//     tree mutations: new comments appearing, comments being edited (which
//     re-renders the body), etc.
//   - The periodic timer is load-bearing because inline `.value` mutations
//     on a <textarea> do NOT fire MutationObserver. MO observes DOM tree
//     mutations, not property assignments. If the engine updates the
//     payload by silently rewriting the textarea's `.value` (no DOM
//     reflow), only the periodic re-read picks it up.
let _resolveSequence = 0;

async function _resolveAndEmit() {
    const generation = _payloadGeneration;
    // The poll, a focus refresh and the timeline observer overlap: only the
    // latest resolve applies, or an older fetch finishing last would bring
    // back a payload the newer one saw gone.
    const sequence = ++_resolveSequence;
    let result;
    try {
        result = await resolveLatestStatusCommentPayload();
    } catch (e) {
        debug("mqPayload: resolveLatestStatusCommentPayload threw", e);
        return;
    }
    if (generation !== _payloadGeneration || sequence !== _resolveSequence)
        return;
    if (!_onChange) return;

    if (!result?.payload && _inPayloadMode && _payloadCommentLeftThePage()) {
        _leavePayloadMode();
        return;
    }
    if (!result) {
        debug("mqPayload: resolve returned null (no status report found)");
        return;
    }
    debug(
        "mqPayload: resolve returned",
        result.payload
            ? `payload(state=${result.payload.state})`
            : "null payload",
        "commentId=",
        result.commentId,
    );
    if (result.payload) {
        if (!_inPayloadMode) {
            _stopFallback();
            _inPayloadMode = true;
        }
        _payloadCommentId = result.commentId;
        _emit({ source: "payload", payload: result.payload });
    } else if (_inPayloadMode && result.read) {
        // The engine rewrites the status comment without its payload when the
        // queue command is cancelled (a push, a dequeue, the pull request
        // closed), the one read so far or a newer session's that replaced it:
        // the payload's "waiting" no longer holds, the check does.
        _leavePayloadMode();
    }
}

function _leavePayloadMode() {
    _inPayloadMode = false;
    _payloadCommentId = null;
    _startFallback();
}

function _schedulePayloadPoll() {
    if (_payloadPollTimer != null) return;
    const generation = _payloadGeneration;
    _payloadPollTimer = setTimeout(async () => {
        _payloadPollTimer = null;
        if (generation !== _payloadGeneration) return;
        if (!isGitHubPullRequestPage()) return;
        await _resolveAndEmit();
        if (generation !== _payloadGeneration) return;
        if (isGitHubPullRequestPage() && _onChange) _schedulePayloadPoll();
    }, QUEUE_POLL_INTERVAL);
}

const TIMELINE_OBSERVER_DEBOUNCE_MS = 800;
let _timelineObserverDebounce = null;

function _installTimelineObserver() {
    if (_timelineObserver) return;
    _timelineObserver = new MutationObserver(() => {
        if (!_onChange) return;
        // Once we're in payload mode, the periodic poll (QUEUE_POLL_INTERVAL)
        // owns freshness — refetching edit_form on every page mutation would
        // hammer GitHub. The engine edits the same status comment in place,
        // and the poll also catches a newer session's report; this catches
        // the page itself being swapped.
        if (_inPayloadMode && !_payloadCommentLeftThePage()) return;
        // Coalesce bursts of mutations (GitHub re-renders heavily on PR
        // pages) into a single resolve attempt at the tail.
        if (_timelineObserverDebounce != null) {
            clearTimeout(_timelineObserverDebounce);
        }
        _timelineObserverDebounce = setTimeout(() => {
            _timelineObserverDebounce = null;
            void _resolveAndEmit();
        }, TIMELINE_OBSERVER_DEBOUNCE_MS);
    });
    _timelineObserver.observe(document.body, {
        childList: true,
        subtree: true,
    });
}

export function attach(callback) {
    detach();
    _onChange = callback;

    const sync = findLatestStatusCommentSync();
    debug(
        "mqPayload: attach() sync resolve =",
        sync == null
            ? "null"
            : sync.payload
              ? `payload(state=${sync.payload.state})`
              : `null payload, commentId=${sync.commentId}`,
    );
    if (sync?.payload) {
        _inPayloadMode = true;
        _payloadCommentId = sync.commentId;
        _emit({ source: "payload", payload: sync.payload });
        _installTimelineObserver();
        _schedulePayloadPoll();
        return;
    }

    // No sync payload. Two sub-cases:
    //  - We found a Mergify status comment but its source isn't inline
    //    (no marker in textarea, or no textarea at all) → kick the async
    //    resolver and run legacy fallback in the meantime.
    //  - No status report in the timeline at all → pure fallback mode +
    //    timeline observer so we upgrade as soon as one appears.
    _startFallback();
    _installTimelineObserver();
    _schedulePayloadPoll();

    if (sync?.commentId) {
        void _resolveAndEmit();
    }
}

// Force an immediate freshness pass, bypassing the periodic poll's timer.
// Wired to tab focus / visibility-regain in the orchestrator: browsers
// throttle setTimeout in background tabs, so a poll scheduled for
// QUEUE_POLL_INTERVAL can be far staler than that by the time the user returns.
// Re-resolving on focus makes the queue button reflect changes made outside the
// page (a CLI dequeue, a teammate's @mergifyio command, the engine merging the
// PR) the moment they look back at it.
//
// Routes to whichever mode is active, mirroring the periodic poll, and emits
// through the same callback — so a row only re-renders when something actually
// changed:
//   - payload mode  → re-read the latest status-comment payload
//   - fallback mode → re-fetch the check-run queue state
export async function refreshNow() {
    if (!_onChange) return;
    if (!isGitHubPullRequestPage()) return;
    if (_inPayloadMode) {
        await _resolveAndEmit();
    } else {
        await _runFallbackPoll();
    }
}

export function detach() {
    _payloadGeneration++;
    if (_timelineObserver) {
        _timelineObserver.disconnect();
        _timelineObserver = null;
    }
    if (_timelineObserverDebounce != null) {
        clearTimeout(_timelineObserverDebounce);
        _timelineObserverDebounce = null;
    }
    if (_payloadPollTimer != null) {
        clearTimeout(_payloadPollTimer);
        _payloadPollTimer = null;
    }
    _stopFallback();
    _inPayloadMode = false;
    _payloadCommentId = null;
    _current = null;
    _onChange = null;
}

export function getCurrent() {
    return _current;
}

export function getPayloadCommentId() {
    return _inPayloadMode ? _payloadCommentId : null;
}
