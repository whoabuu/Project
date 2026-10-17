import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  executeCodingSubmission,
  normalizeOutput,
  summarizeCodingExecution,
} from "../src/services/code-execution.service.ts";

test("normalizes line endings and insignificant surrounding whitespace", () => {
  assert.equal(normalizeOutput("  42\r\n"), "42");
  assert.equal(normalizeOutput("hello\tworld\n"), "hello world");
});

test("summarizes every test case and calculates a weighted partial score", () => {
  const summary = summarizeCodingExecution([
    {
      status: "PASSED",
      weight: 1,
      result: { id: "sample-1", passed: true, hidden: false },
    },
    {
      status: "FAILED",
      weight: 2,
      result: { id: "sample-2", passed: false, hidden: false, error: "Mismatch" },
    },
    {
      status: "PASSED",
      weight: 3,
      result: { id: "hidden-1", passed: true, hidden: true },
    },
  ]);

  assert.equal(summary.status, "FAILED");
  assert.equal(summary.passedTests, 2);
  assert.equal(summary.totalTests, 3);
  assert.equal(summary.score, 67);
  assert.equal(summary.failedTestCase, "sample-2");
  assert.equal(summary.testResults.length, 3);
});

test("uses a safe default weight when a test weight is invalid", () => {
  const summary = summarizeCodingExecution([
    {
      status: "PASSED",
      weight: Number.NaN,
      result: { id: "case-1", passed: true, hidden: false },
    },
    {
      status: "FAILED",
      weight: -10,
      result: { id: "case-2", passed: false, hidden: false },
    },
  ]);

  assert.equal(summary.score, 50);
  assert.equal(summary.totalTests, 2);
});

test("reports the most severe execution outcome while retaining all case results", () => {
  const summary = summarizeCodingExecution([
    {
      status: "ERROR",
      weight: 1,
      result: { id: "case-1", passed: false, hidden: false, error: "Runtime error" },
    },
    {
      status: "TIME_LIMIT",
      weight: 1,
      result: { id: "case-2", passed: false, hidden: true, error: "Time limit exceeded" },
    },
    {
      status: "PASSED",
      weight: 1,
      result: { id: "case-3", passed: true, hidden: false },
    },
  ]);

  assert.equal(summary.status, "TIME_LIMIT");
  assert.equal(summary.passedTests, 1);
  assert.equal(summary.totalTests, 3);
  assert.deepEqual(summary.testResults.map((result) => result.id), ["case-1", "hidden-1", "case-3"]);
});

test("redacts hidden case details and does not identify hidden failures", () => {
  const summary = summarizeCodingExecution([
    {
      status: "FAILED",
      weight: 1,
      result: {
        id: "secret-case-id",
        passed: false,
        hidden: true,
        input: "SECRET_INPUT_123",
        expectedOutput: "SECRET_EXPECTED_456",
        actualOutput: "SECRET_ACTUAL_789",
        error: "SECRET_DIAGNOSTIC",
        executionTimeMs: 12,
      },
    },
  ]);

  assert.equal(summary.failedTestCase, "hidden-test-case");
  assert.deepEqual(summary.testResults[0], {
    id: "hidden-1",
    passed: false,
    hidden: true,
    executionTimeMs: 12,
    error: "Hidden test case failed.",
  });
  assert.equal(JSON.stringify(summary).includes("SECRET_INPUT_123"), false);
  assert.equal(JSON.stringify(summary).includes("SECRET_EXPECTED_456"), false);
  assert.equal(JSON.stringify(summary).includes("SECRET_ACTUAL_789"), false);
  assert.equal(JSON.stringify(summary).includes("SECRET_DIAGNOSTIC"), false);
  assert.equal(JSON.stringify(summary).includes("secret-case-id"), false);
});

test("returns PASSED only when every case passes", () => {
  const summary = summarizeCodingExecution([
    {
      status: "PASSED",
      weight: 1,
      result: { id: "case-1", passed: true, hidden: false },
    },
    {
      status: "PASSED",
      weight: 1,
      result: { id: "case-2", passed: true, hidden: true },
    },
  ]);

  assert.equal(summary.status, "PASSED");
  assert.equal(summary.score, 100);
  assert.equal(summary.failedTestCase, null);
});


