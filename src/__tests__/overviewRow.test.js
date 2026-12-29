const { TextDecoder } = require("node:util");

// jsdom has none; the browser the extension runs in has one.
global.TextDecoder ??= TextDecoder;

// The status comment's payload the row reads; null for a page without one.
let mockPayload = null;
jest.mock("../mqPayload", () => ({
    ...jest.requireActual("../mqPayload"),
    getCurrent: () =>
        mockPayload && { source: "payload", payload: mockPayload },
}));

const {
    MERGED_MESSAGES,
    buildMergifyRow,
    fetchQueueState,
    placeOverviewRows,
    resetQueueState,
    updateAllMergifyRows,
} = require("../queue");

const RECOMMENDED =
    '<section aria-label="Recommended action"><ul><li><div data-testid="for-you-item-title">Ready to merge</div></li></ul></section>';
const STRIP =
    '<div id="strip"><section aria-label="Merge status"></section></div>';
const COMPOSER =
    '<form><textarea id="new_comment_field"></textarea><div id="partial-new-comment-form-actions"><button type="button">Comment</button></div></form>';
const MERGIFY_AUTHOR = `<script type="application/json" data-target="react-app.embeddedData">${JSON.stringify(
    {
        payload: {
            pullRequestsLayoutRoute: {
                pullRequest: { author: { login: "mergify[bot]" } },
            },
        },
    },
)}</script>`;

const leaf = (description, match) => ({
    description,
    match,
    subconditions: [],
});
const WAITING = {
    version: 1,
    state: "waiting",
    queue_rule_name: null,
    queued_at: null,
    estimated_time_of_merge: null,
    speculative_check_pr: null,
    required_conditions: [],
};
const CHECKING = {
    ...WAITING,
    state: "checking",
    speculative_check_pr: 77,
    required_conditions: [leaf("check-success = ci", false)],
};

// The pull request's "Mergify Merge Queue" check, its summary carrying the
// queue conditions; no conditions, no check.
function mockCheck(conditions) {
    const summary = Buffer.from(
        JSON.stringify({ ...WAITING, required_conditions: conditions ?? [] }),
    ).toString("base64url");
    const title = conditions?.every((c) => c.match)
        ? "Merge queue is ready"
        : "Waiting for queue conditions to match";
    global.fetch = jest.fn(async (url) => ({
        ok: true,
        json: async () => ({ statusChecks: [] }),
        text: async () => {
            if (!conditions) return "";
            return String(url).endsWith("/checks")
                ? '<a href="?check_run_id=999"><span>Mergify Merge Queue</span></a>'
                : `<h2>${title}</h2><span itemprop="mergify.v1.${summary}"></span>`;
        },
    }));
}

const card = () => document.querySelector(".Card__hashed");
const row = () => card().querySelector("[data-mergify-merge-box-row]");
const toggle = () => row().querySelector("[data-mergify-conditions-toggle]");
const body = () => row().querySelector("[data-mergify-conditions-body]");

async function draw({
    status = "pullOpened",
    payload = null,
    conditions = null,
    recommended = RECOMMENDED,
    page = "",
} = {}) {
    mockPayload = payload;
    document.body.innerHTML = `<span data-status="${status}"></span>${page}<div class="Card__hashed">${recommended}${STRIP}</div>`;
    mockCheck(conditions);
    await fetchQueueState();
    card().append(buildMergifyRow("overview"));
    placeOverviewRows(card());
    updateAllMergifyRows();
}

const drawn = () => ({
    title: row().querySelector("h3").textContent,
    summary: row().querySelector("[data-mergify-conditions-summary]")
        .textContent,
    buttons: Array.from(
        row().querySelectorAll("button:not([data-mergify-conditions-toggle])"),
        (button) => button.getAttribute("aria-label") ?? button.textContent,
    ),
});

const order = () =>
    Array.from(card().children, (el) =>
        el === row() ? "Mergify" : (el.getAttribute("aria-label") ?? el.id),
    );

beforeEach(() => {
    window.history.replaceState({}, "", "/acme/widget/pull/42");
    resetQueueState();
});

afterEach(() => {
    resetQueueState();
    mockPayload = null;
    document.body.innerHTML = "";
});

const MERGED = RECOMMENDED.replace("Ready to merge", "Merged");
const ADD = ["Refresh", "Add to merge queue"];
const REMOVE = ["Refresh", "Remove from merge queue"];

