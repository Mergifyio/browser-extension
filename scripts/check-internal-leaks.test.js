/**
 * @jest-environment node
 */

const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
    findLeaks,
    scanCommitMessage,
    scanCommits,
    scanPullRequest,
} = require("./check-internal-leaks");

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

describe("scanCommitMessage", () => {
    test("flags a keyword line that is the title", () => {
        expect(
            scanCommitMessage(`Fixes ${TICKET}\n`).map((leak) => leak.where),
        ).toEqual(["message:1"]);
    });

    test("keeps the mechanism lines below the title", () => {
        expect(
            scanCommitMessage(
                `fix: a title\n\nSome text.\n\nFixes ${TICKET}\n\n` +
                    "Co-Authored-By: Someone <someone@example.com>\n" +
                    "Change-Id: I0123456789abcdef0123456789abcdef01234567\n",
            ),
        ).toEqual([]);
    });
});

describe("commits", () => {
    const ZERO = "0".repeat(40);
    // Neither the developer's Git configuration nor its hooks reach these repositories.
    const environment = {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Someone",
        GIT_AUTHOR_EMAIL: "someone@example.com",
        GIT_COMMITTER_NAME: "Someone",
        GIT_COMMITTER_EMAIL: "someone@example.com",
    };
    const startingDirectory = process.cwd();
    let root;
    let clone;

    const git = (...args) =>
        execFileSync("git", args, {
            cwd: clone,
            env: environment,
            encoding: "utf8",
        }).trim();

    // `files` maps a path to its new content, or to null to delete it.
    const commit = (message, files) => {
        for (const [name, content] of Object.entries(files)) {
            const file = path.join(clone, name);
            if (content === null) {
                fs.rmSync(file);
                continue;
            }
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, content);
        }
        git("add", "--all");
        git("commit", "--quiet", "--message", message);
        return git("rev-parse", "HEAD");
    };

    const short = (sha) => sha.slice(0, 12);

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "internal-leaks-"));
        clone = path.join(root, "clone");
        fs.mkdirSync(clone);
        git("init", "--quiet", "--bare", path.join(root, "remote.git"));
        git("init", "--quiet");
        git("remote", "add", "origin", path.join(root, "remote.git"));
        process.chdir(clone);
    });

    afterEach(() => {
        process.chdir(startingDirectory);
        fs.rmSync(root, { recursive: true, force: true });
    });

    describe("scanCommits", () => {
        const wheres = (revisions) =>
            scanCommits(revisions).leaks.map((leak) => leak.where);

        test("flags a file as the commit that adds it holds it, though a later commit removes it", () => {
            const base = commit("chore: start", { "README.md": "Hello\n" });
            const adds = commit("docs: a note", {
                "notes.md": `As ${TICKET} asked.\n`,
            });
            const removes = commit("docs: drop the note", {
                "notes.md": null,
            });

            expect(scanCommits([removes, `^${base}`]).commits).toBe(2);
            expect(wheres([removes, `^${base}`])).toEqual([
                `${short(adds)} notes.md:1`,
            ]);
        });

        test("flags the message, its keyword line aside", () => {
            const base = commit("chore: start", { "README.md": "Hello\n" });
            const head = commit(
                `fix: as ${TICKET} asked\n\nSome text.\n\nFixes ${TICKET}`,
                { "README.md": "Hello again\n" },
            );

            expect(wheres([head, `^${base}`])).toEqual([
                `${short(head)} message:1`,
            ]);
        });

        test("leaves a file the commits do not change", () => {
            const base = commit("chore: start", {
                "notes.md": `As ${TICKET} asked.\n`,
            });
            const head = commit("docs: a readme", { "README.md": "Hello\n" });

            expect(wheres([head, `^${base}`])).toEqual([]);
        });

        test("keeps a file's exemption", () => {
            const base = commit("chore: start", { "README.md": "Hello\n" });
            const head = commit("test: record a page", {
                "src/__tests__/fixtures/github_dom_2025_02/manifest.json": `"${PRIVATE_REPOSITORY}"\n`,
            });

            expect(wheres([head, `^${base}`])).toEqual([]);
        });
    });

    describe("pre-push", () => {
        const prePush = (line) =>
            spawnSync("sh", [path.join(__dirname, "pre-push"), "origin"], {
                cwd: clone,
                env: environment,
                input: `${line}\n`,
                encoding: "utf8",
            });

        test("scans only the commits no remote holds", () => {
            commit("chore: start", { "notes.md": `As ${TICKET} asked.\n` });
            git("push", "--quiet", "origin", "HEAD:refs/heads/main");
            const head = commit(`fix: as ${TICKET} asked`, {
                "README.md": "Hello\n",
            });

            const result = prePush(
                `refs/heads/feature ${head} refs/heads/feature ${ZERO}`,
            );

            expect(result.status).toBe(1);
            expect(result.stderr).toContain(`${short(head)} message:1`);
            expect(result.stderr).not.toContain("notes.md");
        });

        test("stops at the remote's tip, which no remote-tracking ref follows", () => {
            const tip = commit("chore: start", {
                "notes.md": `As ${TICKET} asked.\n`,
            });
            const head = commit("docs: a readme", { "README.md": "Hello\n" });

            const result = prePush(
                `refs/notes/stack ${head} refs/notes/stack ${tip}`,
            );

            expect(result.stderr).toBe("");
            expect(result.status).toBe(0);
        });

        test("lets a deletion through", () => {
            const head = commit(`fix: as ${TICKET} asked`, {
                "README.md": "Hello\n",
            });

            expect(
                prePush(`(delete) ${ZERO} refs/heads/feature ${head}`).status,
            ).toBe(0);
        });
    });
});