test("executes every configured case after a mismatch and reports weighted results", async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "talentbridge-test-docker-"));
  const dockerPath = path.join(tempDirectory, "docker");
  const executionLog = path.join(tempDirectory, "executions.log");
  const originalPath = process.env.PATH ?? "";
  const originalLog = process.env.DOCKER_TEST_LOG;

  await writeFile(dockerPath, `#!/bin/sh
if [ "$1" = "info" ]; then
  printf '27.0\n'
  exit 0
fi
if [ "$1" = "kill" ]; then exit 0; fi
if [ "$1" = "run" ]; then
  input="$(cat)"
  printf '%s\n' "$input" >> "$DOCKER_TEST_LOG"
  case "$input" in
    1) printf '1\n' ;;
    2) printf 'wrong\n' ;;
    3) printf '3\n' ;;
    4) printf '4\n'; exit 7 ;;
    oom) exit 137 ;;
    *) printf 'unexpected input\n' >&2; exit 7 ;;
  esac
  exit 0
fi
exit 2
`);
  await chmod(dockerPath, 0o755);
  process.env.PATH = `${tempDirectory}:${originalPath}`;
  process.env.DOCKER_TEST_LOG = executionLog;

  try {
    const result = await executeCodingSubmission({
      language: "Python",
      sourceCode: "print('mocked')",
      testCases: [
        { id: "case-1", input: "1", expectedOutput: "1", weight: 1, isHidden: false },
        { id: "case-2", input: "2", expectedOutput: "2", weight: 2, isHidden: false },
        { id: "case-3", input: "3", expectedOutput: "3", weight: 3, isHidden: true },
        { id: "case-4", input: "4", expectedOutput: "4", weight: 1, isHidden: false },
      ],
    });

    const executedInputs = (await readFile(executionLog, "utf8")).trim().split("\n");
    assert.deepEqual(executedInputs, ["1", "2", "3", "4"]);
    assert.equal(result.status, "ERROR");
    assert.equal(result.passedTests, 2);
    assert.equal(result.totalTests, 4);
    assert.equal(result.score, 57);
    assert.equal(result.testResults.length, 4);
    assert.match(result.testResults[3].error ?? "", /Process exited with code 7/);
    assert.equal(result.testResults[2].input, undefined);
    assert.equal(result.testResults[2].expectedOutput, undefined);
    assert.equal(result.testResults[2].actualOutput, undefined);
    assert.equal(result.runtimeOutput?.includes("3\n"), false);

    const memoryLimited = await executeCodingSubmission({
      language: "Python",
      sourceCode: "print('mocked')",
      testCases: [
        { id: "oom-case", input: "oom", expectedOutput: "", weight: 1, isHidden: true },
      ],
    });
    assert.equal(memoryLimited.status, "MEMORY_LIMIT");
    assert.equal(memoryLimited.testResults[0].passed, false);
    assert.equal(memoryLimited.testResults[0].error, "Hidden test case failed.");
  } finally {
    process.env.PATH = originalPath;
    if (originalLog === undefined) delete process.env.DOCKER_TEST_LOG;
    else process.env.DOCKER_TEST_LOG = originalLog;
    await rm(tempDirectory, { recursive: true, force: true });
  }
});


test("redacts hidden test IDs when compilation fails", async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "talentbridge-test-compile-"));
  const dockerPath = path.join(tempDirectory, "docker");
  const originalPath = process.env.PATH ?? "";

  await writeFile(dockerPath, `#!/bin/sh
if [ "$1" = "info" ]; then printf '27.0\\n'; exit 0; fi
if [ "$1" = "kill" ]; then exit 0; fi
if [ "$1" = "run" ]; then printf 'Main.java:1: error: SECRET_COMPILER_DETAIL\\n' >&2; exit 1; fi
exit 2
`);
  await chmod(dockerPath, 0o755);
  process.env.PATH = `${tempDirectory}:${originalPath}`;

  try {
    const result = await executeCodingSubmission({
      language: "Java",
      sourceCode: "public class Main { invalid }",
      testCases: [
        { id: "visible-case-42", input: "1", expectedOutput: "1", weight: 1, isHidden: false },
        { id: "secret-hidden-id-A", input: "SECRET_INPUT_A", expectedOutput: "SECRET_EXPECTED_A", weight: 1, isHidden: true },
        { id: "secret-hidden-id-B", input: "SECRET_INPUT_B", expectedOutput: "SECRET_EXPECTED_B", weight: 1, isHidden: true },
      ],
    });

    assert.equal(result.status, "ERROR");
    assert.deepEqual(result.testResults.map((item) => item.id), [
      "visible-case-42", "hidden-1", "hidden-2",
    ]);
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes("secret-hidden-id-A"), false);
    assert.equal(serialized.includes("secret-hidden-id-B"), false);
    assert.equal(serialized.includes("SECRET_INPUT_A"), false);
    assert.equal(serialized.includes("SECRET_EXPECTED_B"), false);
    assert.equal(result.testResults[1].error, "Hidden test case could not be evaluated.");
  } finally {
    process.env.PATH = originalPath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
});
