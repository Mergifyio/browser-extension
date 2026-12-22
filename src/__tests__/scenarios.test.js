// Every scenario of fixtures/scenarios/, rendered by the extension as on
// github.com: its recorded page in the document, and every request the
// extension makes answered from the scenario alone. The extension must draw
// what the scenario shows, and ask github.com for nothing the scenario does
// not answer: a scenario a change no longer matches fails here, not in the
// screenshots taken from it.
const { TextDecoder } = require("node:util");
const { githubAnswers, listScenarios } = require("./scenarios");

// jsdom has none; the browser the extension runs in has one.
global.TextDecoder ??= TextDecoder;

// Importing the extension starts its page orchestrator, which draws on the
// page the URL and the document hold, as it does on github.com.
const { MERGE_BOX_ROW_ATTR, resetForNavigation } = require("../mergify");
const { CONDITIONS_SECTION_ATTR } = require("../queueConditionsSection");

const DRAW_TIMEOUT_MS = 2000;

// The text of what the extension drew in the merge box holding the row the
// scenario shows: that row, and the conditions section above it.
function drawnText(row) {
    const box = document.querySelector(
        `[${MERGE_BOX_ROW_ATTR}="${row}"]`,
    )?.parentElement;
    if (!box) return "";
    return Array.from(
        box.querySelectorAll(
            `:scope > [${MERGE_BOX_ROW_ATTR}="${row}"], :scope > [${CONDITIONS_SECTION_ATTR}]`,
        ),
        (element) => element.textContent,
    ).join("\n");
}

// What the extension drew once it shows the scenario's words, or when it has
// not after DRAW_TIMEOUT_MS.
async function waitUntilDrawn({ row, shows }) {
    const deadline = Date.now() + DRAW_TIMEOUT_MS;
    let text = drawnText(row);
    while (!shows.every((words) => text.includes(words))) {
        if (Date.now() > deadline) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
        text = drawnText(row);
    }
    return text;
}

test("names each state once in its set", () => {
    const names = listScenarios().map(({ set, name }) => `${set}: ${name}`);
    expect(new Set(names).size).toBe(names.length);
});

describe.each(listScenarios().map((scenario) => [scenario.set, scenario]))(
    "%s",
    (_set, scenario) => {
        const answers = githubAnswers(scenario);
        const requested = [];

        beforeEach(() => {
            localStorage.clear();
            global.fetch = jest.fn(async (url) => {
                const { pathname } = new URL(url, window.location.origin);
                requested.push(pathname);
                const answer = answers[pathname];
                return answer
                    ? {
                          ok: true,
                          status: 200,
                          text: async () => answer.body,
                          json: async () => JSON.parse(answer.body),
                      }
                    : { ok: false, status: 404, text: async () => "" };
            });
        });

        afterEach(() => {
            // Leave the pull request, as GitHub's navigation does: the
            // orchestrator drops its state and stops its polls.
            History.prototype.pushState.call(window.history, {}, "", "/");
            resetForNavigation();
            document.body.innerHTML = "";
            localStorage.clear();
        });

        test(scenario.name, async () => {
            const { pathname } = new URL(
                scenario.page.path,
                "https://github.com",
            );
            window.history.pushState({}, "", scenario.page.path);
            document.body.innerHTML = answers[pathname].body;

            const text = await waitUntilDrawn(scenario);

            for (const words of scenario.shows) expect(text).toContain(words);
            expect(requested.filter((path) => !answers[path])).toEqual([]);
        });
    },
);
