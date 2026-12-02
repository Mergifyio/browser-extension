const {
    parsePayload,
    PAYLOAD_VERSION,
    REPORT_SCHEMA,
    findLatestStatusCommentSync,
    resolveLatestStatusCommentPayload,
} = require("../mqPayload");
const {
    CANCELLED_REPORT_HTML,
    overviewComment,
    renderedCommand,
} = require("./utils");

const validJson = JSON.stringify({
    version: 1,
    state: "checking",
    queue_rule_name: "default",
    queued_at: "2026-05-29T10:14:02Z",
    estimated_time_of_merge: "2026-05-29T10:42:18Z",
    speculative_check_pr: 12345,
    required_conditions: [
        { description: "base=main", match: true, subconditions: [] },
        {
            description: "any of",
            match: false,
            subconditions: [
                {
                    description: "check-success=ci/test",
                    match: false,
                    subconditions: [],
                },
            ],
        },
    ],
});

const wrap = (json) =>
    `<!---\nDO NOT EDIT\n-*- Mergify Payload -*-\n${json}\n-*- Mergify Payload End -*-\n-->`;

describe("parsePayload", () => {
    test("returns the parsed payload when marker block is well-formed", () => {
        const out = parsePayload(wrap(validJson));
        expect(out).not.toBeNull();
        expect(out.state).toBe("checking");
        expect(out.speculative_check_pr).toBe(12345);
        expect(out.required_conditions[1].subconditions[0].description).toBe(
            "check-success=ci/test",
        );
    });

    test("returns null when marker block is missing", () => {
        expect(parsePayload("just a regular comment body")).toBeNull();
    });

    test("returns null when marker block is truncated", () => {
        const truncated = `<!---\nDO NOT EDIT\n-*- Mergify Payload -*-\n${validJson}\n-->`;
        expect(parsePayload(truncated)).toBeNull();
    });

    test("returns null on malformed JSON", () => {
        expect(parsePayload(wrap("{not valid json"))).toBeNull();
    });

    test("returns null when version is higher than supported", () => {
        const future = JSON.stringify({
            ...JSON.parse(validJson),
            version: PAYLOAD_VERSION + 1,
        });
        expect(parsePayload(wrap(future))).toBeNull();
    });

    test("accepts the paused state", () => {
        const paused = JSON.stringify({
            ...JSON.parse(validJson),
            state: "paused",
            speculative_check_pr: null,
            required_conditions: [],
        });
        const out = parsePayload(wrap(paused));
        expect(out).not.toBeNull();
        expect(out.state).toBe("paused");
    });

    test("returns null when state literal is unknown", () => {
        const bad = JSON.stringify({
            ...JSON.parse(validJson),
            state: "exploded",
        });
        expect(parsePayload(wrap(bad))).toBeNull();
    });

    test("returns null when required_conditions is not an array", () => {
        const bad = JSON.stringify({
            ...JSON.parse(validJson),
            required_conditions: {},
        });
        expect(parsePayload(wrap(bad))).toBeNull();
    });

    test("ignores unknown top-level keys (forward compat)", () => {
        const future = JSON.stringify({
            ...JSON.parse(validJson),
            some_new_key: 42,
        });
        const out = parsePayload(wrap(future));
        expect(out).not.toBeNull();
        expect(out.state).toBe("checking");
    });

    test("parses raw markdown source (no HTML wrapping) as engine writes it", () => {
        // The engine writes the marker block inside an HTML comment in the
        // markdown source. The raw markdown delivered by edit_form looks like:
        //   <!---
        //   DO NOT EDIT
        //   -*- Mergify Payload -*-
        //   {...}
        //   -*- Mergify Payload End -*-
        //   -->
        // The leading `<!---` line and trailing `-->` are part of the source,
        // and the regex anchors on `^DO NOT EDIT` with the `m` flag.
        const markdown = `<!---\nDO NOT EDIT\n-*- Mergify Payload -*-\n${validJson}\n-*- Mergify Payload End -*-\n-->\n\nMergify is checking your pull request.`;
        const out = parsePayload(markdown);
        expect(out).not.toBeNull();
        expect(out.state).toBe("checking");
    });
});

// The v2 block as the engine writes it at the top of a carded comment
// (Mergifyio/monorepo, 2026-12): one line, `<`, `>` and `&` escaped.
const report = (fields = {}) => ({
    schema: REPORT_SCHEMA,
    kind: "merge_queue.status",
    pull_request: { repository: "Mergifyio/monorepo", number: 59353 },
    heading: "Left the queue · `root-linter / docs-links` fails",
    state: "dequeued",
    queue_rule_name: "default",
    queued_at: "2026-12-01T12:20:30.664392+00:00",
    estimated_time_of_merge: null,
    speculative_check_pr: null,
    required_conditions: [],
    left_at: "2026-12-01T12:38:36.072527+00:00",
    dequeue_reason: {
        code: "CHECKS_FAILED",
        label: "checks failed",
        checks: ["root-linter / docs-links"],
        checks_count: 1,
    },
    links: { dashboard: "https://dashboard.mergify.com/" },
    ...fields,
});
const reportBlock = (raw) =>
    `<!-- mergify:report ${JSON.stringify(raw)
        .replaceAll("&", "\\u0026")
        .replaceAll("<", "\\u003c")
        .replaceAll(">", "\\u003e")} -->`;
const carded = (raw, v1 = null) =>
    [reportBlock(raw), "### Left the queue", v1 && wrap(v1)]
        .filter(Boolean)
        .join("\n\n");

