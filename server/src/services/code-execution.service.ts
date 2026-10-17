import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type SupportedCodingLanguage = "Python" | "Java" | "C" | "C++" | "JavaScript";

export interface CodingExecutionTestCase {
  id: string;
  input: unknown;
  expectedOutput: unknown;
  weight: number;
  isHidden: boolean;
}

export interface CodingExecutionTestResult {
  id: string;
  passed: boolean;
  hidden: boolean;
  input?: string;
  expectedOutput?: string;
  actualOutput?: string;
  executionTimeMs?: number;
  error?: string;
}


export interface CustomCodingExecutionResult {
  language: SupportedCodingLanguage;
  status: "PASSED" | "ERROR" | "TIME_LIMIT" | "MEMORY_LIMIT";
  executionTimeMs: number;
  output: string;
  error: string | null;
}

export interface CodingExecutionResult {
  language: SupportedCodingLanguage;
  status: "PASSED" | "FAILED" | "ERROR" | "TIME_LIMIT" | "MEMORY_LIMIT";
  passedTests: number;
  totalTests: number;
  score: number;
  executionTimeMs: number;
  compilerOutput: string | null;
  runtimeOutput: string | null;
  failedTestCase: string | null;
  testResults: CodingExecutionTestResult[];
}

type CaseExecutionStatus = CodingExecutionResult["status"];

interface CaseExecutionOutcome {
  status: CaseExecutionStatus;
  weight: number;
  result: CodingExecutionTestResult;
}

const STATUS_PRIORITY: Record<CaseExecutionStatus, number> = {
  PASSED: 0,
  FAILED: 1,
  ERROR: 2,
  MEMORY_LIMIT: 3,
  TIME_LIMIT: 4,
};

export function summarizeCodingExecution(outcomes: CaseExecutionOutcome[]) {
  const validWeights = outcomes.map(({ weight }) =>
    Number.isFinite(weight) && weight > 0 ? weight : 1,
  );
  const totalWeight = validWeights.reduce((sum, weight) => sum + weight, 0);
  const earnedWeight = outcomes.reduce(
    (sum, outcome, index) => sum + (outcome.status === "PASSED" ? validWeights[index] : 0),
    0,
  );
  const status = outcomes.reduce<CaseExecutionStatus>(
    (current, outcome) => STATUS_PRIORITY[outcome.status] > STATUS_PRIORITY[current]
      ? outcome.status
      : current,
    "PASSED",
  );
  // Never return hidden test inputs, expected values, actual output, or internal
  // diagnostics. Keep only the pass/fail signal and timing for hidden cases.
  let hiddenResultIndex = 0;
  const testResults = outcomes.map(({ result }) => {
    if (!result.hidden) return result;
    hiddenResultIndex += 1;
    return {
      id: `hidden-${hiddenResultIndex}`,
      passed: result.passed,
      hidden: true,
      ...(result.executionTimeMs === undefined ? {} : { executionTimeMs: result.executionTimeMs }),
      ...(result.passed ? {} : { error: "Hidden test case failed." }),
    } satisfies CodingExecutionTestResult;
  });
  const failedIndex = outcomes.findIndex(({ status: outcomeStatus }) => outcomeStatus !== "PASSED");
  const failed = failedIndex < 0 ? undefined : outcomes[failedIndex];

  return {
    status,
    passedTests: outcomes.filter(({ status: outcomeStatus }) => outcomeStatus === "PASSED").length,
    totalTests: outcomes.length,
    score: totalWeight > 0 ? Math.round((earnedWeight / totalWeight) * 100) : 0,
    failedTestCase: failed ? (failed.result.hidden ? "hidden-test-case" : failed.result.id) : null,
    testResults,
  };
}

