/**
 * @jest-environment node
 */

const { findLeaks, scanPullRequest } = require("./check-internal-leaks");

// Assembled at run time, so this file passes the scan it tests.
const TICKET = ["MRGFY", "1234"].join("-");
const PRIVATE_REPOSITORY = ["Mergifyio", "monorepo"].join("/");
const ENGINE_PACKAGE = ["mergify", "engine"].join("_");
const INTERNAL_HOST = ["admin", "mergify", "com"].join(".");
const PYTHON_FILE = ["actions/dequeue", "py"].join(".");

const rules = (text) => findLeaks(text).map((leak) => leak.rule);

describe("findLeaks", () => {
    test.each([
        ["a Linear ticket", `as ${TICKET} asked`, "linear-ticket"],
        [
            "a Linear ticket in a branch name",
            `devs/someone/${TICKET.toLowerCase()}/fix`,
            "linear-ticket",
        ],
        [
            "a link into the Linear workspace",
            `https://linear.app/${"mergify"}/project/merge-queue`,
            "linear-link",
        ],
        [
            "a private repository's pull request",
            `${PRIVATE_REPOSITORY}#46755`,
            "private-repository",
        ],
        [
            "a private repository's commit, in lower case",
            `${PRIVATE_REPOSITORY.toLowerCase()}@37787ef356`,
            "private-repository",
        ],
        [
            "a link into a private repository",
            `https://github.com/${PRIVATE_REPOSITORY}/blob/main/README.md`,
            "private-repository",
        ],
        [
            "an internal repository",
            ["Mergifyio", "skills"].join("/"),
            "private-repository",
        ],
        [
            "the engine's package",
            `${ENGINE_PACKAGE}.queue.merge_train`,
            "private-source-path",
        ],
        [
            "a Python file",
            `as \`${PYTHON_FILE}\` cancels it`,
            "private-source-path",
        ],
        ["an internal hostname", `https://${INTERNAL_HOST}/`, "internal-host"],
    ])("flags %s", (_label, text, rule) => {
        expect(rules(text)).toEqual([rule]);
    });

    test.each([
        ["a public repository", "Mergifyio/mergify-cli#12"],
        ["this repository's clone URL", "Mergifyio/browser-extension.git"],
        ["a public repository ending a sentence", "see Mergifyio/mergify."],
        [
            "an organization page",
            'data-hovercard-url="/orgs/Mergifyio/hovercard"',
        ],
        ["a team mention", "review requested from @Mergifyio/devs"],
        ["the Mergify account", "https://github.com/Mergifyio"],
        ["the dashboard", "https://dashboard.mergify.com/orgs/acme"],
        ["a number shaped like a ticket", "AES-256 and HD-2"],
    ])("leaves %s", (_label, text) => {
        expect(rules(text)).toEqual([]);
    });

    test("reports the line of each reference", () => {
        expect(findLeaks(`first\nsecond ${TICKET}\n`)).toEqual([
            {
                line: 2,
                rule: "linear-ticket",
                label: "Linear ticket",
                match: TICKET,
            },
        ]);
    });

    test("leaves an exempted rule alone", () => {
        const text = `${TICKET} in ${PRIVATE_REPOSITORY}`;
        expect(
            findLeaks(text, { exempt: new Set(["private-repository"]) }).map(
                (leak) => leak.rule,
            ),
        ).toEqual(["linear-ticket"]);
    });
});

describe("scanPullRequest", () => {
    test.each([
        ["the closing keyword", `Fixes ${TICKET}`],
        [
            "a keyword linking several tickets",
            `Related to ${TICKET}, ${TICKET}`,
        ],
        [
            "Depends-On",
            `Depends-On: https://github.com/${PRIVATE_REPOSITORY}/pull/1`,
        ],
        [
            "the co-author trailer",
            "Co-Authored-By: Someone <someone@example.com>",
        ],
    ])("keeps %s, alone on its line", (_label, line) => {
        expect(
            scanPullRequest("fix: a title", `Some text.\n\n${line}\n`),
        ).toEqual([]);
    });

    test("flags a ticket the description cites in a sentence", () => {
        expect(
            scanPullRequest("fix: a title", `As Fixes ${TICKET} asked.`).map(
                (leak) => leak.where,
            ),
        ).toEqual(["description:1"]);
    });

    test("flags a ticket in the title, keyword or not", () => {
        expect(
            scanPullRequest(`Fixes ${TICKET}`, "").map((leak) => leak.where),
        ).toEqual(["title"]);
    });

    test("flags a private repository cited outside Depends-On", () => {
        expect(
            scanPullRequest(
                "fix: a title",
                `Built as the engine writes it at ${PRIVATE_REPOSITORY}@37787ef356.`,
            ).map((leak) => leak.rule),
        ).toEqual(["private-repository"]);
    });
});