describe("parsePayload — the status card's v2 block", () => {
    test("reads the v2 block of a comment that has no v1 block", () => {
        const out = parsePayload(carded(report()));
        expect(out.state).toBe("dequeued");
        expect(out.dequeue_reason.label).toBe("checks failed");
        expect(out.left_at).toBe("2026-12-01T12:38:36.072527+00:00");
    });

    test("reads the v2 block over the v1 block beside it", () => {
        const out = parsePayload(
            carded(report({ state: "merged" }), validJson),
        );
        expect(out.schema).toBe(REPORT_SCHEMA);
        expect(out.state).toBe("merged");
    });

    test("reads a string the engine escaped to stay in the HTML comment", () => {
        const name = "lint --> <b>&</b>";
        const out = parsePayload(
            carded(
                report({
                    dequeue_reason: { label: "checks failed", checks: [name] },
                }),
            ),
        );
        expect(out.dequeue_reason.checks).toEqual([name]);
    });

    test.each([
        ["a later schema", { schema: "mergify.report/3" }],
        ["another comment's kind", { kind: "merge_queue.offer" }],
        ["an unknown state", { state: "exploded" }],
        ["no condition list", { required_conditions: undefined }],
    ])("falls back to the v1 block on %s", (_label, fields) => {
        const out = parsePayload(carded(report(fields), validJson));
        expect(out.version).toBe(1);
        expect(out.state).toBe("checking");
        expect(parsePayload(carded(report(fields)))).toBeNull();
    });

    test("falls back to the v1 block when the v2 JSON is malformed", () => {
        const source = `<!-- mergify:report {"schema": -->\n\n${wrap(validJson)}`;
        expect(parsePayload(source).version).toBe(1);
    });

    test("takes the condition trees a long comment kept in v1 only", () => {
        const trees = JSON.parse(validJson).required_conditions;
        const v1 = JSON.stringify({
            ...JSON.parse(validJson),
            state: "dequeued",
            dequeue_reason: { label: "checks failed", conditions: trees },
        });
        const out = parsePayload(carded(report(), v1));
        expect(out.schema).toBe(REPORT_SCHEMA);
        expect(out.required_conditions).toEqual(trees);
        expect(out.dequeue_reason.conditions).toEqual(trees);
        expect(out.dequeue_reason.checks).toEqual(["root-linter / docs-links"]);
    });
});

const MARKER_SOURCE = `<!---\nDO NOT EDIT\n-*- Mergify Payload -*-\n{"version":1,"state":"checking","queue_rule_name":null,"queued_at":null,"estimated_time_of_merge":null,"speculative_check_pr":null,"required_conditions":[]}\n-*- Mergify Payload End -*-\n-->`;

// GitHub's rendering of what the engine writes on a pull request (2026-11).
// A status report opens on an <h3> naming the state after its emoji; the
// payload above it is an HTML comment GitHub does not render.
const WAITING_REPORT_HTML = `<h3 dir="auto">⏳ Waiting for queue conditions</h3>
<p dir="auto"><strong>Waiting for</strong></p>
<ul class="contains-task-list">
<li class="task-list-item"><input type="checkbox" id="" disabled="" class="task-list-item-checkbox" aria-label="Incomplete task"> <code class="notranslate">status-success=ci-gate</code></li>
</ul>`;
const DEQUEUED_REPORT_HTML = `
<h3 dir="auto">🚫 Left the queue · pull request manually dequeued</h3>
<p dir="auto">12 min in the queue, with no time running CI.</p>`;
// The source of the report a cancelled queue command is rewritten into,
// CANCELLED_REPORT_HTML once rendered: it carries no payload.
const CANCELLED_REPORT_MARKDOWN =
    "### 🛑 Queue command cancelled\n\n**Hint**\n\nTo request it again, post a `@mergifyio queue` comment.";
// The status card an org feature flag writes instead: its JSON is an HTML
// comment, the card an image whose alt text opens with "Merge Queue: ".
const CARD_REPORT_HTML =
    '<p dir="auto"><a href="https://dashboard.mergify.com/orgs/mergify-sandbox/repos/browser-extension-cancelled-request/queues/status?branch=main&amp;pull=1" rel="nofollow"><themed-picture data-catalyst-inline="true"><picture><source media="(prefers-color-scheme: dark)" srcset="https://camo.githubusercontent.com/ea6dd42a1ac8de5bfa15f04645bfe11c46b849fc4fdf8696cf424373d36f12cb/68747470733a2f2f6170692e6d6572676966792e636f6d2f63617264732f30313233343536373839616263646566303132333435363738396162636465662e7376673f7468656d653d6461726b" data-canonical-src="https://api.mergify.com/cards/0123456789abcdef0123456789abcdef.svg?theme=dark"><img alt="Merge Queue: Waiting for queue conditions." src="https://camo.githubusercontent.com/18854c86f90bfd0378897cc4c9ec37489ef1fb7dbd2be15a39f0aee0fe3f59e9/68747470733a2f2f6170692e6d6572676966792e636f6d2f63617264732f30313233343536373839616263646566303132333435363738396162636465662e7376673f7468656d653d6c69676874" width="100%" data-canonical-src="https://api.mergify.com/cards/0123456789abcdef0123456789abcdef.svg?theme=light"></picture></themed-picture></a></p>';