const LANGUAGE_CONFIG: Record<SupportedCodingLanguage, {
  image: string;
  fileName: string;
  compile?: string[];
  run: string[];
}> = {
  Python: {
    image: "python:3.12-alpine",
    fileName: "main.py",
    run: ["python", "/workspace/main.py"],
  },
  JavaScript: {
    image: "node:22-alpine",
    fileName: "main.js",
    run: ["node", "/workspace/main.js"],
  },
  Java: {
    image: "eclipse-temurin:21-jdk-alpine",
    fileName: "Main.java",
    compile: ["javac", "/workspace/Main.java"],
    run: ["java", "-cp", "/workspace", "Main"],
  },
  C: {
    image: "gcc:14-bookworm",
    fileName: "main.c",
    compile: ["gcc", "-O2", "-std=c17", "/workspace/main.c", "-o", "/workspace/main"],
    run: ["/workspace/main"],
  },
  "C++": {
    image: "gcc:14-bookworm",
    fileName: "main.cpp",
    compile: ["g++", "-O2", "-std=c++17", "/workspace/main.cpp", "-o", "/workspace/main"],
    run: ["/workspace/main"],
  },
};

const DOCKER_COMMON_ARGS = [
  "--rm",
  "--network", "none",
  "--memory", "256m",
  "--cpus", "1",
  "--pids-limit", "64",
  "--read-only",
  "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
  "--cap-drop", "ALL",
  "--security-opt", "no-new-privileges",
];

const COMPILE_TIMEOUT_MS = 15_000;
const RUN_TIMEOUT_MS = 5_000;
const MAX_OUTPUT_BYTES = 64 * 1024;

export function normalizeCodingLanguage(value: string): SupportedCodingLanguage {
  const normalized = value.trim().toLowerCase();
  if (normalized === "python" || normalized === "py") return "Python";
  if (normalized === "java") return "Java";
  if (normalized === "c") return "C";
  if (normalized === "c++" || normalized === "cpp") return "C++";
  if (normalized === "javascript" || normalized === "js" || normalized === "node.js") return "JavaScript";
  throw new Error("Unsupported coding language. Supported languages: Python, Java, C, C++, JavaScript.");
}

function valueToStdin(value: unknown): string {
  if (typeof value === "string") return value.endsWith("\n") ? value : `${value}\n`;
  if (value === null || value === undefined) return "\n";
  return `${JSON.stringify(value)}\n`;
}

function valueToExpected(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return JSON.stringify(value);
}

export function normalizeOutput(value: string): string {
  return value.replace(/\r\n/g, "\n").trim().replace(/[ \t]+/g, " ");
}

function dockerArgs(
  workspace: string,
  image: string,
  command: string[],
  writableWorkspace = false,
): string[] {
  const mount = `${workspace}:/workspace${writableWorkspace ? "" : ":ro"}`;
  const containerName = path.basename(workspace).toLowerCase();
  return ["run", "-i", "--name", containerName, ...DOCKER_COMMON_ARGS, "-v", mount, image, ...command];
}

function runProcess(
  command: string,
  args: string[],
  options: { input?: string; timeoutMs: number; containerName?: string },
): Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const append = (target: "stdout" | "stderr", chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (target === "stdout") stdout = `${stdout}${text}`.slice(0, MAX_OUTPUT_BYTES);
      else stderr = `${stderr}${text}`.slice(0, MAX_OUTPUT_BYTES);
    };

    child.stdout.on("data", (chunk: Buffer) => append("stdout", chunk));
    child.stderr.on("data", (chunk: Buffer) => append("stderr", chunk));

    const timer = setTimeout(() => {
      timedOut = true;
      if (options.containerName) {
        execFile(
          "docker",
          ["kill", options.containerName],
          { timeout: 3_000 },
          () => child.kill("SIGKILL"),
        );
      } else {
        child.kill("SIGKILL");
      }
    }, options.timeoutMs);

    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });

    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut });
    });

    if (options.input !== undefined) child.stdin.write(options.input);
    child.stdin.end();
  });
}

