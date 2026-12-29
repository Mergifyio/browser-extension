const {
    MergifyCache,
    StackContextCache,
    sweepLocalStorage,
    injectRowIntoMergeBox,
    isPullRequestOpen,
    isPullRequestDraft,
    isPullRequestQueued,
    resetQueueState,
    findLastMergifyCommand,
    deriveQueueButtonState,
    wasMergedByMergify,
    getMergedMessage,
    MERGED_MESSAGES,
    isMergifyEnabledOnTheRepo,
    getMergifyConfigurationStatus,
    isMergifyBotComment,
    parseRevisionMarker,
    REVISION_MARKER_PREFIX,
    MARKER_SUFFIX,
    buildContextPanel,
    injectContextPanel,
    renderMergifyContext,
    clearCommentsCache,
    updateMergifyRow,
} = require("../mergify");
const {
    CANCELLED_REPORT_HTML,
    classicComment,
    loadFixture,
    injectFixtureInDOM,
    injectEraFixtureInDOM,
    overviewComment,
    renderedCommand,
} = require("./utils");

describe("MergifyCache", () => {
    beforeEach(() => {
        localStorage.clear();
        jest.spyOn(Date, "now").mockImplementation(() => 1000);

        const mockFetch = jest.fn().mockResolvedValue({
            text: jest.fn().mockResolvedValue(loadFixture("searchConfigFound")),
        });
        global.fetch = mockFetch;
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("should return null if the cache is empty", () => {
        const mergifyCache = new MergifyCache();
        expect(mergifyCache.get("foo", "my-repo")).toBeNull();
    });

    it("should return the cache", () => {
        const mergifyCache = new MergifyCache();
        mergifyCache.update("foo", "my-repo", true);
        expect(mergifyCache.get("foo", "my-repo")).toBe(true);
    });

    it("should use proper keys", () => {
        const mergifyCache = new MergifyCache();
        mergifyCache.update("org1", "repo1", 1);
        mergifyCache.update("org1", "repo2", 2);
        mergifyCache.update("org2", "repo1", 3);

        expect(mergifyCache.get("org1", "repo1")).toBe(1);
        expect(mergifyCache.get("org1", "repo2")).toBe(2);
        expect(mergifyCache.get("org2", "repo1")).toBe(3);
    });

    it("should expire cache entries", () => {
        const mergifyCache = new MergifyCache(500); // 500ms expiration
        mergifyCache.update("foo", "my-repo", true);

        expect(mergifyCache.get("foo", "my-repo")).toBe(true);

        // Advance time beyond expiration
        Date.now.mockImplementation(() => 1501);

        expect(mergifyCache.get("foo", "my-repo")).toBeNull();
    });

    it("should handle invalid JSON in cache", () => {
        const mergifyCache = new MergifyCache();
        const key = mergifyCache.key("foo", "my-repo");
        localStorage.setItem(key, "not-valid-json");

        const consoleSpy = jest
            .spyOn(console, "error")
            .mockImplementation(() => {});

        expect(mergifyCache.get("foo", "my-repo")).toBeNull();
        expect(consoleSpy).toHaveBeenCalled();

        consoleSpy.mockRestore();
    });
});

describe("injectRowIntoMergeBox", () => {
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("injects into the new merge-status sidebar (Primer dialog)", () => {
        // Mirrors the markup GitHub renders for the new sidebar: the
        // border-container lives in a top-level <div role="dialog">,
        // not under [data-testid="mergebox-partial"].
        document.body.innerHTML = `
            <div role="dialog" aria-modal="true">
                <div class="MergeBox-module__mergePartialContainer__MTXP9">
                    <div data-testid="mergebox-border-container">
                        <section aria-label="Checks"></section>
                        <section aria-label="Draft state"></section>
                    </div>
                </div>
            </div>`;

        const injected = injectRowIntoMergeBox();

        expect(injected).toBe(true);
        const row = document.querySelector("[data-mergify-merge-box-row]");
        expect(row).not.toBeNull();
        // Row is appended at the bottom of the new sidebar's section container.
        const container = document.querySelector(
            '[data-testid="mergebox-border-container"]',
        );
        expect(container.lastElementChild).toBe(row);
    });

    it('does not collide with GitHub\'s native <section id="mergify"> sub-section', () => {
        document.body.innerHTML = `
            <div data-testid="mergebox-border-container">
                <section id="mergify" aria-label="Mergify">native app section</section>
                <section aria-label="Checks"></section>
            </div>`;

        const injected = injectRowIntoMergeBox();

        expect(injected).toBe(true);
        const ourRow = document.querySelector("[data-mergify-merge-box-row]");
        expect(ourRow).not.toBeNull();
        expect(ourRow.tagName).toBe("DIV");
        // The native section is untouched and still present.
        const nativeSection = document.querySelector("section#mergify");
        expect(nativeSection).not.toBeNull();
    });

    it("falls back to the legacy mergebox-partial / .border.rounded-2 anchor", () => {
        document.body.innerHTML = `
            <div data-testid="mergebox-partial">
                <div class="border rounded-2 borderColor-default">
                    <section aria-label="Checks"></section>
                </div>
            </div>`;

        const injected = injectRowIntoMergeBox();

        expect(injected).toBe(true);
        expect(
            document.querySelector("[data-mergify-merge-box-row]"),
        ).not.toBeNull();
    });

    describe("in the Overview page's summary card", () => {
        // GitHub's Overview page: no merge box until its Merge status panel
        // is opened, a summary card holding GitHub's Merge button instead.
        const RECOMMENDED =
            '<section aria-label="Recommended action"><ul><li>Ready to merge</li></ul></section>';
        const STRIP =
            '<div id="strip"><section aria-label="Merge status"></section></div>';

        function summaryCard(...sections) {
            document.body.innerHTML = `<div class="Card__hashed">${sections.join("")}</div>`;
            return document.querySelector(".Card__hashed");
        }

        const order = (card) =>
            Array.from(card.children, (el) =>
                el.hasAttribute("data-mergify-merge-box-row")
                    ? "Mergify"
                    : (el.getAttribute("aria-label") ?? el.id),
            );

        it("goes between GitHub's recommended action and its strip", () => {
            const card = summaryCard(RECOMMENDED, STRIP);

            expect(injectRowIntoMergeBox()).toBe(true);

            expect(order(card)).toEqual([
                "Recommended action",
                "Mergify",
                "strip",
            ]);
            expect(
                card.children[1].getAttribute("data-mergify-merge-box-row"),
            ).toBe("default");
        });

        it("goes after the recommended action when the card has no strip", () => {
            const card = summaryCard(RECOMMENDED);

            injectRowIntoMergeBox();

            expect(order(card)).toEqual(["Recommended action", "Mergify"]);
        });

        it.each([
            // A closed pull request's card: its section is its only child,
            // and React puts it back after the row.
            [
                "its section after the row",
                (card) => card.append(card.querySelector("section")),
                ["Recommended action", "Mergify"],
                [RECOMMENDED],
            ],
            [
                "its strip before the row",
                (card) =>
                    card.firstElementChild.after(card.querySelector("#strip")),
                ["Recommended action", "Mergify", "strip"],
                [RECOMMENDED, STRIP],
            ],
            [
                "a strip the card did not have",
                (card) => card.insertAdjacentHTML("beforeend", STRIP),
                ["Recommended action", "Mergify", "strip"],
                [RECOMMENDED],
            ],
        ])(
            "keeps its place when GitHub draws %s",
            (_what, redraw, expected, sections) => {
                const card = summaryCard(...sections);
                injectRowIntoMergeBox();
                const row = card.querySelector("[data-mergify-merge-box-row]");
                redraw(card);

                expect(injectRowIntoMergeBox()).toBe(false);

                expect(order(card)).toEqual(expected);
                expect(card.children[1]).toBe(row);
            },
        );

        it("is left alone once it is in place", () => {
            summaryCard(RECOMMENDED, STRIP);
            injectRowIntoMergeBox();

            const observer = new MutationObserver(() => {});
            observer.observe(document.body, { childList: true, subtree: true });
            injectRowIntoMergeBox();

            expect(observer.takeRecords()).toHaveLength(0);
            observer.disconnect();
        });

        it("ends on the queue button, Mergify's brand and links first", () => {
            const card = summaryCard(RECOMMENDED, STRIP);
            injectRowIntoMergeBox();

            const labels = () =>
                Array.from(
                    card.querySelectorAll(
                        "[data-mergify-merge-box-row] :is(a, button)",
                    ),
                    (el) => el.textContent.trim(),
                );
            const expected = [
                "Mergify",
                "Queue",
                "Logs",
                "Refresh",
                "Add to merge queue",
            ];
            expect(labels()).toEqual(expected);

            // Rebuilt in place, as when the queue's status comment appears.
            const row = card.querySelector("[data-mergify-merge-box-row]");
            row.dataset.mergifyShape = "rich";
            updateMergifyRow(row);
            expect(card.querySelector("[data-mergify-merge-box-row]")).not.toBe(
                row,
            );
            expect(labels()).toEqual(expected);
        });
    });

    it("returns false when no merge box is present", () => {
        document.body.innerHTML = "<div></div>";

        expect(injectRowIntoMergeBox()).toBe(false);
        expect(
            document.querySelector("[data-mergify-merge-box-row]"),
        ).toBeNull();
    });

    it("injects into every anchor when several variants coexist on the page", () => {
        document.body.innerHTML = `
            <div role="dialog" aria-modal="true">
                <div data-testid="mergebox-border-container">
                    <section aria-label="Checks"></section>
                </div>
            </div>
            <div data-testid="mergebox-partial">
                <div class="border rounded-2 borderColor-default">
                    <section aria-label="Checks"></section>
                </div>
            </div>
            <div class="mergeability-details"></div>`;

        expect(injectRowIntoMergeBox()).toBe(true);

        expect(
            document.querySelectorAll("[data-mergify-merge-box-row]").length,
        ).toBe(3);
        expect(
            document
                .querySelector('[data-testid="mergebox-border-container"]')
                .querySelector("[data-mergify-merge-box-row]"),
        ).not.toBeNull();
        expect(
            document
                .querySelector('[data-testid="mergebox-partial"]')
                .querySelector("[data-mergify-merge-box-row]"),
        ).not.toBeNull();
        expect(
            document
                .querySelector(".mergeability-details")
                .querySelector("[data-mergify-merge-box-row]"),
        ).not.toBeNull();
    });

    it("is idempotent per anchor when called repeatedly", () => {
        document.body.innerHTML = `
            <div data-testid="mergebox-border-container">
                <section aria-label="Checks"></section>
            </div>`;

        injectRowIntoMergeBox();
        injectRowIntoMergeBox();
        injectRowIntoMergeBox();

        expect(
            document.querySelectorAll("[data-mergify-merge-box-row]").length,
        ).toBe(1);
    });

    it("treats mergebox-border-container inside mergebox-partial as the default variant", () => {
        // Recent GitHub deploys put [data-testid="mergebox-border-container"]
        // on the bottom merge box's inner wrapper too. That should NOT
        // trigger the sidebar layout.
        document.body.innerHTML = `
            <div data-testid="mergebox-partial">
                <div data-testid="mergebox-border-container">
                    <section aria-label="Checks"></section>
                </div>
            </div>`;

        injectRowIntoMergeBox();

        const row = document.querySelector("[data-mergify-merge-box-row]");
        expect(row).not.toBeNull();
        expect(row.getAttribute("data-mergify-merge-box-row")).toBe("default");
        expect(row.className).toContain("bgColor-muted");
    });

    it("uses the sidebar variant for the new merge-status sidebar", () => {
        document.body.innerHTML = `
            <div role="dialog" aria-modal="true">
                <div data-testid="mergebox-border-container">
                    <section aria-label="Checks"></section>
                </div>
            </div>
            <div data-testid="mergebox-partial">
                <div class="border rounded-2 borderColor-default">
                    <section aria-label="Checks"></section>
                </div>
            </div>`;

        injectRowIntoMergeBox();

        const sidebarRow = document
            .querySelector('[data-testid="mergebox-border-container"]')
            .querySelector("[data-mergify-merge-box-row]");
        const legacyRow = document
            .querySelector('[data-testid="mergebox-partial"]')
            .querySelector("[data-mergify-merge-box-row]");

        expect(sidebarRow.getAttribute("data-mergify-merge-box-row")).toBe(
            "sidebar",
        );
        // Sidebar variant: no muted background, top + bottom border rules
        // matching GitHub's sub-section style, column layout, larger top margin.
        expect(sidebarRow.className).toBe(
            "border-top border-bottom color-border-subtle",
        );
        expect(sidebarRow.style.flexDirection).toBe("column");
        expect(sidebarRow.style.marginTop).not.toBe("");

        // First line: action buttons only.
        const [firstLine, secondLine] = sidebarRow.children;
        expect(firstLine.querySelector("button")).not.toBeNull();
        expect(
            firstLine.querySelector('a[href="https://dashboard.mergify.com"]'),
        ).toBeNull();

        // Second line: queue + logs at the start (left), Mergify brand at
        // the end (right).
        expect(secondLine.style.justifyContent).toBe("space-between");
        const secondLineLinks =
            secondLine.firstElementChild.querySelectorAll("a");
        expect(secondLineLinks[0].textContent).toBe("Queue");
        expect(secondLineLinks[1].textContent).toBe("Logs");
        const brandLink = secondLine.querySelector(
            'a[href="https://dashboard.mergify.com"]',
        );
        expect(brandLink).not.toBeNull();
        expect(secondLine.lastElementChild).toBe(brandLink);

        expect(legacyRow.getAttribute("data-mergify-merge-box-row")).toBe(
            "default",
        );
        expect(legacyRow.className).toContain("bgColor-muted");
        // Default variant keeps queue + logs + brand on a single info block.
        const legacyInfo = legacyRow.querySelector(
            'a[href="https://dashboard.mergify.com"]',
        ).parentElement;
        expect(legacyInfo.style.marginLeft).toBe("auto");
    });
});

describe("isPullRequestOpen", () => {
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("should detect open PR via data-status=pullOpened attribute", () => {
        document.body.innerHTML = '<span data-status="pullOpened">Open</span>';

        expect(isPullRequestOpen()).toBe(true);
    });

    it("should detect draft PR via data-status=draft attribute", () => {
        document.body.innerHTML = '<span data-status="draft">Draft</span>';

        expect(isPullRequestOpen()).toBe(true);
    });

    it("should detect closed PR via data-status=pullClosed attribute", () => {
        document.body.innerHTML =
            '<span data-status="pullClosed">Closed</span>';

        expect(isPullRequestOpen()).toBe(false);
    });

    it("should detect merged PR via data-status=pullMerged attribute", () => {
        document.body.innerHTML =
            '<span data-status="pullMerged">Merged</span>';

        expect(isPullRequestOpen()).toBe(false);
    });

    it("should prefer data-status over legacy span.State", () => {
        document.body.innerHTML =
            '<span data-status="pullOpened">Open</span>' +
            '<span class="State" title="Status: Closed">Closed</span>';

        expect(isPullRequestOpen()).toBe(true);
    });

    it("should detect closed PR via legacy span.State when no data-status", () => {
        document.body.innerHTML =
            '<span class="State" title="Status: Closed">Closed</span>';

        expect(isPullRequestOpen()).toBe(false);
    });

    it("should assume open when no status element is found", () => {
        document.body.innerHTML = "<div>No status here</div>";

        expect(isPullRequestOpen()).toBe(true);
    });

    it("should assume open when legacy span.State has no parseable title", () => {
        const consoleSpy = jest
            .spyOn(console, "warn")
            .mockImplementation(() => {});

        document.body.innerHTML =
            '<span class="State" title="Malformed">Badge</span>';

        expect(isPullRequestOpen()).toBe(true);
        expect(consoleSpy).toHaveBeenCalledWith(
            "Can't find pull request status",
        );

        consoleSpy.mockRestore();
    });
});

describe("isPullRequestDraft", () => {
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("should detect draft PR via data-status=draft attribute", () => {
        document.body.innerHTML = '<span data-status="draft">Draft</span>';
        expect(isPullRequestDraft()).toBe(true);
    });

    it("should detect draft PR via legacy span.State title", () => {
        document.body.innerHTML =
            '<span class="State" title="Status: Draft">Draft</span>';
        expect(isPullRequestDraft()).toBe(true);
    });

    it("should return false for an open PR", () => {
        document.body.innerHTML = '<span data-status="pullOpened">Open</span>';
        expect(isPullRequestDraft()).toBe(false);
    });

    it("should return false for an open legacy span.State", () => {
        document.body.innerHTML =
            '<span class="State" title="Status: Open">Open</span>';
        expect(isPullRequestDraft()).toBe(false);
    });

    it("should ignore a cross-referenced PR's legacy draft badge when the viewed PR has a data-status pill", () => {
        // A queued PR's timeline references its draft batch PR, whose state
        // renders as a legacy span.State badge (github_dom_2026_07 queued page).
        document.body.innerHTML =
            '<span data-status="pullOpened">Open</span>' +
            '<span class="State" title="Status: Draft">Draft</span>';
        expect(isPullRequestDraft()).toBe(false);
    });

    it("should return false when no status element is found", () => {
        document.body.innerHTML = "<div>No status here</div>";
        expect(isPullRequestDraft()).toBe(false);
    });
});

describe("isPullRequestQueued", () => {
    afterEach(() => {
        document.body.innerHTML = "";
        resetQueueState();
    });

    it("should return false when no Checks section exists", () => {
        document.body.innerHTML = "<div>No checks here</div>";
        expect(isPullRequestQueued()).toBe(false);
    });

    it("should return true when check says 'In merge queue'", () => {
        document.body.innerHTML = `
            <section aria-label="Checks">
                <ul>
                    <li>
                        <span>Mergify Merge Queue</span>
                        <span>— In merge queue</span>
                    </li>
                </ul>
            </section>
        `;
        expect(isPullRequestQueued()).toBe(true);
    });

    it("should return true when check says 'Running merge queue checks'", () => {
        document.body.innerHTML = `
            <section aria-label="Checks">
                <ul>
                    <li>
                        <span>Mergify Merge Queue</span>
                        <span>— Running merge queue checks</span>
                    </li>
                </ul>
            </section>
        `;
        expect(isPullRequestQueued()).toBe(true);
    });

    it("should return true when check says 'Queued for merge'", () => {
        document.body.innerHTML = `
            <section aria-label="Checks">
                <ul>
                    <li>
                        <span>Mergify Merge Queue</span>
                        <span>— Queued for merge</span>
                    </li>
                </ul>
            </section>
        `;
        expect(isPullRequestQueued()).toBe(true);
    });

    it("should return false when check says 'conditions are under evaluation'", () => {
        document.body.innerHTML = `
            <section aria-label="Checks">
                <ul>
                    <li>
                        <svg class="prc-Spinner-SpinnerAnimation-tutJZ"></svg>
                        <span>Mergify Merge Queue</span>
                        <span>— Your merge queue conditions are under evaluation</span>
                    </li>
                </ul>
            </section>
        `;
        expect(isPullRequestQueued()).toBe(false);
    });

    it("should return false when check says 'Waiting for queue conditions to match'", () => {
        document.body.innerHTML = `
            <section aria-label="Checks">
                <ul>
                    <li>
                        <svg class="octicon octicon-square-fill"></svg>
                        <span>Mergify Merge Queue</span>
                        <span>— Waiting for queue conditions to match</span>
                    </li>
                </ul>
            </section>
        `;
        expect(isPullRequestQueued()).toBe(false);
    });

    it("should return false when no Mergify Merge Queue check exists", () => {
        document.body.innerHTML = `
            <section aria-label="Checks">
                <ul>
                    <li>
                        <svg class="octicon octicon-check-circle-fill"></svg>
                        <span>CI / build</span>
                    </li>
                </ul>
            </section>
        `;
        expect(isPullRequestQueued()).toBe(false);
    });
});

// A timeline of the comments given oldest first, as each view renders it: the
// Overview page lists the newest first.
const TIMELINES = {
    classic: (comments) => comments.map(classicComment).join(""),
    Overview: (comments) => comments.map(overviewComment).reverse().join(""),
};

function showTimeline(view, ...comments) {
    document.body.innerHTML = TIMELINES[view](comments);
}

describe("findLastMergifyCommand", () => {
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("should return null when no command comments exist", () => {
        document.body.innerHTML = "<div>No comments</div>";
        expect(findLastMergifyCommand()).toBeNull();
    });

    describe.each(Object.keys(TIMELINES))("on the %s view", (view) => {
        it.each(["queue", "dequeue"])("finds the %s command", (command) => {
            showTimeline(view, { id: 100, body: renderedCommand(command) });
            expect(findLastMergifyCommand()).toEqual({
                command,
                acknowledged: false,
            });
        });

        it("returns the most recent command", () => {
            showTimeline(
                view,
                { id: 100, body: renderedCommand("queue"), thumbsUp: true },
                { id: 200, body: renderedCommand("dequeue") },
            );
            expect(findLastMergifyCommand()).toEqual({
                command: "dequeue",
                acknowledged: false,
            });
        });

        it("reads Mergify's 👍 on the command", () => {
            showTimeline(view, {
                id: 100,
                body: renderedCommand("queue"),
                thumbsUp: true,
            });
            expect(findLastMergifyCommand()).toEqual({
                command: "queue",
                acknowledged: true,
            });
        });

        it("reads the deprecated requeue alias as queue", () => {
            showTimeline(view, { id: 100, body: renderedCommand("requeue") });
            expect(findLastMergifyCommand()).toEqual({
                command: "queue",
                acknowledged: false,
            });
        });

        it("reads the trigger written as the URL of Mergify's account", () => {
            showTimeline(view, {
                id: 100,
                body: '<p dir="auto"><a href="https://github.com/Mergifyio">https://github.com/Mergifyio</a> queue</p>',
            });
            expect(findLastMergifyCommand()).toEqual({
                command: "queue",
                acknowledged: false,
            });
        });

        // The engine strips them before matching.
        it.each([
            ["a zero-width space", "​"],
            ["a word joiner", "⁠"],
        ])("reads a command behind %s", (_label, lead) => {
            showTimeline(view, {
                id: 100,
                body: renderedCommand("dequeue", lead),
            });
            expect(findLastMergifyCommand()).toEqual({
                command: "dequeue",
                acknowledged: false,
            });
        });

        it("reads a command with an invisible character after the trigger", () => {
            showTimeline(view, {
                id: 100,
                body: renderedCommand("dequeue").replace(
                    "</a> ",
                    "</a>\u2060 ",
                ),
            });
            expect(findLastMergifyCommand()).toEqual({
                command: "dequeue",
                acknowledged: false,
            });
        });

        it("skips a code span behind an invisible character", () => {
            showTimeline(view, {
                id: 100,
                body: '<p dir="auto">​<code class="notranslate">@mergifyio queue</code></p>',
            });
            expect(findLastMergifyCommand()).toBeNull();
        });

        it("skips a comment naming the command mid-sentence for the command before it", () => {
            showTimeline(
                view,
                { id: 100, body: renderedCommand("queue"), thumbsUp: true },
                {
                    id: 200,
                    body: '<p dir="auto">Should I post <code class="notranslate">@mergifyio queue</code> again?</p>',
                },
            );
            expect(findLastMergifyCommand()).toEqual({
                command: "queue",
                acknowledged: true,
            });
        });

        it("reads a command whatever follows it", () => {
            showTimeline(view, {
                id: 100,
                body: `${renderedCommand("dequeue")}
<p dir="auto">${"Ready once the release notes are in. ".repeat(5)}</p>`,
            });
            expect(findLastMergifyCommand()).toEqual({
                command: "dequeue",
                acknowledged: false,
            });
        });

        // A comment whose markdown does not start with the trigger, so the
        // engine does not run it, though its text does.
        it.each([
            [
                "a quote reply",
                `<blockquote>
${renderedCommand("queue")}
</blockquote>
<p dir="auto">Why is this not queued yet? ${"It has been approved for an hour. ".repeat(4)}</p>`,
            ],
            [
                "a code span",
                '<p dir="auto"><code class="notranslate">@mergifyio queue</code> does nothing here?</p>',
            ],
            [
                "a list item",
                `<ul dir="auto">
<li><a class="user-mention notranslate" data-hovercard-type="organization" href="https://github.com/Mergifyio">@Mergifyio</a> queue</li>
</ul>`,
            ],
            [
                "a code block",
                `<pre class="notranslate"><code class="notranslate">@mergifyio queue
</code></pre>`,
            ],
        ])("skips the command in %s", (_label, body) => {
            showTimeline(view, { id: 100, body });
            expect(findLastMergifyCommand()).toBeNull();
        });

        it("skips Mergify's cancelled-request hint", () => {
            showTimeline(
                view,
                { id: 100, body: renderedCommand("queue"), thumbsUp: true },
                {
                    id: 200,
                    author: "/apps/mergify",
                    body: CANCELLED_REPORT_HTML,
                },
            );
            expect(findLastMergifyCommand()).toEqual({
                command: "queue",
                acknowledged: true,
            });
        });

        it("skips Mergify's own comment even when it opens with the command", () => {
            showTimeline(view, {
                id: 100,
                author: "/apps/mergify",
                body: '<p dir="auto">@mergifyio queue was cancelled by a push.</p>',
            });
            expect(findLastMergifyCommand()).toBeNull();
        });
    });

    // The engine runs a command from a comment only (issue_comment events).
    it("on the classic view, reads no command from the description, a review or the composer's preview", () => {
        document.body.innerHTML = `
            <div class="TimelineItem js-comment-container">
                <div id="issue-1" class="timeline-comment-group">
                    <div id="pullrequest-1" class="timeline-comment-group">
                        <a class="author Link--primary" href="/someuser">someuser</a>
                        <div class="comment-body markdown-body">${renderedCommand("dequeue")}</div>
                    </div>
                </div>
            </div>
            ${classicComment({ id: 100, body: renderedCommand("queue"), thumbsUp: true })}
            <div class="TimelineItem js-comment-container">
                <div id="pullrequestreview-300" class="timeline-comment-group">
                    <a class="author Link--primary" href="/someuser">someuser</a>
                    <div class="comment-body markdown-body">${renderedCommand("dequeue")}</div>
                </div>
            </div>
            <div id="issuecomment-new">
                <div class="timeline-comment-wrapper timeline-new-comment js-comment-container">
                    <div class="comment-body markdown-body js-preview-body">${renderedCommand("dequeue")}</div>
                </div>
            </div>`;
        expect(findLastMergifyCommand()).toEqual({
            command: "queue",
            acknowledged: true,
        });
    });
});

describe("deriveQueueButtonState", () => {
    beforeEach(() => {
        resetQueueState();
        History.prototype.pushState.call(
            window.history,
            {},
            "",
            "/org/repo/pull/42",
        );
    });

    afterEach(() => {
        document.body.innerHTML = "";
        resetQueueState();
    });

    it("should return 'unqueued' with no commands and no check run", () => {
        document.body.innerHTML = '<span data-status="pullOpened">Open</span>';
        expect(deriveQueueButtonState()).toBe("unqueued");
    });

    it("should return 'queuing' when queue command posted without thumbs up", () => {
        document.body.innerHTML = `
            <span data-status="pullOpened">Open</span>
            ${classicComment({ id: 100, body: renderedCommand("queue") })}
        `;
        expect(deriveQueueButtonState()).toBe("queuing");
    });

    it("should return 'unqueued' when queue command has thumbs up but check run says not queued", () => {
        document.body.innerHTML = `
            <span data-status="pullOpened">Open</span>
            ${classicComment({ id: 100, body: renderedCommand("queue"), thumbsUp: true })}
        `;
        expect(deriveQueueButtonState()).toBe("unqueued");
    });

    it("offers Add to merge queue again after Mergify's cancelled-request hint", () => {
        document.body.innerHTML = `
            <span data-status="pullOpened">Open</span>
            ${TIMELINES.classic([
                { id: 100, body: renderedCommand("queue"), thumbsUp: true },
                {
                    id: 200,
                    author: "/apps/mergify",
                    body: CANCELLED_REPORT_HTML,
                },
            ])}`;
        expect(deriveQueueButtonState()).toBe("unqueued");
    });

    it("should return 'draft' when PR is a draft", () => {
        document.body.innerHTML = '<span data-status="draft">Draft</span>';
        expect(deriveQueueButtonState()).toBe("draft");
    });

    it("should return 'draft' for a draft PR even with a pending queue command", () => {
        document.body.innerHTML = `
            <span data-status="draft">Draft</span>
            ${classicComment({ id: 100, body: renderedCommand("queue") })}
        `;
        expect(deriveQueueButtonState()).toBe("draft");
    });

    it("should return 'draft' from the legacy State badge title", () => {
        document.body.innerHTML =
            '<span class="State" title="Status: Draft">Draft</span>';
        expect(deriveQueueButtonState()).toBe("draft");
    });

    it("should return 'queued' for a draft PR that is already in the queue so it keeps a dequeue button", () => {
        document.body.innerHTML = `
            <span data-status="draft">Draft</span>
            <section aria-label="Checks">
                <ul>
                    <li>
                        <span>Mergify Merge Queue</span>
                        <span>— In merge queue</span>
                    </li>
                </ul>
            </section>
        `;
        expect(deriveQueueButtonState()).toBe("queued");
    });

    it("should return 'merged' when PR merged by Mergify", () => {
        document.body.innerHTML = `
            <span data-status="pullMerged">Merged</span>
            <div class="TimelineItem">
                <a href="/apps/mergify">mergify</a>
                <span>merged commit abc123 into main</span>
            </div>
        `;
        expect(deriveQueueButtonState()).toBe("merged");
    });

    it("should return 'closed' when PR closed by non-Mergify", () => {
        document.body.innerHTML =
            '<span data-status="pullClosed">Closed</span>';
        expect(deriveQueueButtonState()).toBe("closed");
    });
});

describe("wasMergedByMergify", () => {
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("should return true when mergify bot merged the PR", () => {
        document.body.innerHTML = `
            <div class="TimelineItem">
                <a href="/apps/mergify">mergify</a>
                <span>merged commit abc123 into main</span>
            </div>
        `;
        expect(wasMergedByMergify()).toBe(true);
    });

    it("should return false when a human merged the PR", () => {
        document.body.innerHTML = `
            <div class="TimelineItem">
                <a href="/users/jd">jd</a>
                <span>merged commit abc123 into main</span>
            </div>
        `;
        expect(wasMergedByMergify()).toBe(false);
    });

    it("should return false when PR is not merged", () => {
        document.body.innerHTML = `
            <div class="TimelineItem">
                <span>Some other timeline event</span>
            </div>
        `;
        expect(wasMergedByMergify()).toBe(false);
    });

    it("should return false when no timeline items exist", () => {
        document.body.innerHTML = "<div>Empty page</div>";
        expect(wasMergedByMergify()).toBe(false);
    });

    it("on the Overview page, reads who merged from GitHub's summary card", () => {
        // The Overview page (2026-11) has no merge event in its timeline.
        document.body.innerHTML = `
            <div><section aria-label="Recommended action"><ul><li>
                <div>Merged</div>
                <div><a href="/mergify[bot]">mergify[bot]</a> merged in
                <a href="/acme/widget/commit/b1c4825">b1c4825</a></div>
            </li></ul></section></div>`;
        expect(wasMergedByMergify()).toBe(true);

        document
            .querySelector('a[href="/mergify[bot]"]')
            .setAttribute("href", "/jd");
        expect(wasMergedByMergify()).toBe(false);
    });
});

describe("getMergedMessage", () => {
    beforeEach(() => {
        History.prototype.pushState.call(
            window.history,
            {},
            "",
            "/org/repo/pull/42",
        );
    });

    it("should return a message from the MERGED_MESSAGES list", () => {
        const message = getMergedMessage();
        expect(MERGED_MESSAGES).toContain(message);
    });

    it("should return a consistent message for the same PR number", () => {
        const message1 = getMergedMessage();
        const message2 = getMergedMessage();
        expect(message1).toBe(message2);
    });

    it("should return different messages for different PR numbers", () => {
        const message1 = getMergedMessage();

        History.prototype.pushState.call(
            window.history,
            {},
            "",
            "/org/repo/pull/43",
        );
        const message2 = getMergedMessage();

        expect(message1).not.toBe(message2);
    });
});

describe("isMergifyEnabledOnTheRepo caching behavior", () => {
    beforeEach(() => {
        localStorage.clear();
        // Set URL path for pull request data
        History.prototype.pushState.call(
            window.history,
            {},
            "",
            "/cypress-io/cypress/pull/32277",
        );
    });

    afterEach(() => {
        document.body.innerHTML = "";
        localStorage.clear();
    });

    it("should still return true if cache have false and the repo is enabled", () => {
        // Detection itself is covered per DOM era in githubDomContract.test.js;
        // this pins cache-vs-DOM precedence, so any era's enabled page works.
        injectEraFixtureInDOM("github_dom_2025_02", "github_pr_opened");
        const cache = new MergifyCache();
        cache.update("cypress-io", "cypress", false);

        const isEnabled = isMergifyEnabledOnTheRepo(true);
        expect(isEnabled).toBe(true);
    });
});

describe("getMergifyConfigurationStatus", () => {
    beforeEach(() => {
        localStorage.clear();
        // Set URL path for pull request data
        History.prototype.pushState.call(
            window.history,
            {},
            "",
            "/test-org/test-repo/pull/123",
        );
    });

    afterEach(() => {
        localStorage.clear();
        jest.restoreAllMocks();
    });

    it("should return true if configuration is found in cache", async () => {
        const cache = new MergifyCache();
        cache.update("test-org", "test-repo", true);

        const result = await getMergifyConfigurationStatus();
        expect(result).toBe(true);
    });

    it("should return false if configuration is not found in cache and no config files exist", async () => {
        const mockFetch = jest.fn().mockResolvedValue({
            text: jest
                .fn()
                .mockResolvedValue(loadFixture("searchConfigNotFound")),
        });
        global.fetch = mockFetch;

        const result = await getMergifyConfigurationStatus();

        expect(result).toBe(false);
        expect(mockFetch).toHaveBeenCalledWith(
            "/search?q=repo%3Atest-org%2Ftest-repo+%28.mergify.yml+OR+.mergify%2Fconfig.yml+OR+.github%2Fmergify.yml%29&type=code",
        );
    });

    it("should return true if configuration files are found via search", async () => {
        const mockFetch = jest.fn().mockResolvedValue({
            text: jest.fn().mockResolvedValue(loadFixture("searchConfigFound")),
        });
        global.fetch = mockFetch;

        const result = await getMergifyConfigurationStatus();

        expect(result).toBe(true);
        expect(mockFetch).toHaveBeenCalledWith(
            "/search?q=repo%3Atest-org%2Ftest-repo+%28.mergify.yml+OR+.mergify%2Fconfig.yml+OR+.github%2Fmergify.yml%29&type=code",
        );
    });

    it("should update cache when search result differs from cached value", async () => {
        const cache = new MergifyCache();
        cache.update("test-org", "test-repo", false);

        const mockFetch = jest.fn().mockResolvedValue({
            text: jest.fn().mockResolvedValue(loadFixture("searchConfigFound")),
        });
        global.fetch = mockFetch;

        const result = await getMergifyConfigurationStatus();

        expect(result).toBe(true);
        expect(cache.get("test-org", "test-repo")).toBe(true);
    });

    it("should handle malformed HTML response gracefully", async () => {
        const mockFetch = jest.fn().mockResolvedValue({
            text: jest.fn().mockResolvedValue("<html><body></body></html>"),
        });
        global.fetch = mockFetch;

        const result = await getMergifyConfigurationStatus();

        expect(result).toBe(false);
    });

    it("should handle fetch errors gracefully", async () => {
        const mockFetch = jest
            .fn()
            .mockRejectedValue(new Error("Network error"));
        global.fetch = mockFetch;

        await expect(getMergifyConfigurationStatus()).rejects.toThrow(
            "Network error",
        );
    });

    it("should not update cache if cached value matches search result", async () => {
        const cache = new MergifyCache();
        cache.update("test-org", "test-repo", true);

        const mockFetch = jest.fn().mockResolvedValue({
            text: jest.fn().mockResolvedValue(loadFixture("searchConfigFound")),
        });
        global.fetch = mockFetch;

        const result = await getMergifyConfigurationStatus();

        expect(result).toBe(true);
        // fetch should not be called when the cache already holds a value
        expect(mockFetch).not.toHaveBeenCalled();
    });
});

describe("isMergifyBotComment", () => {
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("should return true for a Mergify bot comment", () => {
        injectFixtureInDOM("github_pr_mergify_comment");
        const container = document.querySelector(".TimelineItem");
        expect(isMergifyBotComment(container)).toBe(true);
    });

    it("should return false for a non-Mergify comment", () => {
        injectFixtureInDOM("github_pr_mergify_comment");
        const containers = document.querySelectorAll(".TimelineItem");
        // Second container is from "someuser".
        expect(isMergifyBotComment(containers[1])).toBe(false);
    });

    it("reads the author from the Overview page's comment header, not a link in the body", () => {
        document.body.innerHTML = `
            <article id="mergify"><a data-testid="avatar-link" href="/apps/mergify">mergify</a></article>
            <article id="user"><a data-testid="avatar-link" href="/someuser">someuser</a>
                <div class="markdown-body"><a href="/apps/mergify">Mergify</a></div></article>`;
        expect(isMergifyBotComment(document.getElementById("mergify"))).toBe(
            true,
        );
        expect(isMergifyBotComment(document.getElementById("user"))).toBe(
            false,
        );
    });
});

describe("parseRevisionMarker", () => {
    function makeMarker(payload) {
        return `<!-- mergify-revision-data: ${JSON.stringify(payload)} -->`;
    }

    it("returns null when no comment matches the pull number", () => {
        const body = makeMarker({
            schema_version: 1,
            pull_number: 999,
            entries: [],
        });
        expect(parseRevisionMarker([body], 122)).toBeNull();
    });

    it("parses a matching marker", () => {
        const payload = {
            schema_version: 1,
            pull_number: 122,
            entries: [
                {
                    number: 1,
                    change_type: "initial",
                    old_sha: null,
                    new_sha: "ab12cd3",
                    timestamp_iso: "2026-04-22T09:14:00Z",
                    compare_url: null,
                },
                {
                    number: 2,
                    change_type: "amend",
                    old_sha: "ab12cd3",
                    new_sha: "cd34ef5",
                    timestamp_iso: "2026-04-23T16:02:00Z",
                    compare_url: "https://x/compare/ab12cd3...cd34ef5",
                },
            ],
        };
        const result = parseRevisionMarker([makeMarker(payload)], 122);
        expect(result.entries).toHaveLength(2);
        expect(result.entries[1].change_type).toBe("amend");
    });

    it("returns null on malformed JSON", () => {
        const body = `${REVISION_MARKER_PREFIX}{bad}${MARKER_SUFFIX}`;
        expect(parseRevisionMarker([body], 122)).toBeNull();
    });

    it("captures the reason from a 5-col markdown table for any change_type", () => {
        const payload = {
            schema_version: 1,
            pull_number: 122,
            entries: [
                {
                    number: 1,
                    change_type: "rebase",
                    old_sha: "a",
                    new_sha: "b",
                    timestamp_iso: "t",
                    compare_url: "u",
                },
                {
                    number: 2,
                    change_type: "unknown",
                    old_sha: "b",
                    new_sha: "c",
                    timestamp_iso: "t",
                    compare_url: "u",
                },
                {
                    number: 3,
                    change_type: "amend",
                    old_sha: "c",
                    new_sha: "d",
                    timestamp_iso: "t",
                    compare_url: "u",
                },
            ],
        };
        const body =
            "### Revision history\n\n" +
            "| # | Type | Changes | Reason | Date |\n" +
            "|---|------|---------|--------|------|\n" +
            "| 1 | rebase | [link](u) | rebased onto main | 2026-04-22 09:00 UTC |\n" +
            "| 2 | unknown | [link](u) | follow-up after review | 2026-04-22 10:00 UTC |\n" +
            "| 3 | amend | [link](u) |  | 2026-04-22 11:00 UTC |\n" +
            `${REVISION_MARKER_PREFIX}${JSON.stringify(payload)}${MARKER_SUFFIX}`;
        const result = parseRevisionMarker([body], 122);
        // change_type values must come from the JSON unchanged.
        expect(result.entries[0].change_type).toBe("rebase");
        expect(result.entries[1].change_type).toBe("unknown");
        expect(result.entries[2].change_type).toBe("amend");
        // Reasons come from the markdown.
        expect(result.entries[0].reason).toBe("rebased onto main");
        expect(result.entries[1].reason).toBe("follow-up after review");
        expect(result.entries[2].reason).toBeNull();
    });

    it("returns null on schema_version mismatch", () => {
        const body = makeMarker({
            schema_version: 2,
            pull_number: 122,
            entries: [],
        });
        expect(parseRevisionMarker([body], 122)).toBeNull();
    });

    it("keeps each entry field only with the type the panel renders", () => {
        const body = makeMarker({
            schema_version: 1,
            pull_number: 122,
            entries: [
                {
                    number: 2,
                    change_type: "amend",
                    old_sha: "aaaaaaa",
                    new_sha: "bbbbbbb",
                    replay_sha: "ccccccc",
                    timestamp_iso: "2026-04-23T16:02:00Z",
                    compare_url: "https://example.com/x",
                    extra: "ignored",
                },
                {
                    number: "3",
                    change_type: { toString: null },
                    old_sha: 1,
                    new_sha: ["bbbbbbb"],
                    timestamp_iso: 0,
                },
                null,
                "not an entry",
            ],
        });
        const result = parseRevisionMarker([body], 122);
        expect(result.entries).toEqual([
            {
                number: 2,
                change_type: "amend",
                old_sha: "aaaaaaa",
                new_sha: "bbbbbbb",
                replay_sha: "ccccccc",
                timestamp_iso: "2026-04-23T16:02:00Z",
                reason: null,
            },
            {
                number: null,
                change_type: null,
                old_sha: null,
                new_sha: null,
                replay_sha: null,
                timestamp_iso: null,
                reason: null,
            },
        ]);
    });

    it("skips a marker whose entries are not a list", () => {
        const body = makeMarker({
            schema_version: 1,
            pull_number: 122,
            entries: { 0: { number: 1 } },
        });
        expect(parseRevisionMarker([body], 122)).toBeNull();
    });

    // GitHub caps a comment at 65,536 characters, so a 64 KiB row is the
    // longest a body can carry. A backtracking split took seconds on it.
    it("reads a 64 KiB table row in linear time", () => {
        const spaces = " ".repeat(64 * 1024);
        const body =
            `| 1 | amend | x${spaces}y | kept | t |\n` +
            `| a${spaces}b |\n` +
            makeMarker({
                schema_version: 1,
                pull_number: 122,
                entries: [{ number: 1, change_type: "amend" }],
            });
        const start = performance.now();
        const result = parseRevisionMarker([body], 122);
        expect(performance.now() - start).toBeLessThan(250);
        expect(result.entries[0].reason).toBe("kept");
    });

    it("uses the latest matching marker when multiple are present", () => {
        const a = makeMarker({
            schema_version: 1,
            pull_number: 122,
            entries: [{ number: 1 }],
        });
        const b = makeMarker({
            schema_version: 1,
            pull_number: 122,
            entries: [{ number: 2 }],
        });
        expect(parseRevisionMarker([a, b], 122).entries[0].number).toBe(2);
    });
});

describe("sweepLocalStorage", () => {
    const HOUR = 60 * 60 * 1000;

    beforeEach(() => {
        jest.spyOn(Date, "now").mockImplementation(() => 10 * HOUR);
    });
    afterEach(() => {
        jest.restoreAllMocks();
        localStorage.clear();
    });

    // The per-PR status cache that coloured the stack rows' dots expired on
    // read, and its only reader went with the stack list — so without this
    // sweep its entries would sit in the user's storage for ever.
    it("removes the legacy pr_status entries and keeps unrelated keys", () => {
        localStorage.setItem(
            "mergify_browser_extension_pr_status_o_r_1_sha",
            `{"status":"open","timestamp":${10 * HOUR}}`,
        );
        localStorage.setItem("mergify_browser_extension_o_r", "{}");
        localStorage.setItem("unrelated", "x");

        sweepLocalStorage();

        expect(
            localStorage.getItem(
                "mergify_browser_extension_pr_status_o_r_1_sha",
            ),
        ).toBeNull();
        expect(
            localStorage.getItem("mergify_browser_extension_o_r"),
        ).not.toBeNull();
        expect(localStorage.getItem("unrelated")).not.toBeNull();
    });

    // MergifyCache keys are `mergify_browser_extension_<org>_<repo>`, so
    // github.com/pr/status-page produces one that a prefix match would claim.
    it("keeps the repo-enabled entry of an org/repo that shares the prefix", () => {
        const collision = "mergify_browser_extension_pr_status-page";
        localStorage.setItem(collision, '{"isMergifyEnabled":true}');
        sweepLocalStorage();
        expect(localStorage.getItem(collision)).not.toBeNull();
    });

    // Expiry on read keeps an entry until its pull request is opened again;
    // the sweep removes it without that pull request ever being read.
    it("removes revision cache entries older than an hour, keeps younger ones", () => {
        const cache = new StackContextCache();
        Date.now.mockImplementation(() => 8 * HOUR);
        cache.update("o", "r", 1, { schema_version: 1, entries: [] });
        // The { stackData, revisionData } shape written before the stack
        // list was removed carries the same timestamp.
        localStorage.setItem(
            cache.key("o", "r", 2),
            JSON.stringify({
                stackData: { schema_version: 1, pulls: [] },
                timestamp: 8 * HOUR,
            }),
        );
        Date.now.mockImplementation(() => 9.5 * HOUR);
        cache.update("o", "r", 3, { schema_version: 1, entries: [] });

        Date.now.mockImplementation(() => 10 * HOUR);
        sweepLocalStorage();

        expect(localStorage.getItem(cache.key("o", "r", 1))).toBeNull();
        expect(localStorage.getItem(cache.key("o", "r", 2))).toBeNull();
        expect(localStorage.getItem(cache.key("o", "r", 3))).not.toBeNull();
    });

    it("removes revision cache entries it cannot read", () => {
        const cache = new StackContextCache();
        localStorage.setItem(cache.key("o", "r", 1), "not-json");
        localStorage.setItem(cache.key("o", "r", 2), "{}");

        sweepLocalStorage();

        expect(localStorage.getItem(cache.key("o", "r", 1))).toBeNull();
        expect(localStorage.getItem(cache.key("o", "r", 2))).toBeNull();
    });
});

describe("StackContextCache", () => {
    beforeEach(() => {
        localStorage.clear();
        jest.spyOn(Date, "now").mockImplementation(() => 1000);
    });
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("returns null on cache miss", () => {
        const cache = new StackContextCache();
        expect(cache.get("o", "r", 1)).toBeNull();
    });

    it("returns stored revisionData on cache hit", () => {
        const cache = new StackContextCache();
        const revisionData = { schema_version: 1, entries: [] };
        cache.update("o", "r", 1, revisionData);
        const got = cache.get("o", "r", 1);
        expect(got).not.toBeNull();
        expect(got.revisionData).toEqual(revisionData);
    });

    it("expires entries after TTL", () => {
        const cache = new StackContextCache(500);
        cache.update("o", "r", 1, { schema_version: 1, entries: [] });
        Date.now.mockImplementation(() => 1501);
        expect(cache.get("o", "r", 1)).toBeNull();
    });

    it("returns null on corrupted entry", () => {
        const cache = new StackContextCache();
        const k = cache.key("o", "r", 1);
        localStorage.setItem(k, "not-json");
        const errSpy = jest
            .spyOn(console, "error")
            .mockImplementation(() => {});
        expect(cache.get("o", "r", 1)).toBeNull();
        expect(errSpy).toHaveBeenCalled();
        errSpy.mockRestore();
    });

    it("remove deletes the entry", () => {
        const cache = new StackContextCache();
        cache.update("o", "r", 1, { schema_version: 1, entries: [] });
        expect(cache.get("o", "r", 1)).not.toBeNull();
        cache.remove("o", "r", 1);
        expect(cache.get("o", "r", 1)).toBeNull();
    });

    it("expires after 1h by default", () => {
        const cache = new StackContextCache();
        cache.update("o", "r", 1, { schema_version: 1, entries: [] });
        Date.now.mockImplementation(() => 1000 + 59 * 60 * 1000);
        expect(cache.get("o", "r", 1)).not.toBeNull();
        Date.now.mockImplementation(() => 1000 + 61 * 60 * 1000);
        expect(cache.get("o", "r", 1)).toBeNull();
    });

    it("reads an entry written before the stack list was removed", () => {
        // Entries carrying the old { stackData, revisionData } shape outlive
        // the upgrade in the user's localStorage; only the revision half is
        // read now, and a stack-only entry degrades to null rather than
        // throwing on the cache-first render.
        const cache = new StackContextCache();
        const k = cache.key("o", "r", 1);
        localStorage.setItem(
            k,
            JSON.stringify({
                stackData: { schema_version: 1, pulls: [] },
                timestamp: 1000,
            }),
        );
        expect(cache.get("o", "r", 1)).toEqual({ revisionData: null });
    });
});

describe("buildContextPanel", () => {
    function rev() {
        return {
            schema_version: 1,
            pull_number: 122,
            entries: [
                {
                    number: 1,
                    change_type: "initial",
                    old_sha: null,
                    new_sha: "ab12cd3",
                    timestamp_iso: "2026-04-22T09:14:00Z",
                    compare_url: null,
                },
            ],
        };
    }

    function ctx() {
        return { org: "o", repo: "r", number: 122 };
    }

    it("returns null when there is no revision data", () => {
        expect(buildContextPanel(null, ctx())).toBeNull();
    });

    it("returns a panel with id 'mergify-context'", () => {
        const el = buildContextPanel(rev(), ctx());
        expect(el.id).toBe("mergify-context");
    });

    // GitHub's native Stacks UI lists the pull requests of a stack on the
    // pull request page, so the panel carries the revision history alone.
    it("renders the revisions column and no stack column", () => {
        const el = buildContextPanel(rev(), ctx());
        expect(
            el.querySelector('[data-mergify-section="revisions"]'),
        ).not.toBeNull();
        expect(el.querySelector('[data-mergify-section="stack"]')).toBeNull();
        expect(el.querySelector("[data-mergify-pr-row]")).toBeNull();
        expect(el.querySelector("[data-mergify-status-dot]")).toBeNull();
    });

    it("renders revision dots in oldest→newest order", () => {
        const revData = {
            schema_version: 1,
            pull_number: 122,
            entries: [
                {
                    number: 1,
                    change_type: "initial",
                    old_sha: null,
                    new_sha: "aaaaaaa",
                    timestamp_iso: "2026-04-22T09:14:00Z",
                    compare_url: null,
                },
                {
                    number: 2,
                    change_type: "amend",
                    old_sha: "aaaaaaa",
                    new_sha: "bbbbbbb",
                    timestamp_iso: "2026-04-23T16:02:00Z",
                    compare_url: "https://x/compare/aaaaaaa...bbbbbbb",
                },
            ],
        };
        const el = buildContextPanel(revData, ctx());
        const dots = el.querySelectorAll("[data-mergify-rev-dot]");
        expect(dots).toHaveLength(2);
        expect(dots[0].getAttribute("data-mergify-change-type")).toBe(
            "initial",
        );
        expect(dots[1].getAttribute("data-mergify-change-type")).toBe("amend");
    });

    function dotsFor(entries) {
        const el = buildContextPanel(
            { schema_version: 1, pull_number: 122, entries },
            ctx(),
        );
        return el.querySelectorAll("[data-mergify-rev-dot]");
    }

    it("links 'initial' to its commit and others to a comparison in this repository", () => {
        const links = dotsFor([
            {
                number: 1,
                change_type: "initial",
                old_sha: null,
                new_sha: "aaaaaaa",
                timestamp_iso: "2026-04-22T09:14:00Z",
            },
            {
                number: 2,
                change_type: "amend",
                old_sha: "aaaaaaa",
                new_sha: "bbbbbbb",
                timestamp_iso: "2026-04-23T16:02:00Z",
            },
        ]);
        expect(links[0].getAttribute("href")).toBe("/o/r/commit/aaaaaaa");
        expect(links[1].getAttribute("href")).toBe(
            "/o/r/compare/aaaaaaa...bbbbbbb",
        );
        for (const a of links) expect(a.getAttribute("target")).toBe("_blank");
    });

    // The marker's compare_url is never a link, whatever it holds: entries
    // read before this change may still sit in the panel's cache with one.
    it.each([
        ["another site", "https://example.com/aaaaaaa...bbbbbbb"],
        ["a protocol-relative URL", "//example.com/compare"],
        ["a javascript: URL", "javascript:alert(document.domain)"],
    ])("ignores a compare_url pointing at %s", (_label, compareUrl) => {
        const [dot] = dotsFor([
            {
                number: 2,
                change_type: "amend",
                old_sha: "aaaaaaa",
                new_sha: "bbbbbbb",
                compare_url: compareUrl,
            },
        ]);
        expect(dot.getAttribute("href")).toBe("/o/r/compare/aaaaaaa...bbbbbbb");
    });

    it("compares against the replay commit when one is recorded", () => {
        const [dot] = dotsFor([
            {
                number: 2,
                change_type: "amend",
                old_sha: "aaaaaaa",
                new_sha: "bbbbbbb",
                replay_sha: "ccccccc",
            },
        ]);
        expect(dot.getAttribute("href")).toBe("/o/r/compare/aaaaaaa...ccccccc");
    });

    it.each([
        ["a path", "../../../evil"],
        ["a URL", "https://example.com"],
        ["a javascript: URL", "javascript:alert(1)"],
        ["too short", "abc"],
        ["not a string", 1234567],
    ])("builds no link from a sha that is %s", (_label, sha) => {
        const [initial, amend, replayed] = dotsFor([
            { number: 1, change_type: "initial", old_sha: null, new_sha: sha },
            {
                number: 2,
                change_type: "amend",
                old_sha: "aaaaaaa",
                new_sha: sha,
            },
            {
                number: 3,
                change_type: "amend",
                old_sha: "aaaaaaa",
                new_sha: "bbbbbbb",
                replay_sha: sha,
            },
        ]);
        expect(initial.hasAttribute("href")).toBe(false);
        expect(amend.hasAttribute("href")).toBe(false);
        expect(amend.getAttribute("aria-label")).not.toMatch(/open diff/);
        // A bad replay sha falls back to the revision's own head.
        expect(replayed.getAttribute("href")).toBe(
            "/o/r/compare/aaaaaaa...bbbbbbb",
        );
    });

    it("links to the commit when the old sha is not hex", () => {
        const [dot] = dotsFor([
            {
                number: 2,
                change_type: "amend",
                old_sha: "../evil",
                new_sha: "bbbbbbb",
            },
        ]);
        expect(dot.getAttribute("href")).toBe("/o/r/commit/bbbbbbb");
    });

    it("renders marker text as text", () => {
        const [dot] = dotsFor([
            {
                number: 2,
                change_type: '<img src=x onerror="alert(1)">',
                old_sha: "aaaaaaa",
                new_sha: "bbbbbbb",
                timestamp_iso: "<b>x</b>",
                reason: "<script>alert(1)</script>",
            },
        ]);
        expect(dot.querySelector("img, b, script")).toBeNull();
        expect(dot.textContent).toContain('<img src=x onerror="alert(1)">');
        expect(dot.textContent).toContain("<script>alert(1)</script>");
    });

    it("colours a change type named after an Object property as unknown", () => {
        const [dot] = dotsFor([
            {
                number: 2,
                change_type: "constructor",
                old_sha: "aaaaaaa",
                new_sha: "bbbbbbb",
            },
        ]);
        expect(dot.querySelector("span").style.background).toBe(
            "var(--fgColor-accent, #58a6ff)",
        );
    });

    it("marks the latest revision with data-mergify-latest", () => {
        const revData = {
            schema_version: 1,
            pull_number: 122,
            entries: [
                {
                    number: 1,
                    change_type: "initial",
                    old_sha: null,
                    new_sha: "a",
                    timestamp_iso: "2026-04-22T09:14:00Z",
                    compare_url: null,
                },
                {
                    number: 2,
                    change_type: "amend",
                    old_sha: "a",
                    new_sha: "b",
                    timestamp_iso: "2026-04-23T09:14:00Z",
                    compare_url: "u",
                },
            ],
        };
        const el = buildContextPanel(revData, ctx());
        const dots = el.querySelectorAll("[data-mergify-rev-dot]");
        expect(dots[0].getAttribute("data-mergify-latest")).toBeNull();
        expect(dots[1].getAttribute("data-mergify-latest")).toBe("true");
    });

    it("collapses middle entries when there are more than 6", () => {
        const entries = Array.from({ length: 8 }, (_, i) => ({
            number: i + 1,
            change_type: i === 0 ? "initial" : "amend",
            old_sha: i === 0 ? null : `${i}`.repeat(7),
            new_sha: `${i + 1}`.repeat(7),
            timestamp_iso: `2026-04-${String(20 + i).padStart(2, "0")}T09:14:00Z`,
            compare_url: i === 0 ? null : `u${i}`,
        }));
        const revData = { schema_version: 1, pull_number: 122, entries };
        const el = buildContextPanel(revData, ctx());
        const ellipsis = el.querySelector("[data-mergify-rev-ellipsis]");
        expect(ellipsis).not.toBeNull();
        const dots = el.querySelectorAll("[data-mergify-rev-dot]");
        // first + entry-before-last + last two = 4 visible dots
        expect(dots).toHaveLength(4);
    });

    it("expands the ellipsis on click", () => {
        const entries = Array.from({ length: 8 }, (_, i) => ({
            number: i + 1,
            change_type: i === 0 ? "initial" : "amend",
            old_sha: i === 0 ? null : `${i}`.repeat(7),
            new_sha: `${i + 1}`.repeat(7),
            timestamp_iso: `2026-04-${String(20 + i).padStart(2, "0")}T09:14:00Z`,
            compare_url: i === 0 ? null : `u${i}`,
        }));
        const revData = { schema_version: 1, pull_number: 122, entries };
        const el = buildContextPanel(revData, ctx());
        const ellipsis = el.querySelector("[data-mergify-rev-ellipsis]");
        ellipsis.click();
        const dots = el.querySelectorAll("[data-mergify-rev-dot]");
        expect(dots).toHaveLength(8);
    });

    it("renders 'No revisions yet' when entries is empty", () => {
        const revData = {
            schema_version: 1,
            pull_number: 122,
            entries: [],
        };
        const el = buildContextPanel(revData, ctx());
        expect(
            el.querySelector("[data-mergify-revisions-empty]"),
        ).not.toBeNull();
        expect(el.querySelectorAll("[data-mergify-rev-dot]")).toHaveLength(0);
    });

    it("revision dot anchors carry an aria-label", () => {
        const revData = {
            schema_version: 1,
            pull_number: 122,
            entries: [
                {
                    number: 1,
                    change_type: "amend",
                    old_sha: "a",
                    new_sha: "b",
                    timestamp_iso: "2026-04-22T09:14:00Z",
                    compare_url: "u",
                },
            ],
        };
        const el = buildContextPanel(revData, ctx());
        const dot = el.querySelector("[data-mergify-rev-dot]");
        expect(dot.getAttribute("aria-label")).toMatch(/Revision 1 \(amend\)/);
    });

    it("renders the reason inline under the dot whenever it is set", () => {
        const revData = {
            schema_version: 1,
            pull_number: 122,
            entries: [
                {
                    number: 1,
                    change_type: "rebase",
                    old_sha: "a",
                    new_sha: "b",
                    timestamp_iso: "2026-04-22T09:14:00Z",
                    compare_url: "u",
                    reason: "rebased onto main",
                },
                {
                    number: 2,
                    change_type: "unknown",
                    old_sha: "b",
                    new_sha: "c",
                    timestamp_iso: "2026-04-23T09:14:00Z",
                    compare_url: "u",
                    reason: "follow-up after review",
                },
                {
                    number: 3,
                    change_type: "amend",
                    old_sha: "c",
                    new_sha: "d",
                    timestamp_iso: "2026-04-24T09:14:00Z",
                    compare_url: "u",
                    reason: null,
                },
            ],
        };
        const el = buildContextPanel(revData, ctx());
        const reasons = el.querySelectorAll("[data-mergify-rev-reason]");
        // Exactly the two entries with non-null reasons render the label.
        expect(reasons).toHaveLength(2);
        expect(reasons[0].textContent).toBe("rebased onto main");
        expect(reasons[1].textContent).toBe("follow-up after review");
        // Tooltip on the parent anchor matches the reason for accessibility.
        const dots = el.querySelectorAll("[data-mergify-rev-dot]");
        expect(dots[0].getAttribute("title")).toBe("rebased onto main");
        expect(dots[2].hasAttribute("title")).toBe(false);
    });

    it("squashes consecutive rebase entries into one dot", () => {
        const revData = {
            schema_version: 1,
            pull_number: 122,
            entries: [
                {
                    number: 1,
                    change_type: "initial",
                    old_sha: null,
                    new_sha: "aaaaaaa",
                    timestamp_iso: "2026-04-22T09:00:00Z",
                    compare_url: null,
                },
                {
                    number: 2,
                    change_type: "rebase",
                    old_sha: "aaaaaaa",
                    new_sha: "bbbbbbb",
                    timestamp_iso: "2026-04-22T10:00:00Z",
                    compare_url: "u2",
                },
                {
                    number: 3,
                    change_type: "rebase",
                    old_sha: "bbbbbbb",
                    new_sha: "ccccccc",
                    timestamp_iso: "2026-04-22T11:00:00Z",
                    compare_url: "u3",
                },
                {
                    number: 4,
                    change_type: "rebase",
                    old_sha: "ccccccc",
                    new_sha: "ddddddd",
                    timestamp_iso: "2026-04-22T12:00:00Z",
                    compare_url: "u4",
                },
            ],
        };
        const el = buildContextPanel(revData, {
            org: "o",
            repo: "r",
            number: 122,
        });
        const dots = el.querySelectorAll("[data-mergify-rev-dot]");
        // initial + one squashed-rebase = 2 dots
        expect(dots).toHaveLength(2);
        const squashed = dots[1];
        expect(squashed.getAttribute("data-mergify-change-type")).toBe(
            "rebase",
        );
        expect(squashed.getAttribute("data-mergify-rebase-run")).toBe("3");
        // Compare URL should span the whole run: aaaaaaa -> ddddddd
        expect(squashed.getAttribute("href")).toBe(
            "/o/r/compare/aaaaaaa...ddddddd",
        );
        // Latest dot wears the halo regardless of squashing.
        expect(squashed.getAttribute("data-mergify-latest")).toBe("true");
    });

    it("does not squash rebase entries separated by an amend", () => {
        const revData = {
            schema_version: 1,
            pull_number: 122,
            entries: [
                {
                    number: 1,
                    change_type: "rebase",
                    old_sha: "a",
                    new_sha: "b",
                    timestamp_iso: "2026-04-22T09:00:00Z",
                    compare_url: "u1",
                },
                {
                    number: 2,
                    change_type: "amend",
                    old_sha: "b",
                    new_sha: "c",
                    timestamp_iso: "2026-04-22T10:00:00Z",
                    compare_url: "u2",
                },
                {
                    number: 3,
                    change_type: "rebase",
                    old_sha: "c",
                    new_sha: "d",
                    timestamp_iso: "2026-04-22T11:00:00Z",
                    compare_url: "u3",
                },
            ],
        };
        const el = buildContextPanel(revData, ctx());
        const dots = el.querySelectorAll("[data-mergify-rev-dot]");
        expect(dots).toHaveLength(3);
        for (const dot of dots) {
            expect(dot.getAttribute("data-mergify-rebase-run")).toBeNull();
        }
    });

    it("produces a stable data-mergify-hash across rebuilds with equal inputs", () => {
        const a = buildContextPanel(rev(), ctx());
        const b = buildContextPanel(rev(), ctx());
        expect(a.getAttribute("data-mergify-hash")).toBe(
            b.getAttribute("data-mergify-hash"),
        );
    });
});

describe("injectContextPanel", () => {
    afterEach(() => {
        document.body.innerHTML = "";
    });

    function makePanel(hash = "abc") {
        const p = document.createElement("div");
        p.id = "mergify-context";
        p.setAttribute("data-mergify-hash", hash);
        return p;
    }

    it("inserts the panel into the conversation target", () => {
        document.body.innerHTML =
            '<div id="discussion_bucket"><div></div></div>';
        injectContextPanel(makePanel());
        const dom = document.querySelector(
            "#discussion_bucket #mergify-context",
        );
        expect(dom).not.toBeNull();
    });

    it("skips re-rendering when the hash matches", () => {
        document.body.innerHTML = '<div id="discussion_bucket"></div>';
        injectContextPanel(makePanel("h1"));
        const first = document.querySelector("#mergify-context");
        injectContextPanel(makePanel("h1"));
        const after = document.querySelector("#mergify-context");
        expect(after).toBe(first);
    });

    it("rebuilds when the hash differs", () => {
        document.body.innerHTML = '<div id="discussion_bucket"></div>';
        injectContextPanel(makePanel("h1"));
        const first = document.querySelector("#mergify-context");
        injectContextPanel(makePanel("h2"));
        const after = document.querySelector("#mergify-context");
        expect(after).not.toBe(first);
        expect(after.getAttribute("data-mergify-hash")).toBe("h2");
    });

    it("no-ops when no acceptable target exists", () => {
        document.body.innerHTML = "<div></div>";
        injectContextPanel(makePanel());
        expect(document.querySelector("#mergify-context")).toBeNull();
    });
});

describe("renderMergifyContext", () => {
    beforeEach(() => {
        History.prototype.pushState.call(window.history, {}, "", "/");
        localStorage.clear();
        clearCommentsCache();
    });

    afterEach(() => {
        document.body.innerHTML = "";
        jest.restoreAllMocks();
        localStorage.clear();
        clearCommentsCache();
    });

    // The revision-history comment mergify-cli posts: a rendered table plus
    // the JSON marker the panel is built from.
    function revisionBody(pullNumber) {
        const payload = {
            schema_version: 1,
            pull_number: pullNumber,
            entries: [
                {
                    number: 1,
                    change_type: "initial",
                    old_sha: null,
                    new_sha: "ab12cd3",
                    timestamp_iso: "2026-04-22T09:14:00Z",
                    compare_url: null,
                },
            ],
        };
        return (
            "### Revision history\n\n" +
            "| # | Type | Changes | Reason | Date |\n" +
            "|---|------|---------|--------|------|\n" +
            "| 1 | initial | [link](u) | first push | 2026-04-22 09:14 UTC |\n" +
            `${REVISION_MARKER_PREFIX}${JSON.stringify(payload)}${MARKER_SUFFIX}`
        );
    }

    // The sticky stack comment mergify-cli used to post. Nothing reads it any
    // more — GitHub's native Stacks UI lists the stack on the pull request
    // page — so it must not even be fetched.
    function stackBody(pullNumber) {
        const payload = {
            schema_version: 1,
            stack_id: "feature/auth",
            pulls: [
                {
                    number: pullNumber,
                    change_id: "i",
                    head_sha: "h",
                    base_branch: "main",
                    dest_branch: "feature/auth",
                    is_current: true,
                },
            ],
        };
        return (
            "Stack:\n" +
            `| 0 | Token refresh | [#${pullNumber}](https://x/${pullNumber}) | 👈 |\n` +
            `<!-- mergify-stack-data: ${JSON.stringify(payload)} -->`
        );
    }

    function escapeBody(body) {
        return body
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");
    }

    // GitHub's markup for a timeline comment: the author's profile link in
    // the comment's header, the rendered text in .comment-body, both inside
    // the element carrying the comment's id.
    function comment(id, authorPath, visibleText) {
        return (
            `<div id="${id}">` +
            '<div class="timeline-comment">' +
            '<div class="timeline-comment-header">' +
            `<a class="author" href="${authorPath}">x</a>` +
            "</div>" +
            `<div class="comment-body">${visibleText}</div>` +
            "</div></div>"
        );
    }

    // The pull request's opening post, which names its author.
    function openingPost(authorPath = "/octocat") {
        return comment("pullrequest-1", authorPath, "Description");
    }

    function timelineItem(id, visibleText, authorPath = "/octocat") {
        return (
            '<div class="TimelineItem js-comment-container">' +
            comment(`issuecomment-${id}`, authorPath, visibleText) +
            "</div>"
        );
    }

    // Sets up the page DOM so findMergifyCommentIds picks up our fake
    // comments, and mocks fetch for the edit_form URL that carries each
    // comment's raw markdown.
    function mockFetch({ commentBodies = [] } = {}) {
        const visibleText = (body) =>
            /revision-data/i.test(body) ? "Revision history" : "Mergify stack";
        document.body.innerHTML =
            '<div id="discussion_bucket"></div>' +
            openingPost() +
            commentBodies
                .map((body, i) => timelineItem(i + 1, visibleText(body)))
                .join("");

        global.fetch = jest.fn((url) => {
            if (typeof url === "string") {
                const m = url.match(/\/issue_comments\/(\d+)\/edit_form$/);
                if (m) {
                    const idx = Number.parseInt(m[1], 10) - 1;
                    const body = commentBodies[idx] ?? "";
                    return Promise.resolve({
                        ok: true,
                        text: () =>
                            Promise.resolve(
                                `<html><body><textarea>${escapeBody(body)}</textarea></body></html>`,
                            ),
                    });
                }
            }
            return Promise.resolve({
                ok: true,
                text: () => Promise.resolve(""),
            });
        });
    }

    it("renders the panel when a revision marker is present", async () => {
        mockFetch({ commentBodies: [revisionBody(122)] });
        await renderMergifyContext({ org: "o", repo: "r", number: 122 });
        const panel = document.querySelector("#mergify-context");
        expect(panel).not.toBeNull();
        expect(
            panel.querySelector('[data-mergify-rev-num="1"]'),
        ).not.toBeNull();
    });

    // Serves each comment's edit_form from a map of id → body, so a test
    // can lay out the timeline itself.
    function serveEditForms(bodiesById) {
        global.fetch = jest.fn((url) => {
            const m = /\/issue_comments\/(\d+)\/edit_form$/.exec(String(url));
            const body = m ? bodiesById[m[1]] : undefined;
            return Promise.resolve({
                ok: true,
                text: () =>
                    Promise.resolve(
                        body === undefined
                            ? ""
                            : `<html><body><textarea>${escapeBody(body)}</textarea></body></html>`,
                    ),
            });
        });
    }

    function editFormsFetched() {
        return global.fetch.mock.calls
            .map(([url]) => /\/issue_comments\/(\d+)\/edit_form$/.exec(url))
            .filter(Boolean)
            .map((m) => m[1]);
    }

    describe("reads only the pull request author's comment", () => {
        it("ignores a revision history posted by another account", async () => {
            document.body.innerHTML =
                '<div id="discussion_bucket"></div>' +
                openingPost("/octocat") +
                timelineItem(1, "Revision history", "/someone-else");
            serveEditForms({ 1: revisionBody(122) });
            await renderMergifyContext({ org: "o", repo: "r", number: 122 });
            expect(document.querySelector("#mergify-context")).toBeNull();
            expect(editFormsFetched()).toEqual([]);
        });

        it("renders the author's comment and leaves another one unread", async () => {
            document.body.innerHTML =
                '<div id="discussion_bucket"></div>' +
                openingPost("/octocat") +
                timelineItem(1, "Revision history", "/someone-else") +
                timelineItem(2, "Revision history", "/OctoCat");
            serveEditForms({ 1: revisionBody(122), 2: revisionBody(122) });
            await renderMergifyContext({ org: "o", repo: "r", number: 122 });
            expect(document.querySelector("#mergify-context")).not.toBeNull();
            expect(editFormsFetched()).toEqual(["2"]);
        });

        it("ignores a revision history posted by an app", async () => {
            document.body.innerHTML =
                '<div id="discussion_bucket"></div>' +
                openingPost("/octocat") +
                timelineItem(1, "Revision history", "/apps/some-app");
            serveEditForms({ 1: revisionBody(122) });
            await renderMergifyContext({ org: "o", repo: "r", number: 122 });
            expect(editFormsFetched()).toEqual([]);
        });

        // A stack pushed with an app's token: the app opened the pull
        // request and posted its revision history.
        it("reads the revision history of the app that opened the pull request", async () => {
            document.body.innerHTML =
                '<div id="discussion_bucket"></div>' +
                openingPost("/apps/some-app") +
                timelineItem(1, "Revision history", "/apps/other-app") +
                timelineItem(2, "Revision history", "/some-app") +
                timelineItem(3, "Revision history", "/apps/some-app");
            serveEditForms({
                1: revisionBody(122),
                2: revisionBody(122),
                3: revisionBody(122),
            });
            await renderMergifyContext({ org: "o", repo: "r", number: 122 });
            expect(document.querySelector("#mergify-context")).not.toBeNull();
            expect(editFormsFetched()).toEqual(["3"]);
        });

        // The header comes before the body, so text in the body cannot stand
        // in for the author even if it reproduced the header's markup.
        it("reads the author from the comment header, not its body", async () => {
            const forgedHeader =
                '<div class="timeline-comment-header">' +
                '<a class="author" href="/octocat">octocat</a></div>';
            document.body.innerHTML =
                '<div id="discussion_bucket"></div>' +
                openingPost("/octocat") +
                timelineItem(
                    1,
                    `Revision history ${forgedHeader}`,
                    "/someone-else",
                );
            serveEditForms({ 1: revisionBody(122) });
            await renderMergifyContext({ org: "o", repo: "r", number: 122 });
            expect(editFormsFetched()).toEqual([]);
        });

        it("reads nothing when the page names no pull request author", async () => {
            document.body.innerHTML =
                '<div id="discussion_bucket"></div>' +
                timelineItem(1, "Revision history", "/octocat");
            serveEditForms({ 1: revisionBody(122) });
            await renderMergifyContext({ org: "o", repo: "r", number: 122 });
            expect(document.querySelector("#mergify-context")).toBeNull();
            expect(editFormsFetched()).toEqual([]);
        });

        it("applies the same rule to the Conversation HTML fetched for the Files tab", async () => {
            document.body.innerHTML = '<div id="discussion_bucket"></div>';
            const conversationHtml =
                "<html><body>" +
                openingPost("/octocat") +
                timelineItem(9001, "Revision history", "/someone-else") +
                "</body></html>";
            serveEditForms({ 9001: revisionBody(122) });
            const serveEditForm = global.fetch;
            global.fetch = jest.fn((url) =>
                String(url).endsWith("/o/r/pull/122")
                    ? Promise.resolve({
                          ok: true,
                          text: () => Promise.resolve(conversationHtml),
                      })
                    : serveEditForm(url),
            );
            await renderMergifyContext({ org: "o", repo: "r", number: 122 });
            expect(document.querySelector("#mergify-context")).toBeNull();
            expect(editFormsFetched()).toEqual([]);
        });
    });

    // The Overview page (an opt-in preview since 2026-11) renders no opening
    // post: GitHub's embedded payload names the pull request's author, each
    // comment's header names its own with a test id, and the comments are
    // listed newest first under the summary card.
    describe("on the Overview page", () => {
        function overviewPage(authorLogin, comments) {
            const payload = {
                payload: {
                    pullRequestsLayoutRoute: {
                        pullRequest: { author: { login: authorLogin } },
                    },
                },
            };
            return (
                '<script type="application/json" data-target="react-app.embeddedData">' +
                `${JSON.stringify(payload)}</script>` +
                '<div id="column">' +
                '<div id="summary-card"><section aria-label="Recommended action"></section></div>' +
                '<section id="description"><div class="markdown-body">Description</div></section>' +
                comments
                    .map(
                        ({ id, author, text }) =>
                            '<div data-testid="timeline-item">' +
                            `<article id="issuecomment-${id}">` +
                            '<div data-testid="comment-header">' +
                            `<a href="${author}"><img alt=""></a>` +
                            `<a data-testid="avatar-link" href="${author}">x</a>` +
                            "</div>" +
                            `<div class="markdown-body">${text}</div>` +
                            "</article></div>",
                    )
                    .join("") +
                "</div>"
            );
        }

        it("renders the author's revision history below the summary card", async () => {
            document.body.innerHTML = overviewPage("octocat", [
                { id: 2, author: "/someone-else", text: "Revision history" },
                { id: 1, author: "/OctoCat", text: "Revision history" },
            ]);
            serveEditForms({ 1: revisionBody(122), 2: revisionBody(122) });
            await renderMergifyContext({ org: "o", repo: "r", number: 122 });
            const panel = document.querySelector("#mergify-context");
            expect(panel).not.toBeNull();
            expect(panel.previousElementSibling.id).toBe("summary-card");
            expect(panel.parentElement.id).toBe("column");
            expect(editFormsFetched()).toEqual(["1"]);
        });

        it("ignores a revision history posted by another account", async () => {
            document.body.innerHTML = overviewPage("octocat", [
                { id: 1, author: "/someone-else", text: "Revision history" },
            ]);
            serveEditForms({ 1: revisionBody(122) });
            await renderMergifyContext({ org: "o", repo: "r", number: 122 });
            expect(document.querySelector("#mergify-context")).toBeNull();
            // The rendered timeline answers: no Conversation download either.
            expect(global.fetch).not.toHaveBeenCalled();
        });

        // The payload names an app by its bot login, its comments' header
        // by its profile path.
        it("reads the revision history of the app that opened the pull request", async () => {
            document.body.innerHTML = overviewPage("some-app[bot]", [
                { id: 1, author: "/some-app", text: "Revision history" },
                { id: 2, author: "/apps/some-app", text: "Revision history" },
            ]);
            serveEditForms({ 1: revisionBody(122), 2: revisionBody(122) });
            await renderMergifyContext({ org: "o", repo: "r", number: 122 });
            expect(document.querySelector("#mergify-context")).not.toBeNull();
            expect(editFormsFetched()).toEqual(["2"]);
        });

        // A link in a comment's body carries no test id GitHub kept, and
        // the header comes first.
        it("reads the author from the comment header, not its body", async () => {
            document.body.innerHTML = overviewPage("octocat", [
                {
                    id: 1,
                    author: "/someone-else",
                    text: 'Revision history <div data-testid="comment-header"><a data-testid="avatar-link" href="/octocat">x</a></div>',
                },
            ]);
            serveEditForms({ 1: revisionBody(122) });
            await renderMergifyContext({ org: "o", repo: "r", number: 122 });
            expect(editFormsFetched()).toEqual([]);
        });

        // A header showing no author link (a deleted account's comment, a
        // minimized one) leaves the comment unread: the body's copy of a
        // header is never read in its place.
        it("reads no author when the header shows none", async () => {
            document.body.innerHTML = overviewPage("octocat", [
                {
                    id: 1,
                    author: "/octocat",
                    text: "Revision history",
                },
            ]);
            const header = document.querySelector(
                '#issuecomment-1 [data-testid="comment-header"]',
            );
            header.innerHTML = "ghost";
            document.querySelector(
                "#issuecomment-1 .markdown-body",
            ).innerHTML +=
                '<div data-testid="comment-header"><a data-testid="avatar-link" href="/octocat">x</a></div>';
            serveEditForms({ 1: revisionBody(122) });
            await renderMergifyContext({ org: "o", repo: "r", number: 122 });
            expect(editFormsFetched()).toEqual([]);
        });
    });

    it("paints neither a stack list nor a floating stack-nav pill", async () => {
        mockFetch({ commentBodies: [stackBody(122), revisionBody(122)] });
        await renderMergifyContext({ org: "o", repo: "r", number: 122 });
        expect(document.querySelector("#mergify-context")).not.toBeNull();
        expect(document.querySelector("#mergify-stack-nav")).toBeNull();
        expect(document.querySelector("[data-mergify-pr-row]")).toBeNull();
        expect(
            document.querySelector('[data-mergify-section="stack"]'),
        ).toBeNull();
    });

    // What every freshly pushed stack looks like once mergify-cli stops
    // posting the stack comment: the revision history is the only comment
    // left, and it must still render.
    it("renders from the revision comment alone when no stack comment exists", async () => {
        mockFetch({ commentBodies: [revisionBody(122)] });
        await renderMergifyContext({ org: "o", repo: "r", number: 122 });
        expect(document.querySelector("#mergify-context")).not.toBeNull();
    });

    it("does not fetch a stack comment that carries no revision history", async () => {
        mockFetch({ commentBodies: [stackBody(122)] });
        await renderMergifyContext({ org: "o", repo: "r", number: 122 });
        expect(document.querySelector("#mergify-context")).toBeNull();
        // The stack comment is never a candidate, so its edit_form is never
        // asked for — and the rendered timeline answers the question, so the
        // ~500KB Conversation download is not asked for either.
        expect(global.fetch).not.toHaveBeenCalled();
    });

    // Every pull request with no Mergify comment sits on this path. Without
    // the guard each one re-downloads the Conversation page once a minute,
    // for as long as the tab stays open.
    it("does not download the Conversation page when the timeline is rendered", async () => {
        document.body.innerHTML =
            '<div id="discussion_bucket"></div>' +
            openingPost() +
            timelineItem(1, "Someone else's comment");
        global.fetch = jest.fn(() =>
            Promise.resolve({ ok: true, text: () => Promise.resolve("") }),
        );
        await renderMergifyContext({ org: "o", repo: "r", number: 122 });
        expect(global.fetch).not.toHaveBeenCalled();
        expect(document.querySelector("#mergify-context")).toBeNull();
    });

    it("does not render when no Mergify-looking comment is present", async () => {
        // Empty commentBodies → no candidate IDs → no panel.
        mockFetch({ commentBodies: [] });
        await renderMergifyContext({ org: "o", repo: "r", number: 122 });
        expect(document.querySelector("#mergify-context")).toBeNull();
    });

    it("does not render when edit_form fetches fail", async () => {
        // Set up a candidate comment in the DOM so an ID is found, but make
        // the edit_form fetch return 404 (e.g., comment was deleted, or
        // the user lacks read access). Result: no body collected, no panel.
        document.body.innerHTML =
            '<div id="discussion_bucket"></div>' +
            openingPost() +
            timelineItem(1, "Revision history");
        global.fetch = jest.fn(() =>
            Promise.resolve({ ok: false, status: 404 }),
        );
        await renderMergifyContext({ org: "o", repo: "r", number: 122 });
        expect(document.querySelector("#mergify-context")).toBeNull();
    });

    it("backs off after an edit_form failure (negative cache)", async () => {
        document.body.innerHTML =
            '<div id="discussion_bucket"></div>' +
            openingPost() +
            timelineItem(1, "Revision history");
        const fetchSpy = jest.fn(() =>
            Promise.resolve({ ok: false, status: 404 }),
        );
        global.fetch = fetchSpy;
        await renderMergifyContext({ org: "o", repo: "r", number: 122 });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        await renderMergifyContext({ org: "o", repo: "r", number: 122 });
        // Second tick: the failure is cached, no extra fetch fired.
        expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("falls back to Conversation HTML when local DOM has no comments (Files tab)", async () => {
        // Simulate the Files tab: no .TimelineItem in the local DOM, only
        // the panel injection target. The Conversation page HTML, fetched
        // on demand, carries the revision-history comment we need.
        document.body.innerHTML =
            '<div id="discussion_bucket"></div>' +
            '<section class="use-sticky-header-module__stickyHeader__abc"></section>';
        const conversationHtml =
            "<html><body>" +
            openingPost() +
            timelineItem(9001, "Revision history") +
            "</body></html>";
        const escaped = escapeBody(revisionBody(11335));
        global.fetch = jest.fn((url) => {
            if (typeof url !== "string") {
                return Promise.resolve({
                    ok: true,
                    text: () => Promise.resolve(""),
                });
            }
            if (/\/issue_comments\/9001\/edit_form$/.test(url)) {
                return Promise.resolve({
                    ok: true,
                    text: () =>
                        Promise.resolve(
                            `<html><body><textarea>${escaped}</textarea></body></html>`,
                        ),
                });
            }
            if (url.endsWith("/o/r/pull/11335")) {
                return Promise.resolve({
                    ok: true,
                    text: () => Promise.resolve(conversationHtml),
                });
            }
            return Promise.resolve({
                ok: true,
                text: () => Promise.resolve(""),
            });
        });
        await renderMergifyContext({ org: "o", repo: "r", number: 11335 });
        expect(document.querySelector("#mergify-context")).not.toBeNull();
    });

    it("removes a stale panel when bodies become empty", async () => {
        mockFetch({ commentBodies: [revisionBody(122)] });
        await renderMergifyContext({ org: "o", repo: "r", number: 122 });
        expect(document.querySelector("#mergify-context")).not.toBeNull();
        // Now the comments disappear.
        for (const el of document.querySelectorAll(".TimelineItem")) {
            el.remove();
        }
        clearCommentsCache();
        await renderMergifyContext({ org: "o", repo: "r", number: 122 });
        expect(document.querySelector("#mergify-context")).toBeNull();
    });

    it("resetQueueState removes any existing #mergify-context panel", () => {
        document.body.innerHTML =
            '<div id="discussion_bucket"><div id="mergify-context"></div></div>';
        resetQueueState();
        expect(document.querySelector("#mergify-context")).toBeNull();
    });

    it("discards a render that resolves after a navigation", async () => {
        // The comment fetch is held open while an SPA navigation bumps the
        // render generation. The panel it was building belongs to the PR we
        // left, so it must never reach the DOM.
        document.body.innerHTML =
            '<div id="discussion_bucket"></div>' +
            openingPost() +
            timelineItem(1, "Revision history");
        let resolveEditForm;
        global.fetch = jest.fn(
            () =>
                new Promise((res) => {
                    resolveEditForm = () =>
                        res({
                            ok: true,
                            text: () =>
                                Promise.resolve(
                                    `<html><body><textarea>${escapeBody(revisionBody(122))}</textarea></body></html>`,
                                ),
                        });
                }),
        );
        const renderPromise = renderMergifyContext({
            org: "o",
            repo: "r",
            number: 122,
        });
        await Promise.resolve();
        resetQueueState();
        resolveEditForm();
        await renderPromise;
        expect(document.querySelector("#mergify-context")).toBeNull();
    });
});