// Mergify's replies to commands open on a quote of the command, its other
// comments on a heading of their own.
const REFRESH_REPLY_HTML = `<blockquote>
<p dir="auto"><code class="notranslate">refresh</code></p>
</blockquote>
<h4 dir="auto">✅ Pull request refreshed</h4>`;
const CANCELLATION_REPLY_HTML = `<blockquote>
<p dir="auto"><code class="notranslate">queue</code></p>
</blockquote>
<h4 dir="auto">🛑 The queue request has been cancelled: new commits were pushed</h4>`;
const CONFLICTS_HTML =
    '<h3 dir="auto">Mergify resolved the conflicts with <code class="notranslate">main</code></h3>';
const MERGE_PROTECTIONS_HTML = '<h1 dir="auto">Merge Protections</h1>';

let nextCommentId = 1000;

// A comment as the classic view renders it: its issuecomment-<id> on the
// element holding its author link, body and edit form.
//  - bot:          its author link is Mergify's app
//  - body:         its rendered body, the waiting report unless given
//  - inlineSource: if non-null, the edit form's textarea.CommentBox-input
//                  holds that markdown, as GitHub renders for an editor
//  - commentId:    its id, the next one in creation order unless given
function buildTimelineItem({
    bot,
    inlineSource,
    commentId = String(nextCommentId++),
    body = WAITING_REPORT_HTML,
} = {}) {
    const item = document.createElement("div");
    item.id = `issuecomment-${commentId}`;
    if (bot) {
        const author = document.createElement("a");
        author.className = "author";
        author.setAttribute("href", "/apps/mergify");
        item.appendChild(author);
    }
    const commentBody = document.createElement("div");
    commentBody.className = "comment-body";
    commentBody.innerHTML = body;
    item.appendChild(commentBody);
    if (inlineSource != null) {
        const ta = document.createElement("textarea");
        ta.className = "CommentBox-input";
        // <textarea>.value is the live property; we set it directly so the
        // resolver picks it up.
        ta.value = inlineSource;
        item.appendChild(ta);
    }
    return item;
}

function appendComments(...comments) {
    for (const comment of comments) {
        document.body.appendChild(buildTimelineItem(comment));
    }
}