describe("the Overview page's summary card", () => {
    test.each([
        ["no queue state", {}, "Mergify", "Queue · Logs", ADD],
        [
            "queue conditions met",
            { conditions: [leaf("label = a", true)] },
            "Queue conditions met",
            "Ready to enter the merge queue · Queue · Logs",
            ADD,
        ],
        [
            "queue conditions waiting",
            { conditions: [leaf("label = a", false)] },
            "Waiting for queue conditions",
            "1 label missing · Show conditions · Queue · Logs",
            ADD,
        ],
        [
            "queue conditions that can't match",
            { conditions: [leaf("files ~= ^docs/", false)] },
            "Queue conditions can't match",
            "files outside the rule · Show conditions · Queue · Logs",
            ADD,
        ],
        [
            "a queue request held out of the queue",
            {
                payload: {
                    ...WAITING,
                    queue_request_hold: { kind: "updated_head" },
                },
            },
            "Waiting for the updated pull request to be evaluated",
            "Mergify updated its branch · its queue conditions are read again on the new commit · Queue · Logs",
            ["Refresh", "Cancel queue request"],
        ],
        [
            "a queued pull request",
            { payload: CHECKING },
            "In the merge queue",
            "1 check expected · Show conditions · Queue · Logs",
            REMOVE,
        ],
        [
            "a queued pull request, its merge conditions met",
            {
                payload: {
                    ...CHECKING,
                    required_conditions: [leaf("check-success = ci", true)],
                },
            },
            "In the merge queue",
            "Merge conditions met · Checks run in draft pull request #77 · Queue · Logs",
            REMOVE,
        ],
        [
            "a paused queue",
            {
                payload: {
                    ...CHECKING,
                    state: "paused",
                    speculative_check_pr: null,
                },
            },
            "Merge queue paused",
            "Checks suspended · Queue · Logs",
            REMOVE,
        ],
        [
            "a frozen queue",
            { payload: { ...CHECKING, state: "frozen" } },
            "Merge queue frozen",
            "A freeze holds the queue · Checks run in draft pull request #77 · Queue · Logs",
            REMOVE,
        ],
        [
            "a bisected batch",
            { payload: { ...CHECKING, state: "bisecting" } },
            "Bisecting a failed batch",
            "Finding the pull request that broke it · Checks run in draft pull request #77 · Queue · Logs",
            REMOVE,
        ],
        [
            "a removed pull request",
            {
                payload: {
                    ...WAITING,
                    state: "dequeued",
                    dequeue_reason: {
                        label: "checks failed",
                        message: "The merge queue checks failed",
                        checks: ["ci"],
                        conditions: [leaf("check-success = ci", false)],
                    },
                },
            },
            "Removed from the merge queue",
            "The merge queue checks failed · activity log · Show conditions · Queue · Logs",
            ADD,
        ],
        ["a draft", { status: "draft" }, "Mergify", "Queue · Logs", ADD],
        [
            "a closed pull request",
            { status: "pullClosed" },
            "Mergify",
            "Queue · Logs",
            [],
        ],
        [
            "a merge GitHub's own row tells",
            {
                status: "pullMerged",
                payload: { ...WAITING, state: "merged" },
                recommended: MERGED,
            },
            "Mergify",
            "Queue · Logs",
            [],
        ],
        [
            "a merge no row of GitHub's tells",
            {
                status: "pullMerged",
                payload: { ...WAITING, state: "merged" },
            },
            "Merged by the merge queue",
            `${MERGED_MESSAGES[42 % MERGED_MESSAGES.length]} · Queue · Logs`,
            [],
        ],
        [
            "a merge by Mergify without a status comment",
            {
                status: "pullMerged",
                recommended: MERGED.replace(
                    "<ul>",
                    '<ul><a href="/mergify[bot]"></a>',
                ),
            },
            "Mergify",
            `${MERGED_MESSAGES[42 % MERGED_MESSAGES.length]} · Queue · Logs`,
            [],
        ],
        [
            "a batch pull request",
            { status: "draft", page: MERGIFY_AUTHOR },
            "Mergify",
            "Queue · Logs",
            [],
        ],
    ])(
        "draws %s as one Mergify row above the Checks strip",
        async (_state, page, title, summary, buttons) => {
            await draw(page);

            expect(order()).toEqual(["Recommended action", "Mergify", "strip"]);
            expect(drawn()).toEqual({ title, summary, buttons });
            expect(
                row().querySelector('a[href="https://dashboard.mergify.com"]')
                    .title,
            ).toBe("Open Mergify dashboard");
        },
    );

    test("draws a click on the queue button as one Mergify row above the Checks strip", async () => {
        await draw({ conditions: [leaf("label = a", true)], page: COMPOSER });

        row().querySelector("[data-mergify-queue-btn]").click();

        expect(document.querySelector("textarea").value).toBe(
            "@mergifyio queue",
        );
        expect(order()).toEqual(["Recommended action", "Mergify", "strip"]);
        expect(drawn()).toMatchObject({
            title: "Joining the merge queue…",
            summary: "Waiting for the queue to take it · Queue · Logs",
        });
    });

    test("Refresh is an icon named by its tooltip and posts the command", async () => {
        await draw({ page: COMPOSER });
        const refresh = row().querySelector('[aria-label="Refresh"]');

        expect(refresh.title).toBe("Refresh");
        expect(refresh.textContent).toBe("");
        refresh.click();

        expect(document.querySelector("textarea").value).toBe(
            "@mergifyio refresh",
        );
    });

    test("folds the conditions until a click, then keeps them as the reader left them", async () => {
        await draw({ conditions: [leaf("files ~= ^docs/", false)] });
        expect(body().hidden).toBe(true);
        expect(toggle().getAttribute("aria-expanded")).toBe("false");

        toggle().click();
        expect(body().hidden).toBe(false);
        expect(toggle().textContent).toBe("Hide conditions");
        expect(toggle().getAttribute("aria-expanded")).toBe("true");

        // The conditions move, and the row is drawn again.
        const before = body();
        mockCheck([leaf("label = a", false)]);
        await fetchQueueState();
        updateAllMergifyRows();
        expect(body()).not.toBe(before);
        expect(body().hidden).toBe(false);

        toggle().click();
        mockCheck([leaf("label = b", false)]);
        await fetchQueueState();
        updateAllMergifyRows();
        expect(body().hidden).toBe(true);
    });

    test("touches nothing while nothing changes, a click on the conditions included", async () => {
        await draw({ conditions: [leaf("label = a", false)] });
        toggle().click();

        const observer = new MutationObserver(() => {});
        observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
        });
        updateAllMergifyRows();
        await fetchQueueState();
        updateAllMergifyRows();

        expect(observer.takeRecords()).toHaveLength(0);
        observer.disconnect();
    });

    test.each([
        ["another pull request", "/acme/widget/pull/43"],
        ["the same number in another repository", "/acme/gadget/pull/42"],
    ])(
        "keeps its state while its sources say nothing, and drops it on %s",
        async (_name, path) => {
            await draw({ conditions: [leaf("label = a", false)] });

            // The queue takes the pull request before its status comment says so.
            global.fetch = jest.fn(async (url) => ({
                ok: true,
                text: async () =>
                    String(url).endsWith("/checks")
                        ? '<a href="?check_run_id=999"><span>Mergify Merge Queue</span></a>'
                        : "<h2>In merge queue</h2>",
            }));
            await fetchQueueState();
            updateAllMergifyRows();
            expect(drawn()).toMatchObject({
                title: "Waiting for queue conditions",
                buttons: REMOVE,
            });

            window.history.replaceState({}, "", path);
            resetQueueState();
            updateAllMergifyRows();
            expect(drawn()).toEqual({
                title: "Mergify",
                summary: "Queue · Logs",
                buttons: ADD,
            });
        },
    );

    test("puts the note on GitHub's block between that block and the row, and leaves them there", async () => {
        await draw({
            conditions: [leaf("label = a", false)],
            recommended: RECOMMENDED.replace(
                "Ready to merge",
                "Cannot update this protected ref.",
            ),
        });

        const note = card().children[1];
        expect(note.hasAttribute("data-mergify-manual-merge-note")).toBe(true);
        expect(card().children[2]).toBe(row());

        // React draws GitHub's section again, after them.
        document.querySelector("#strip").before(card().firstElementChild);
        placeOverviewRows(card());
        expect(Array.from(card().children).slice(1, 3)).toEqual([note, row()]);
    });
});
