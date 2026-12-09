module.exports = {
    testEnvironment: "jsdom",
    roots: ["<rootDir>/src", "<rootDir>/scripts"],
    testMatch: ["**/*.test.js"],
    transform: {
        "^.+\\.js$": ["@swc/jest"],
    },
};