describe("findLatestStatusCommentSync", () => {
    beforeEach(() => {
        document.body.innerHTML = "";
    });

    test("returns payload synchronously when inline textarea has the marker", () => {
        appendComments({ bot: true, inlineSource: MARKER_SOURCE });
        const result = findLatestStatusCommentSync();
        expect(result).not.toBeNull();
        expect(result.payload).not.toBeNull();
        expect(result.payload.state).toBe("checking");
    });

    test("returns payload=null when the report has no inline textarea", () => {
        appendComments({ bot: true, commentId: "12345" });
        expect(findLatestStatusCommentSync()).toEqual({
            payload: null,
            commentId: "12345",
        });
    });

    test("returns null when no Mergify-authored comment exists", () => {
        appendComments({ bot: false, inlineSource: MARKER_SOURCE });
        expect(findLatestStatusCommentSync()).toBeNull();
    });

    test("picks the newest report when several exist", () => {
        const firstSource = `<!---\nDO NOT EDIT\n-*- Mergify Payload -*-\n{"version":1,"state":"waiting","queue_rule_name":null,"queued_at":null,"estimated_time_of_merge":null,"speculative_check_pr":null,"required_conditions":[]}\n-*- Mergify Payload End -*-\n-->`;
        appendComments(
            { bot: true, inlineSource: firstSource },
            { bot: true, inlineSource: MARKER_SOURCE },
        );
        expect(findLatestStatusCommentSync().payload.state).toBe("checking");
    });

    test("skips the timeline events Mergify authors after its report", () => {
        // Labels added, reviewers requested, queue breadcrumbs: no comment.
        appendComments({ bot: true, inlineSource: MARKER_SOURCE });
        document.body.insertAdjacentHTML(
            "beforeend",
            `<div class="TimelineItem"><a class="author" href="/apps/mergify">mergify</a> added the <span>queue</span> label</div>`.repeat(
                2,
            ),
        );
        expect(findLatestStatusCommentSync().payload.state).toBe("checking");
    });

    test("prefers the latest status report over a later Mergify reply", () => {
        appendComments(
            { bot: true, commentId: "100" },
            // Mergify's answer to a Refresh click, posted after it.
            { bot: true, commentId: "200", body: REFRESH_REPLY_HTML },
        );
        expect(findLatestStatusCommentSync()).toEqual({
            payload: null,
            commentId: "100",
        });
    });

    test("reads the latest status report inline, not an older one's marker", () => {
        appendComments(
            // Session 1 ended "dequeued".
            {
                bot: true,
                commentId: "100",
                inlineSource: markerFor({
                    ...VALID_PAYLOAD,
                    state: "dequeued",
                }),
                body: DEQUEUED_REPORT_HTML,
            },
            // Session 2's report, rewritten without a payload when a push
            // cancelled its queue command, and Mergify saying so below it.
            {
                bot: true,
                commentId: "200",
                inlineSource: CANCELLED_REPORT_MARKDOWN,
                body: CANCELLED_REPORT_HTML,
            },
            { bot: true, commentId: "300", body: CANCELLATION_REPLY_HTML },
        );
        expect(findLatestStatusCommentSync()).toEqual({
            payload: null,
            commentId: "200",
            read: true,
        });
    });

    test("reads a status card as the report", () => {
        appendComments(
            { bot: true, commentId: "100", body: CARD_REPORT_HTML },
            { bot: true, commentId: "200", body: REFRESH_REPLY_HTML },
        );
        expect(findLatestStatusCommentSync()).toEqual({
            payload: null,
            commentId: "100",
        });
    });

    test("reads the queue state from a status card's v2 block", () => {
        appendComments({
            bot: true,
            commentId: "100",
            body: CARD_REPORT_HTML,
            inlineSource: carded(report({ state: "waiting" })),
        });
        expect(findLatestStatusCommentSync()).toEqual({
            payload: expect.objectContaining({
                schema: REPORT_SCHEMA,
                state: "waiting",
            }),
            commentId: "100",
            read: true,
        });
    });

    test("reads a status card posted after a cancelled report", () => {
        // A cancelled card is rewritten as a text report; the next queue
        // request posts a card again.
        appendComments(
            { bot: true, commentId: "100", body: CANCELLED_REPORT_HTML },
            { bot: true, commentId: "200", body: CARD_REPORT_HTML },
            { bot: true, commentId: "300", body: REFRESH_REPLY_HTML },
        );
        expect(findLatestStatusCommentSync().commentId).toBe("200");
    });

    test.each([
        ["a heading without an emoji", CONFLICTS_HTML],
        ["the merge protections' heading", MERGE_PROTECTIONS_HTML],
    ])(
        "reads no status report in a Mergify comment opening on %s",
        (_label, body) => {
            appendComments(
                { bot: true, commentId: "100" },
                { bot: true, commentId: "200", body },
            );
            expect(findLatestStatusCommentSync().commentId).toBe("100");
        },
    );

    test("reads no status report from Mergify's other comments", () => {
        appendComments(
            { bot: true, body: MERGE_PROTECTIONS_HTML },
            { bot: true, body: REFRESH_REPLY_HTML },
        );
        expect(findLatestStatusCommentSync()).toBeNull();
    });

    test("reads the report an engine up to 8.17 heads with Merge Queue Status", () => {
        appendComments(
            {
                bot: true,
                commentId: "100",
                inlineSource: markerFor({
                    ...VALID_PAYLOAD,
                    state: "dequeued",
                }),
                body: "<h1>Merge Queue Status</h1>",
            },
            {
                bot: true,
                commentId: "200",
                inlineSource:
                    "# Merge Queue Status\n\n🛑 Queue command has been cancelled",
                body: "<h1>Merge Queue Status</h1>",
            },
        );
        expect(findLatestStatusCommentSync()).toEqual({
            payload: null,
            commentId: "200",
            read: true,
        });
    });

    test("ignores a user comment that links to the app and copies the heading", () => {
        appendComments(
            { bot: true, commentId: "100" },
            {
                commentId: "300",
                body: `${CANCELLED_REPORT_HTML}<a href="/apps/mergify">Mergify</a>`,
            },
        );
        expect(findLatestStatusCommentSync().commentId).toBe("100");
    });

    test("on the Overview page, reads the latest status report although the page lists it first", () => {
        // overviewComment takes the comments newest first, as the page lists
        // them by default.
        document.body.innerHTML = [
            // Mergify's answer to a Refresh click.
            overviewComment({
                id: 400,
                author: "/apps/mergify",
                body: REFRESH_REPLY_HTML,
            }),
            // A user copying the heading, linking to the app in the body.
            overviewComment({
                id: 350,
                body: `${CANCELLED_REPORT_HTML}<a href="/apps/mergify">Mergify</a>`,
            }),
            overviewComment({
                id: 300,
                author: "/apps/mergify",
                body: CANCELLED_REPORT_HTML,
            }),
            overviewComment({ id: 250, body: renderedCommand("queue") }),
            // An earlier queue session's report.
            overviewComment({
                id: 100,
                author: "/apps/mergify",
                body: DEQUEUED_REPORT_HTML,
            }),
        ].join("");

        expect(findLatestStatusCommentSync()).toEqual({
            payload: null,
            commentId: "300",
        });
    });
});