async function ensureDockerAvailable(): Promise<void> {
  try {
    await new Promise<void>((resolve, reject) => {
      execFile("docker", ["info", "--format", "{{.ServerVersion}}"], { timeout: 5_000 }, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  } catch {
    throw new Error("Docker is unavailable. Start Docker Desktop or the Docker service before running coding tests.");
  }
}

async function compileIfRequired(
  workspace: string,
  config: typeof LANGUAGE_CONFIG[SupportedCodingLanguage],
): Promise<{ ok: boolean; output: string | null; timedOut: boolean; memoryLimited: boolean }> {
  if (!config.compile) return { ok: true, output: null, timedOut: false, memoryLimited: false };

  const result = await runProcess(
    "docker",
    dockerArgs(workspace, config.image, config.compile, true),
    { timeoutMs: COMPILE_TIMEOUT_MS, containerName: path.basename(workspace).toLowerCase() },
  );

  const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim() || null;
  return {
    ok: result.code === 0 && !result.timedOut,
    output,
    timedOut: result.timedOut,
    memoryLimited: !result.timedOut && (result.code === 137 || result.signal === "SIGKILL"),
  };
}

async function executeSingleInput(input: {
  language: string;
  sourceCode: string;
  stdin: string;
}): Promise<CustomCodingExecutionResult> {
  if (!input.sourceCode.trim()) throw new Error("Source code cannot be empty.");
  if (input.sourceCode.length > 100_000) throw new Error("Source code is too large.");
  if (input.stdin.length > 16_384) throw new Error("Custom input is too large. Maximum size is 16 KB.");

  const language = normalizeCodingLanguage(input.language);
  const config = LANGUAGE_CONFIG[language];
  await ensureDockerAvailable();

  const workspace = await mkdtemp(path.join(os.tmpdir(), "talentbridge-custom-"));
  const startedAt = Date.now();

  try {
    await writeFile(path.join(workspace, config.fileName), input.sourceCode, "utf8");

    const compile = await compileIfRequired(workspace, config);
    if (!compile.ok) {
      return {
        language,
        status: compile.timedOut ? "TIME_LIMIT" : compile.memoryLimited ? "MEMORY_LIMIT" : "ERROR",
        executionTimeMs: Date.now() - startedAt,
        output: "",
        error: compile.memoryLimited
          ? "Compilation exceeded the memory limit."
          : compile.output ?? "Compilation failed.",
      };
    }

    const result = await runProcess(
      "docker",
      dockerArgs(workspace, config.image, config.run),
      { input: input.stdin, timeoutMs: RUN_TIMEOUT_MS, containerName: path.basename(workspace).toLowerCase() },
    );

    const output = result.stdout.slice(0, MAX_OUTPUT_BYTES);
    const error = result.stderr.slice(0, MAX_OUTPUT_BYTES).trim();

    if (result.timedOut) {
      return {
        language,
        status: "TIME_LIMIT",
        executionTimeMs: Date.now() - startedAt,
        output,
        error: "Time limit exceeded.",
      };
    }

    if (result.code === 137 || result.signal === "SIGKILL") {
      return {
        language,
        status: "MEMORY_LIMIT",
        executionTimeMs: Date.now() - startedAt,
        output,
        error: "The program exceeded its memory limit or was terminated by the execution environment.",
      };
    }

    if (result.code !== 0) {
      return {
        language,
        status: "ERROR",
        executionTimeMs: Date.now() - startedAt,
        output,
        error: error || `Process exited with code ${result.code ?? "unknown"}.`,
      };
    }

    return {
      language,
      status: "PASSED",
      executionTimeMs: Date.now() - startedAt,
      output,
      error: error || null,
    };
  } finally {
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function executeCustomInput(input: {
  language: string;
  sourceCode: string;
  stdin: string;
}): Promise<CustomCodingExecutionResult> {
  return executeSingleInput(input);
}

export async function executeCodingSubmission(input: {
  language: string;
  sourceCode: string;
  testCases: CodingExecutionTestCase[];
}): Promise<CodingExecutionResult> {
  if (!input.sourceCode.trim()) throw new Error("Source code cannot be empty.");
  if (input.testCases.length === 0) throw new Error("No test cases are configured for this coding question.");

  const language = normalizeCodingLanguage(input.language);
  const config = LANGUAGE_CONFIG[language];
  await ensureDockerAvailable();

  const workspace = await mkdtemp(path.join(os.tmpdir(), "talentbridge-code-"));
  const startedAt = Date.now();

  try {
    await writeFile(path.join(workspace, config.fileName), input.sourceCode, "utf8");

    const compile = await compileIfRequired(workspace, config);
    if (!compile.ok) {
      return {
        language,
        status: compile.timedOut ? "TIME_LIMIT" : compile.memoryLimited ? "MEMORY_LIMIT" : "ERROR",
        passedTests: 0,
        totalTests: input.testCases.length,
        score: 0,
        executionTimeMs: Date.now() - startedAt,
        compilerOutput: compile.memoryLimited
          ? "Compilation exceeded the memory limit."
          : compile.output,
        runtimeOutput: null,
        failedTestCase: null,
        testResults: input.testCases.map((testCase, index) => ({
          // Compilation fails before any case executes. Hidden case IDs must
          // still be redacted on this early-return path, just like runtime results.
          id: testCase.isHidden ? `hidden-${input.testCases
            .slice(0, index + 1)
            .filter((candidate) => candidate.isHidden).length}` : testCase.id,
          passed: false,
          hidden: testCase.isHidden,
          error: testCase.isHidden
            ? "Hidden test case could not be evaluated."
            : compile.output ?? "Compilation failed.",
        })),
      };
    }

    const outcomes: CaseExecutionOutcome[] = [];
    let runtimeOutput: string | null = null;

    for (const testCase of input.testCases) {
      const inputText = valueToStdin(testCase.input);
      const expectedText = valueToExpected(testCase.expectedOutput);
      const testStarted = Date.now();
      const result = await runProcess(
        "docker",
        dockerArgs(workspace, config.image, config.run),
        {
          input: inputText,
          timeoutMs: RUN_TIMEOUT_MS,
          containerName: path.basename(workspace).toLowerCase(),
        },
      );
      const executionTimeMs = Date.now() - testStarted;
      const actualOutput = result.stdout.trim();
      // Aggregate output is returned to the client, so never include output or
      // stderr generated while evaluating a hidden test case.
      if (!testCase.isHidden) {
        runtimeOutput = [result.stdout, result.stderr].filter(Boolean).join("\n").trim() || runtimeOutput;
      }

      let status: CaseExecutionStatus;
      let testResult: CodingExecutionTestResult;

      if (result.timedOut) {
        status = "TIME_LIMIT";
        testResult = {
          id: testCase.id,
          passed: false,
          hidden: testCase.isHidden,
          executionTimeMs,
          error: "Time limit exceeded.",
        };
      } else if (result.code === 137 || result.signal === "SIGKILL") {
        status = "MEMORY_LIMIT";
        testResult = {
          id: testCase.id,
          passed: false,
          hidden: testCase.isHidden,
          executionTimeMs,
          error: "The program exceeded its memory limit or was terminated by the execution environment.",
        };
      } else if (result.code !== 0) {
        status = "ERROR";
        testResult = {
          id: testCase.id,
          passed: false,
          hidden: testCase.isHidden,
          executionTimeMs,
          error: testCase.isHidden
            ? "Hidden test case failed during execution."
            : result.stderr.slice(0, MAX_OUTPUT_BYTES).trim() || `Process exited with code ${result.code ?? "unknown"}.`,
        };
      } else {
        const passed = normalizeOutput(actualOutput) === normalizeOutput(expectedText);
        status = passed ? "PASSED" : "FAILED";
        testResult = {
          id: testCase.id,
          passed,
          hidden: testCase.isHidden,
          input: testCase.isHidden ? undefined : inputText.trimEnd(),
          expectedOutput: testCase.isHidden ? undefined : expectedText,
          actualOutput: testCase.isHidden ? undefined : actualOutput,
          executionTimeMs,
          error: passed ? undefined : "Output did not match the expected result.",
        };
      }

      outcomes.push({ status, weight: testCase.weight, result: testResult });
    }

    const summary = summarizeCodingExecution(outcomes);

    return {
      language,
      ...summary,
      executionTimeMs: Date.now() - startedAt,
      compilerOutput: null,
      runtimeOutput,
    };

  } finally {
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined);
  }
}