describe("resolveLatestStatusCommentPayload", () => {
    beforeEach(() => {
        document.body.innerHTML = "";
        window.history.replaceState({}, "", "/acme/widget/pull/42");
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test("returns null when no Mergify comment exists (no fetch)", async () => {
        global.fetch = jest.fn();
        const result = await resolveLatestStatusCommentPayload();
        expect(result).toBeNull();
        expect(global.fetch).not.toHaveBeenCalled();
    });

    test("returns inline payload without fetching when textarea has marker", async () => {
        global.fetch = jest.fn();
        document.body.appendChild(
            buildTimelineItem({ bot: true, inlineSource: MARKER_SOURCE }),
        );
        const result = await resolveLatestStatusCommentPayload();
        expect(result.payload).not.toBeNull();
        expect(result.payload.state).toBe("checking");
        expect(global.fetch).not.toHaveBeenCalled();
    });

    test("falls back to edit_form fetch when inline textarea is absent", async () => {
        document.body.appendChild(
            buildTimelineItem({ bot: true, commentId: "9999" }),
        );
        const editFormHtml = `<form><textarea name="comment[body]">${MARKER_SOURCE}</textarea></form>`;
        global.fetch = jest.fn(() =>
            Promise.resolve({
                ok: true,
                text: () => Promise.resolve(editFormHtml),
            }),
        );
        const result = await resolveLatestStatusCommentPayload();
        expect(global.fetch).toHaveBeenCalledWith(
            "/acme/widget/issue_comments/9999/edit_form",
        );
        expect(result.payload).not.toBeNull();
        expect(result.payload.state).toBe("checking");
    });

    test("fetches nothing when the page has no status report", async () => {
        global.fetch = jest.fn();
        document.body.appendChild(
            buildTimelineItem({ bot: true, body: MERGE_PROTECTIONS_HTML }),
        );
        expect(await resolveLatestStatusCommentPayload()).toBeNull();
        expect(global.fetch).not.toHaveBeenCalled();
    });

    test("returns null payload when fetch fails", async () => {
        document.body.appendChild(
            buildTimelineItem({ bot: true, commentId: "9999" }),
        );
        global.fetch = jest.fn(() =>
            Promise.resolve({ ok: false, text: () => Promise.resolve("") }),
        );
        const result = await resolveLatestStatusCommentPayload();
        expect(result.payload).toBeNull();
        expect(result.commentId).toBe("9999");
    });
});

const { attach, detach, getCurrent, refreshNow } = require("../mqPayload");

const VALID_PAYLOAD = {
    version: 1,
    state: "checking",
    queue_rule_name: "default",
    queued_at: "2026-05-29T10:14:02Z",
    estimated_time_of_merge: "2026-05-29T10:42:18Z",
    speculative_check_pr: 12345,
    required_conditions: [],
};

function markerFor(payload) {
    return `<!---\nDO NOT EDIT\n-*- Mergify Payload -*-\n${JSON.stringify(payload)}\n-*- Mergify Payload End -*-\n-->`;
}

function appendInlineComment(payload) {
    const item = buildTimelineItem({
        bot: true,
        inlineSource: markerFor(payload),
    });
    document.body.appendChild(item);
    return item.querySelector("textarea.CommentBox-input");
}

describe("attach/detach — payload path", () => {
    beforeEach(() => {
        document.body.innerHTML = "";
        window.history.replaceState({}, "", "/acme/widget/pull/42");
        detach();
        jest.useFakeTimers();
    });

    afterEach(() => {
        detach();
        jest.useRealTimers();
    });

    test("fires callback once with payload state when inline textarea is present at attach time", () => {
        appendInlineComment(VALID_PAYLOAD);
        const cb = jest.fn();
        attach(cb);
        expect(cb).toHaveBeenCalledTimes(1);
        expect(cb).toHaveBeenCalledWith({
            source: "payload",
            payload: expect.objectContaining({ state: "checking" }),
        });
        expect(getCurrent()).toEqual({
            source: "payload",
            payload: expect.any(Object),
        });
    });

    test("re-fires callback when the inline textarea value changes (next periodic poll)", async () => {
        const ta = appendInlineComment(VALID_PAYLOAD);
        const cb = jest.fn();
        attach(cb);
        cb.mockClear();

        // Engine updates the textarea's `.value`. NOTE: a textarea `.value`
        // assignment does NOT trigger MutationObserver (MO watches DOM tree
        // mutations, not property writes), so freshness here relies on the
        // periodic poll. Advance the clock by QUEUE_POLL_INTERVAL.
        ta.value = markerFor({ ...VALID_PAYLOAD, state: "frozen" });
        await jest.advanceTimersByTimeAsync(15_000);
        // Allow microtasks for _resolveAndEmit's await to settle.
        for (let i = 0; i < 5; i++) await Promise.resolve();
        expect(cb).toHaveBeenCalledTimes(1);
        expect(cb.mock.calls[0][0].payload.state).toBe("frozen");
    });

    test("does not re-fire when the payload is unchanged", async () => {
        appendInlineComment(VALID_PAYLOAD);
        const cb = jest.fn();
        attach(cb);
        cb.mockClear();

        await jest.advanceTimersByTimeAsync(15_000);
        for (let i = 0; i < 5; i++) await Promise.resolve();
        expect(cb).not.toHaveBeenCalled();
    });

    test("regression: timeline mutations do NOT trigger edit_form refetch once in payload mode", async () => {
        // The mqPayload fetched edit_form on every page mutation, which on
        // mutation-heavy PR pages hammered GitHub. Once the payload is
        // resolved, the periodic poll owns freshness.
        appendInlineComment(VALID_PAYLOAD);
        // Spy on fetch so we can count calls.
        const fetchSpy = jest.fn(() =>
            Promise.resolve({
                ok: false,
                text: () => Promise.resolve(""),
            }),
        );
        global.fetch = fetchSpy;
        const cb = jest.fn();
        attach(cb);
        cb.mockClear();
        fetchSpy.mockClear();

        // Simulate a burst of unrelated DOM mutations (GitHub re-renders heavily).
        for (let i = 0; i < 20; i++) {
            const noise = document.createElement("div");
            noise.textContent = `noise-${i}`;
            document.body.appendChild(noise);
        }
        // Let the timeline observer's debounce (800ms) elapse plus extra.
        await jest.advanceTimersByTimeAsync(2_000);
        for (let i = 0; i < 5; i++) await Promise.resolve();

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(cb).not.toHaveBeenCalled();
    });

    test("detach disconnects observers and timers — subsequent changes do not fire", async () => {
        const ta = appendInlineComment(VALID_PAYLOAD);
        const cb = jest.fn();
        attach(cb);
        cb.mockClear();
        detach();

        ta.value = markerFor({ ...VALID_PAYLOAD, state: "frozen" });
        await jest.advanceTimersByTimeAsync(30_000);
        for (let i = 0; i < 5; i++) await Promise.resolve();
        expect(cb).not.toHaveBeenCalled();
        expect(getCurrent()).toBeNull();
    });
});

describe("attach/detach — fallback + upgrade", () => {
    beforeEach(() => {
        document.body.innerHTML = "";
        window.history.replaceState({}, "", "/acme/widget/pull/42");
        detach();
        jest.useFakeTimers();
    });

    afterEach(() => {
        detach();
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    function mockChecksFetch(queued) {
        const checksHtml = `<a href="?check_run_id=999"><span>Mergify Merge Queue</span></a>`;
        const runHtml = queued ? "Queued for merge" : "Some other state";
        global.fetch = jest.fn((url) => {
            const u = String(url);
            if (u.includes("/checks")) {
                return Promise.resolve({
                    ok: true,
                    text: () => Promise.resolve(checksHtml),
                });
            }
            if (u.includes("/runs/")) {
                return Promise.resolve({
                    ok: true,
                    text: () => Promise.resolve(runHtml),
                });
            }
            // For any other URL (including edit_form), return not-ok so the
            // payload resolver returns null and we stay in fallback mode.
            return Promise.resolve({
                ok: false,
                text: () => Promise.resolve(""),
            });
        });
    }

    // Flush enough microtask ticks for the initial fallback poll's awaited
    // fetches to resolve. We can't use runAllTimersAsync because the fallback
    // recursively schedules itself every QUEUE_POLL_INTERVAL.
    async function flushFallbackPoll() {
        for (let i = 0; i < 10; i++) await Promise.resolve();
    }

    test("emits fallback state when no payload comment is in DOM", async () => {
        mockChecksFetch(true);
        const cb = jest.fn();
        attach(cb);
        await flushFallbackPoll();
        expect(cb).toHaveBeenCalledWith({
            source: "fallback",
            queued: true,
            conditions: null,
        });
    });

    test("upgrades to payload state when a status comment with inline textarea is added later", async () => {
        mockChecksFetch(false);
        const cb = jest.fn();
        attach(cb);
        await flushFallbackPoll();
        cb.mockClear();

        // Engine posts the MQ status comment with an inline (materialized)
        // edit-form textarea containing the payload marker.
        appendInlineComment(VALID_PAYLOAD);

        // Timeline observer debounces by TIMELINE_OBSERVER_DEBOUNCE_MS (800ms);
        // advance past it and let microtasks settle.
        await jest.advanceTimersByTimeAsync(900);
        for (let i = 0; i < 10; i++) await Promise.resolve();
        expect(cb).toHaveBeenCalledTimes(1);
        expect(cb).toHaveBeenCalledWith({
            source: "payload",
            payload: expect.objectContaining({ state: "checking" }),
        });
    });

    test("regression: a scheduled fallback poll cannot downgrade after upgrade", async () => {
        mockChecksFetch(false);
        const cb = jest.fn();
        attach(cb);
        await flushFallbackPoll(); // initial poll resolves: emits fallback
        cb.mockClear();

        // Advance to just before the next scheduled fallback poll would fire.
        await jest.advanceTimersByTimeAsync(14_000);

        // Upgrade happens (inline textarea materialized with payload).
        appendInlineComment(VALID_PAYLOAD);
        // Timeline observer debounces by TIMELINE_OBSERVER_DEBOUNCE_MS (800ms).
        await jest.advanceTimersByTimeAsync(900);
        for (let i = 0; i < 10; i++) await Promise.resolve();

        // Now flush past the original scheduled fallback poll's firing time
        // plus several more polls.
        await jest.advanceTimersByTimeAsync(60_000);
        await flushFallbackPoll();
        await flushFallbackPoll();

        // No fallback emit should appear after the payload emit.
        const calls = cb.mock.calls.map(([state]) => state.source);
        const payloadIdx = calls.lastIndexOf("payload");
        expect(payloadIdx).toBeGreaterThanOrEqual(0);
        expect(calls.slice(payloadIdx).every((s) => s === "payload")).toBe(
            true,
        );
    });

    test("does not emit stale fallback state after upgrade has occurred", async () => {
        // Make the initial fallback fetch slow so it's still in flight when
        // the upgrade happens.
        let resolveFetch;
        const fetchGate = new Promise((resolve) => {
            resolveFetch = resolve;
        });
        global.fetch = jest.fn((url) => {
            const u = String(url);
            if (u.includes("/checks") || u.includes("/runs/")) {
                return fetchGate.then(() => ({
                    ok: true,
                    text: () =>
                        Promise.resolve(
                            `<a href="?check_run_id=999"><span>Mergify Merge Queue</span></a>`,
                        ),
                }));
            }
            return Promise.resolve({
                ok: false,
                text: () => Promise.resolve(""),
            });
        });

        const cb = jest.fn();
        attach(cb);

        // Upgrade happens before the fallback fetch resolves.
        appendInlineComment(VALID_PAYLOAD);
        // Timeline observer debounces by TIMELINE_OBSERVER_DEBOUNCE_MS (800ms).
        await jest.advanceTimersByTimeAsync(900);
        for (let i = 0; i < 10; i++) await Promise.resolve();

        // Now let the in-flight fetch resolve.
        resolveFetch();
        for (let i = 0; i < 10; i++) await Promise.resolve();

        // There must be a payload emit and NO fallback emit AFTER it.
        const calls = cb.mock.calls.map(([state]) => state.source);
        const payloadIdx = calls.lastIndexOf("payload");
        expect(payloadIdx).toBeGreaterThanOrEqual(0);
        expect(calls.slice(payloadIdx).every((s) => s === "payload")).toBe(
            true,
        );
    });
});

describe("refreshNow — immediate focus/visibility refresh", () => {
    // The fallback-mode test assigns global.fetch directly;
    // jest.restoreAllMocks() only restores spyOn spies, not direct property
    // assignments, so capture and restore the original ourselves to avoid
    // leaking the mock into later tests.
    let originalFetch;
    beforeEach(() => {
        document.body.innerHTML = "";
        window.history.replaceState({}, "", "/acme/widget/pull/42");
        originalFetch = global.fetch;
        detach();
    });

    afterEach(() => {
        detach();
        global.fetch = originalFetch;
        jest.restoreAllMocks();
    });

    test("is a no-op when not attached", async () => {
        await expect(refreshNow()).resolves.toBeUndefined();
    });

    test("does nothing when not on a pull request page", async () => {
        window.history.replaceState({}, "", "/acme/widget/pulls");
        appendInlineComment(VALID_PAYLOAD);
        const cb = jest.fn();
        attach(cb);
        cb.mockClear();

        await refreshNow();
        expect(cb).not.toHaveBeenCalled();
    });

    test("payload mode: re-resolves and emits immediately without waiting for the poll", async () => {
        const ta = appendInlineComment(VALID_PAYLOAD);
        const cb = jest.fn();
        attach(cb);
        cb.mockClear();

        // Engine rewrites the textarea `.value` (no DOM-tree mutation, so the
        // MutationObserver won't catch it). refreshNow must pick it up right
        // away instead of waiting for the next QUEUE_POLL_INTERVAL tick.
        ta.value = markerFor({ ...VALID_PAYLOAD, state: "frozen" });
        await refreshNow();

        expect(cb).toHaveBeenCalledTimes(1);
        expect(cb.mock.calls[0][0]).toEqual({
            source: "payload",
            payload: expect.objectContaining({ state: "frozen" }),
        });
    });

    test("payload mode: does not re-emit when the payload is unchanged", async () => {
        appendInlineComment(VALID_PAYLOAD);
        const cb = jest.fn();
        attach(cb);
        cb.mockClear();

        await refreshNow();
        expect(cb).not.toHaveBeenCalled();
    });

    test("fallback mode: a change in queue conditions alone is emitted", async () => {
        let runHtml =
            '<h2>Waiting for queue conditions to match</h2><h3>Waiting for</h3><ul><li><input type="checkbox"> <code>label = ready</code></li></ul>';
        global.fetch = jest.fn((url) => {
            const u = String(url);
            if (u.includes("/checks")) {
                return Promise.resolve({
                    ok: true,
                    text: () =>
                        Promise.resolve(
                            `<a href="?check_run_id=999"><span>Mergify Merge Queue</span></a>`,
                        ),
                });
            }
            if (u.includes("/runs/")) {
                return Promise.resolve({
                    ok: true,
                    text: () => Promise.resolve(runHtml),
                });
            }
            return Promise.resolve({
                ok: false,
                text: () => Promise.resolve(""),
            });
        });

        const cb = jest.fn();
        attach(cb);
        for (let i = 0; i < 10; i++) await Promise.resolve();
        expect(cb).toHaveBeenLastCalledWith({
            source: "fallback",
            queued: false,
            // The page carries no payload: the pull request waits, on what
            // the check page says.
            conditions: {
                met: false,
                entry: null,
                runUrl: "/acme/widget/runs/999",
            },
        });
        cb.mockClear();

        // The label lands: the PR is still not queued, only its conditions moved.
        runHtml = "Merge queue is ready";
        await refreshNow();

        expect(cb).toHaveBeenCalledWith({
            source: "fallback",
            queued: false,
            conditions: null,
        });
    });

    test("fallback mode: re-fetches the check-run queue state immediately", async () => {
        let queued = false;
        global.fetch = jest.fn((url) => {
            const u = String(url);
            if (u.includes("/checks")) {
                return Promise.resolve({
                    ok: true,
                    text: () =>
                        Promise.resolve(
                            `<a href="?check_run_id=999"><span>Mergify Merge Queue</span></a>`,
                        ),
                });
            }
            if (u.includes("/runs/")) {
                return Promise.resolve({
                    ok: true,
                    text: () =>
                        Promise.resolve(
                            queued ? "Queued for merge" : "Some other state",
                        ),
                });
            }
            // edit_form etc. — keep us in fallback mode.
            return Promise.resolve({
                ok: false,
                text: () => Promise.resolve(""),
            });
        });

        const cb = jest.fn();
        attach(cb);
        // Let the initial fallback poll settle (emits queued:false).
        for (let i = 0; i < 10; i++) await Promise.resolve();
        cb.mockClear();

        // Queue state flips outside the page; focus refresh must observe it.
        queued = true;
        await refreshNow();

        expect(cb).toHaveBeenCalledWith({
            source: "fallback",
            queued: true,
            conditions: null,
        });
    });
});

describe("payload mode — the status comment changes under it", () => {
    const WAITING_PAYLOAD = {
        ...VALID_PAYLOAD,
        state: "waiting",
        queued_at: null,
        estimated_time_of_merge: null,
        speculative_check_pr: null,
    };
    // Comment id → markdown its edit_form serves; a missing id fails the fetch.
    let comments;
    let originalFetch;

    async function flush() {
        for (let i = 0; i < 20; i++) await Promise.resolve();
    }

    beforeEach(() => {
        document.body.innerHTML = "";
        window.history.replaceState({}, "", "/acme/widget/pull/42");
        detach();
        jest.useFakeTimers();
        originalFetch = global.fetch;
        comments = {};
        global.fetch = jest.fn((url) => {
            const u = String(url);
            const editForm = /issue_comments\/(\d+)\/edit_form/.exec(u);
            let body = null;
            if (editForm && comments[editForm[1]] != null) {
                body = `<form><textarea>${comments[editForm[1]]}</textarea></form>`;
            } else if (u.endsWith("/checks")) {
                body = `<a href="?check_run_id=999"><span>Mergify Merge Queue</span></a>`;
            } else if (u.includes("/runs/")) {
                body = "<h1>Merge queue is ready</h1>";
            }
            return Promise.resolve({
                ok: body != null,
                text: () => Promise.resolve(body ?? ""),
            });
        });
        document.body.appendChild(
            buildTimelineItem({ bot: true, commentId: "100" }),
        );
        comments["100"] = markerFor(WAITING_PAYLOAD);
    });

    afterEach(() => {
        detach();
        jest.useRealTimers();
        global.fetch = originalFetch;
    });

    async function attachInPayloadMode() {
        const cb = jest.fn();
        attach(cb);
        await flush();
        expect(getCurrent()).toEqual({
            source: "payload",
            payload: WAITING_PAYLOAD,
        });
        cb.mockClear();
        return cb;
    }

    test("a cancelled queue command hands the row back to the check", async () => {
        const cb = await attachInPayloadMode();

        // A push, a dequeue or closing the pull request cancels the command:
        // the engine rewrites the same comment, without a payload.
        comments["100"] = CANCELLED_REPORT_MARKDOWN;
        await jest.advanceTimersByTimeAsync(15_000);
        await flush();

        expect(getCurrent()).toEqual({
            source: "fallback",
            queued: false,
            conditions: expect.objectContaining({ met: true }),
        });
        expect(cb).toHaveBeenLastCalledWith(getCurrent());
    });

    test("a newer report without a payload ends the payload read from the one before", async () => {
        const cb = await attachInPayloadMode();

        // Between two polls: a dequeue cancelled the request read so far, a
        // checkbox requested it again, and a push cancelled that one too.
        document.querySelector("#issuecomment-100 .comment-body").innerHTML =
            CANCELLED_REPORT_HTML;
        comments["100"] = CANCELLED_REPORT_MARKDOWN;
        document.body.appendChild(
            buildTimelineItem({
                bot: true,
                commentId: "200",
                body: CANCELLED_REPORT_HTML,
            }),
        );
        comments["200"] = CANCELLED_REPORT_MARKDOWN;
        await jest.advanceTimersByTimeAsync(15_000);
        await flush();

        expect(getCurrent()).toEqual({
            source: "fallback",
            queued: false,
            conditions: expect.objectContaining({ met: true }),
        });
        expect(cb).toHaveBeenLastCalledWith(getCurrent());
    });

    test("a status comment that fails to load keeps its payload", async () => {
        const cb = await attachInPayloadMode();

        delete comments["100"];
        await jest.advanceTimersByTimeAsync(15_000);
        await flush();

        expect(cb).not.toHaveBeenCalled();
        expect(getCurrent().source).toBe("payload");
    });

    test("a resolve that started earlier cannot bring the dropped payload back", async () => {
        await attachInPayloadMode();

        // The poll's fetch is still in flight when a focus refresh starts.
        let finishStale;
        global.fetch.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishStale = resolve;
                }),
        );
        const stale = refreshNow();
        comments["100"] = CANCELLED_REPORT_MARKDOWN;
        await refreshNow();
        await flush();
        expect(getCurrent().source).toBe("fallback");

        // The stale fetch lands last, with the payload as it was.
        finishStale({
            ok: true,
            text: () =>
                Promise.resolve(
                    `<form><textarea>${markerFor(WAITING_PAYLOAD)}</textarea></form>`,
                ),
        });
        await stale;
        await flush();
        expect(getCurrent().source).toBe("fallback");
    });

    // GitHub swaps the next pull request in without a reload (the next one of a
    // stack, say) after the URL changes, so the payload read on the URL change
    // was the last pull request's.
    test.each([
        ["a Mergify comment that is no status report", true],
        ["no Mergify comment at all", false],
    ])(
        "a page swapped in with %s drops the last page's payload",
        async (_label, mergifyComment) => {
            const cb = await attachInPayloadMode();

            window.history.pushState({}, "", "/acme/widget/pull/43");
            document.body.innerHTML = "";
            if (mergifyComment) {
                document.body.appendChild(
                    buildTimelineItem({
                        bot: true,
                        commentId: "300",
                        body: MERGE_PROTECTIONS_HTML,
                    }),
                );
                comments["300"] = "# Merge Protections\n\n✅ All good";
            }
            await flush();
            await jest.advanceTimersByTimeAsync(1_000);
            await flush();

            expect(getCurrent()).toEqual({
                source: "fallback",
                queued: false,
                conditions: expect.objectContaining({ met: true }),
            });
            expect(cb).toHaveBeenLastCalledWith(getCurrent());
        },
    );

    test("a later Mergify reply does not hide the status comment's updates", async () => {
        const cb = await attachInPayloadMode();

        // Mergify answers a Refresh click below the status comment.
        document.body.appendChild(
            buildTimelineItem({
                bot: true,
                commentId: "200",
                body: REFRESH_REPLY_HTML,
            }),
        );
        comments["200"] = "> refresh\n\n#### ✅ Pull request refreshed";
        comments["100"] = markerFor({ ...VALID_PAYLOAD, state: "checking" });
        await jest.advanceTimersByTimeAsync(15_000);
        await flush();

        expect(cb).toHaveBeenCalledTimes(1);
        expect(getCurrent()).toEqual({
            source: "payload",
            payload: { ...VALID_PAYLOAD, state: "checking" },
        });
        expect(global.fetch).not.toHaveBeenCalledWith(
            "/acme/widget/issue_comments/200/edit_form",
        );
    });
});
