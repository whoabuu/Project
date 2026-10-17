import { prisma } from "../lib/prisma";
import { Prisma } from "../generated/prisma";
import { executeCodingSubmission, executeCustomInput } from "./code-execution.service";

const MAX_PROCTORING_WARNINGS = 2;
const BROWSER_INCIDENT_WINDOW_MS = 1500;

const BROWSER_INCIDENT_TYPES = new Set([
  "TAB_SWITCH",
  "WINDOW_BLUR",
  "VISIBILITY_CHANGE",
  "FULLSCREEN_EXIT",
]);

const PROCTORING_EVENT_TYPES = new Set([
  "TAB_SWITCH",
  "WINDOW_BLUR",
  "VISIBILITY_CHANGE",
  "FULLSCREEN_EXIT",
  "CAMERA_LOST",
  "MICROPHONE_LOST",
  "OTHER",
]);

export class AssessmentAttemptError extends Error {
  constructor(
    message: string,
    public readonly statusCode = 400
  ) {
    super(message);
    this.name = "AssessmentAttemptError";
  }
}

function sanitizeMetadata(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined) {
    return undefined;
  }

  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      return undefined;
    }
    return JSON.parse(serialized) as Prisma.InputJsonValue;
  } catch {
    return undefined;
  }
}

function secondsRemaining(expiresAt: Date | null): number {
  if (!expiresAt) return 0;
  return Math.max(0, Math.ceil((expiresAt.getTime() - Date.now()) / 1000));
}

async function getStudentId(userId: string): Promise<string | null> {
  const student = await prisma.studentProfile.findUnique({
    where: { userId },
    select: { id: true },
  });

  return student?.id ?? null;
}

export async function requireStudentId(userId: string): Promise<string> {
  const studentId = await getStudentId(userId);
  if (!studentId) {
    throw new AssessmentAttemptError("Student profile not found", 404);
  }
  return studentId;
}

async function expireAttemptIfNeeded(
  studentId: string,
  attemptId: string
): Promise<void> {
  const attempt = await prisma.assessmentAttempt.findFirst({
    where: {
      id: attemptId,
      studentId,
      status: "IN_PROGRESS",
    },
    select: {
      id: true,
      expiresAt: true,
    },
  });

  if (!attempt?.expiresAt || attempt.expiresAt > new Date()) {
    return;
  }

  await prisma.$transaction(async (tx) => {
    const current = await tx.assessmentAttempt.findFirst({
      where: {
        id: attemptId,
        studentId,
        status: "IN_PROGRESS",
      },
      select: {
        id: true,
        expiresAt: true,
      },
    });

    if (!current?.expiresAt || current.expiresAt > new Date()) {
      return;
    }

    await calculateAttemptScore(tx, current.id);
    await tx.assessmentAttempt.update({
      where: { id: current.id },
      data: {
        status: "AUTO_SUBMITTED",
        submissionReason: "TIME_EXPIRED",
        submittedAt: new Date(),
      },
    });

    await tx.proctoringSession.updateMany({
      where: { attemptId: current.id },
      data: { endedAt: new Date() },
    });
  });
}

async function normalizeAssessmentSchedule(
  assessmentId: string
): Promise<void> {
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    const assessment = await tx.assessment.findUnique({
      where: { id: assessmentId },
      select: {
        id: true,
        status: true,
        startsAt: true,
        endsAt: true,
      },
    });

    if (!assessment) return;

    if (
      (assessment.status === "PUBLISHED" || assessment.status === "ACTIVE") &&
      assessment.endsAt &&
      assessment.endsAt <= now
    ) {
      await tx.assessment.update({
        where: { id: assessment.id },
        data: { status: "CLOSED" },
      });
      return;
    }

    if (
      assessment.status === "PUBLISHED" &&
      (!assessment.startsAt || assessment.startsAt <= now)
    ) {
      await tx.assessment.update({
        where: { id: assessment.id },
        data: { status: "ACTIVE" },
      });
    }
  });
}

function questionSelect() {
  return {
    id: true,
    questionNumber: true,
    type: true,
    section: true,
    difficulty: true,
    title: true,
    description: true,
    options: true,
    codingLanguage: true,
    starterCode: true,
    constraints: true,
    topics: true,
    testCases: {
      where: { isHidden: false },
      orderBy: { createdAt: "asc" as const },
      select: {
        id: true,
        input: true,
        expectedOutput: true,
        isHidden: true,
        weight: true,
      },
    },
  };
}

export async function listPublishedAssessmentsForStudent(userId: string) {
  const studentId = await requireStudentId(userId);
  const now = new Date();

  const assessments = await prisma.assessment.findMany({
    where: {
      status: {
        in: ["PUBLISHED", "ACTIVE"],
      },
    },
    orderBy: [
      { startsAt: "asc" },
      { publishedAt: "desc" },
    ],
    include: {
      blueprint: true,
      _count: {
        select: { questions: true, attempts: true },
      },
      attempts: {
        where: { studentId },
        select: {
          id: true,
          status: true,
          startedAt: true,
          submittedAt: true,
          expiresAt: true,
          percentage: true,
        },
      },
    },
  });

  return assessments
    .filter((assessment) => !assessment.endsAt || assessment.endsAt > now)
    .map((assessment) => {
      const attempt = assessment.attempts[0] ?? null;
      const upcoming = Boolean(assessment.startsAt && assessment.startsAt > now);

      return {
        id: assessment.id,
        type: assessment.type,
        title: assessment.title,
        description: assessment.description,
        durationMinutes: assessment.durationMinutes,
        difficulty: assessment.difficulty,
        instructions: assessment.instructions,
        startsAt: assessment.startsAt,
        endsAt: assessment.endsAt,
        publishedAt: assessment.publishedAt,
        questionCount: assessment._count.questions,
        availability: upcoming ? "UPCOMING" : "AVAILABLE",
        attempt: attempt
          ? {
              id: attempt.id,
              status: attempt.status,
              startedAt: attempt.startedAt,
              submittedAt: attempt.submittedAt,
              expiresAt: attempt.expiresAt,
              percentage: attempt.percentage,
            }
          : null,
      };
    });
}

export async function getPublishedAssessmentForStudent(
  userId: string,
  assessmentId: string
) {
  const studentId = await requireStudentId(userId);
  const now = new Date();

  await normalizeAssessmentSchedule(assessmentId);

  const assessment = await prisma.assessment.findFirst({
    where: {
      id: assessmentId,
      status: { in: ["PUBLISHED", "ACTIVE"] },
    },
    include: {
      blueprint: true,
      _count: {
        select: { questions: true },
      },
      attempts: {
        where: { studentId },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          id: true,
          status: true,
          startedAt: true,
          submittedAt: true,
          expiresAt: true,
          percentage: true,
        },
      },
    },
  });

  if (!assessment) {
    throw new AssessmentAttemptError(
      "Assessment is not currently available",
      404
    );
  }

  if (assessment.startsAt && assessment.startsAt > now) {
    return {
      ...assessment,
      questionCount: assessment._count.questions,
      availability: "UPCOMING" as const,
      attempt: assessment.attempts[0] ?? null,
    };
  }

  if (assessment.endsAt && assessment.endsAt <= now) {
    throw new AssessmentAttemptError("Assessment has closed", 409);
  }

  return {
    ...assessment,
    questionCount: assessment._count.questions,
    availability: "AVAILABLE" as const,
    attempt: assessment.attempts[0] ?? null,
  };
}

export async function startAssessmentAttempt(
  userId: string,
  assessmentId: string,
  proctoring: {
    cameraGranted: boolean;
    microphoneGranted: boolean;
    fullscreenActive: boolean;
  }
) {
  const studentId = await requireStudentId(userId);

  if (!proctoring.cameraGranted || !proctoring.microphoneGranted) {
    throw new AssessmentAttemptError(
      "Camera and microphone access are required before starting the assessment",
      400
    );
  }

  if (!proctoring.fullscreenActive) {
    throw new AssessmentAttemptError(
      "Fullscreen mode is required before starting the assessment",
      400
    );
  }

  await normalizeAssessmentSchedule(assessmentId);

  const now = new Date();

  const attemptId = await prisma.$transaction(async (tx) => {
    const assessment = await tx.assessment.findFirst({
      where: {
        id: assessmentId,
        status: { in: ["PUBLISHED", "ACTIVE"] },
      },
      include: {
        questions: {
          orderBy: { questionNumber: "asc" },
          select: questionSelect(),
        },
      },
    });

    if (!assessment) {
      throw new AssessmentAttemptError(
        "Assessment is not currently available",
        409
      );
    }

    if (assessment.startsAt && assessment.startsAt > now) {
      throw new AssessmentAttemptError(
        `Assessment starts at ${assessment.startsAt.toISOString()}`,
        409
      );
    }

    if (assessment.endsAt && assessment.endsAt <= now) {
      throw new AssessmentAttemptError("Assessment has closed", 409);
    }

    const existing = await tx.assessmentAttempt.findUnique({
      where: {
        assessmentId_studentId: {
          assessmentId,
          studentId,
        },
      },
      include: { proctoringSession: true },
    });

    if (existing?.status === "IN_PROGRESS") {
  if (existing.expiresAt && existing.expiresAt <= now) {
    await calculateAttemptScore(tx, existing.id);

    await tx.assessmentAttempt.update({
      where: { id: existing.id },
      data: {
        status: "AUTO_SUBMITTED",
        submissionReason: "TIME_EXPIRED",
        submittedAt: now,
      },
    });

    await tx.proctoringSession.updateMany({
      where: { attemptId: existing.id },
      data: { endedAt: now },
    });

    return {
      attemptId: null,
      expiredPreviousAttempt: true,
    };
  }

  return {
    attemptId: existing.id,
    expiredPreviousAttempt: false,
  };
}

    if (existing) {
      throw new AssessmentAttemptError(
        "You have already submitted this assessment and cannot start another attempt",
        409
      );
    }

    const scheduleEnd = assessment.endsAt?.getTime() ?? Infinity;
    const durationEnd = now.getTime() + assessment.durationMinutes * 60_000;
    const expiresAt = new Date(Math.min(scheduleEnd, durationEnd));

    if (expiresAt <= now) {
      throw new AssessmentAttemptError("Assessment cannot be started now", 409);
    }

    const attempt = await tx.assessmentAttempt.create({
      data: {
        assessmentId,
        studentId,
        status: "IN_PROGRESS",
        startedAt: now,
        expiresAt,
        proctoringWarnings: 0,
        proctoringSession: {
          create: {
            cameraGranted: true,
            microphoneGranted: true,
            fullscreenActive: true,
            warningCount: 0,
            startedAt: now,
          },
        },
      },
      select: { id: true },
    });

    return {
      attemptId: attempt.id,
      expiredPreviousAttempt: false,
    };
  });

  if (attemptId.expiredPreviousAttempt) {
    throw new AssessmentAttemptError(
      "Your previous attempt has expired and was auto-submitted",
      409
    );
  }

  if (!attemptId.attemptId) {
    throw new AssessmentAttemptError(
      "Unable to start assessment attempt",
      500
    );
  }

  return buildAttemptResponse(attemptId.attemptId, studentId);
}


function jsonComparable(value: unknown): string {
  if (typeof value === "string") return value.trim();
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

async function calculateAttemptScore(tx: Prisma.TransactionClient, attemptId: string) {
  const attempt = await tx.assessmentAttempt.findUnique({
    where: { id: attemptId },
    select: { assessmentId: true },
  });

  if (!attempt) throw new AssessmentAttemptError("Assessment attempt not found", 404);

  const questions = await tx.assessmentQuestion.findMany({
    where: { assessmentId: attempt.assessmentId },
    orderBy: { questionNumber: "asc" },
    select: { id: true, type: true, correctAnswer: true },
  });

  const answers = await tx.assessmentAnswer.findMany({
    where: { attemptId },
    select: { questionId: true, answer: true },
  });

  const submissions = await tx.codingSubmission.findMany({
    where: { attemptId },
    orderBy: [{ questionId: "asc" }, { submittedAt: "desc" }],
    select: { questionId: true, status: true },
  });

  const latestSubmission = new Map<string, string>();
  for (const submission of submissions) {
    if (!latestSubmission.has(submission.questionId)) {
      latestSubmission.set(submission.questionId, submission.status);
    }
  }

  const answerMap = new Map(answers.map((answer) => [answer.questionId, answer.answer]));
  let score = 0;
  const maxScore = questions.length;

  for (const question of questions) {
    if (question.type === "MCQ") {
      const answer = answerMap.get(question.id);
      const isCorrect = answer !== null && answer !== undefined && jsonComparable(answer) === jsonComparable(question.correctAnswer);
      await tx.assessmentAnswer.updateMany({
        where: { attemptId, questionId: question.id },
        data: { isCorrect, score: isCorrect ? 1 : 0 },
      });
      if (isCorrect) score += 1;
    } else {
      const manuallySubmitted = answerMap.get(question.id) === "SUBMITTED";
      const passed = latestSubmission.get(question.id) === "PASSED";
      if (manuallySubmitted && passed) score += 1;
    }
  }

  const percentage = maxScore === 0 ? 0 : Number(((score / maxScore) * 100).toFixed(2));
  await tx.assessmentAttempt.update({
    where: { id: attemptId },
    data: { score, maxScore, percentage },
  });

  return { score, maxScore, percentage };
}

async function buildAttemptResponse(attemptId: string, studentId: string) {
  await expireAttemptIfNeeded(studentId, attemptId);

  const attempt = await prisma.assessmentAttempt.findFirst({
    where: {
      id: attemptId,
      studentId,
    },
    include: {
      assessment: {
        select: {
          id: true,
          type: true,
          title: true,
          description: true,
          durationMinutes: true,
          difficulty: true,
          instructions: true,
          startsAt: true,
          endsAt: true,
        },
      },
      answers: {
        select: {
          questionId: true,
          answer: true,
          isCorrect: true,
          score: true,
          answeredAt: true,
        },
      },
      proctoringSession: {
        select: {
          id: true,
          cameraGranted: true,
          microphoneGranted: true,
          fullscreenActive: true,
          warningCount: true,
          startedAt: true,
          endedAt: true,
        },
      },
    },
  });

  if (!attempt) {
    throw new AssessmentAttemptError("Assessment attempt not found", 404);
  }

  const questions = await prisma.assessmentQuestion.findMany({
    where: { assessmentId: attempt.assessmentId },
    orderBy: { questionNumber: "asc" },
    select: questionSelect(),
  });

  const codingSubmissions = await prisma.codingSubmission.findMany({
    where: { attemptId },
    orderBy: [{ questionId: "asc" }, { submittedAt: "desc" }],
    select: {
      id: true,
      questionId: true,
      language: true,
      status: true,
      score: true,
      executionTimeMs: true,
      compilerOutput: true,
      submittedAt: true,
      updatedAt: true,
    },
  });

  const latestCodingSubmission = new Map<string, (typeof codingSubmissions)[number]>();
  for (const submission of codingSubmissions) {
    if (!latestCodingSubmission.has(submission.questionId)) {
      latestCodingSubmission.set(submission.questionId, submission);
    }
  }

  const responseQuestions = questions.map((question) => ({
    ...question,
    latestCodingSubmission: question.type === "CODING"
      ? latestCodingSubmission.get(question.id) ?? null
      : null,
  }));

  return {
    id: attempt.id,
    status: attempt.status,
    submissionReason: attempt.submissionReason,
    startedAt: attempt.startedAt,
    submittedAt: attempt.submittedAt,
    expiresAt: attempt.expiresAt,
    score: attempt.score,
    maxScore: attempt.maxScore,
    percentage: attempt.percentage,
    proctoringWarnings: attempt.proctoringWarnings,
    remainingSeconds: attempt.status === "IN_PROGRESS" ? secondsRemaining(attempt.expiresAt) : 0,
    assessment: attempt.assessment,
    questions: responseQuestions,
    answers: attempt.answers.map((answer) => ({
      questionId: answer.questionId,
      answer: answer.answer,
      answeredAt: answer.answeredAt,
      ...(attempt.status !== "IN_PROGRESS"
        ? { isCorrect: answer.isCorrect, score: answer.score }
        : {}),
    })),
    proctoringSession: attempt.proctoringSession,
  };
}

export async function getAssessmentAttemptForStudent(
  userId: string,
  attemptId: string
) {
  const studentId = await requireStudentId(userId);
  return buildAttemptResponse(attemptId, studentId);
}


export async function runCodingQuestion(
  userId: string,
  attemptId: string,
  questionId: string,
  language: string,
  sourceCode: string,
) {
  const studentId = await requireStudentId(userId);
  await expireAttemptIfNeeded(studentId, attemptId);

  if (!sourceCode || sourceCode.length > 100_000) {
    throw new AssessmentAttemptError("Source code is empty or too large", 400);
  }

  return prisma.$transaction(async (tx) => {
    const attempt = await tx.assessmentAttempt.findFirst({
      where: { id: attemptId, studentId, status: "IN_PROGRESS" },
      select: { id: true },
    });

    if (!attempt) throw new AssessmentAttemptError("Assessment attempt is not active", 409);

    const question = await tx.assessmentQuestion.findFirst({
      where: { id: questionId, assessment: { attempts: { some: { id: attemptId } } } },
      include: {
        testCases: {
          orderBy: { createdAt: "asc" },
          select: { id: true, input: true, expectedOutput: true, isHidden: true, weight: true },
        },
      },
    });

    if (!question) throw new AssessmentAttemptError("Question does not belong to this assessment", 404);
    if (question.type !== "CODING") throw new AssessmentAttemptError("Only coding questions can be compiled", 400);

    // A new compile/test run invalidates any previous manual submission for this question.
    await tx.assessmentAnswer.deleteMany({
      where: { attemptId, questionId },
    });

    const submission = await tx.codingSubmission.create({
      data: {
        attemptId,
        questionId,
        language,
        sourceCode,
        status: "RUNNING",
        submittedAt: new Date(),
      },
      select: { id: true },
    });

    return { submission, question };
  }).then(async ({ submission, question }) => {
    let result;
    try {
      result = await executeCodingSubmission({
        language,
        sourceCode,
        testCases: question.testCases.map((testCase) => ({
          id: testCase.id,
          input: testCase.input,
          expectedOutput: testCase.expectedOutput,
          weight: testCase.weight,
          isHidden: testCase.isHidden,
        })),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Code execution failed";
      await prisma.codingSubmission.update({
        where: { id: submission.id },
        data: { status: "ERROR", compilerOutput: message, score: 0, updatedAt: new Date() },
      });
      throw new AssessmentAttemptError(message, 503);
    }

    const statusMap: Record<typeof result.status, "PASSED" | "FAILED" | "ERROR" | "TIME_LIMIT" | "MEMORY_LIMIT"> = {
      PASSED: "PASSED",
      FAILED: "FAILED",
      ERROR: "ERROR",
      TIME_LIMIT: "TIME_LIMIT",
      MEMORY_LIMIT: "MEMORY_LIMIT",
    };

    await prisma.codingSubmission.update({
      where: { id: submission.id },
      data: {
        status: statusMap[result.status],
        score: result.status === "PASSED" ? 100 : result.score,
        executionTimeMs: result.executionTimeMs,
        compilerOutput: result.compilerOutput ?? result.runtimeOutput,
        updatedAt: new Date(),
      },
    });

    return result;
  });
}

export async function runCustomCodingInput(
  userId: string,
  attemptId: string,
  questionId: string,
  language: string,
  sourceCode: string,
  stdin: string,
) {
  const studentId = await requireStudentId(userId);
  await expireAttemptIfNeeded(studentId, attemptId);

  if (typeof sourceCode !== "string" || !sourceCode.trim() || sourceCode.length > 100_000) {
    throw new AssessmentAttemptError("Source code is empty or too large", 400);
  }
  if (typeof stdin !== "string" || stdin.length > 16_384) {
    throw new AssessmentAttemptError("Custom input is too large. Maximum size is 16 KB.", 400);
  }

  const attempt = await prisma.assessmentAttempt.findFirst({
    where: { id: attemptId, studentId, status: "IN_PROGRESS" },
    select: { id: true },
  });

  if (!attempt) {
    throw new AssessmentAttemptError("Assessment attempt is not active", 409);
  }

  const question = await prisma.assessmentQuestion.findFirst({
    where: {
      id: questionId,
      type: "CODING",
      assessment: { attempts: { some: { id: attemptId } } },
    },
    select: { id: true },
  });

  if (!question) {
    throw new AssessmentAttemptError("Coding question does not belong to this assessment", 404);
  }

  try {
    return await executeCustomInput({ language, sourceCode, stdin });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Code execution failed";
    throw new AssessmentAttemptError(message, 503);
  }
}

export async function submitCodingQuestion(
  userId: string,
  attemptId: string,
  questionId: string,
) {
  const studentId = await requireStudentId(userId);
  await expireAttemptIfNeeded(studentId, attemptId);

  return prisma.$transaction(async (tx) => {
    const attempt = await tx.assessmentAttempt.findFirst({
      where: { id: attemptId, studentId, status: "IN_PROGRESS" },
      select: { id: true },
    });

    if (!attempt) {
      throw new AssessmentAttemptError("Assessment attempt is not active", 409);
    }

    const question = await tx.assessmentQuestion.findFirst({
      where: {
        id: questionId,
        type: "CODING",
        assessment: { attempts: { some: { id: attemptId } } },
      },
      select: { id: true },
    });

    if (!question) {
      throw new AssessmentAttemptError("Coding question does not belong to this assessment", 404);
    }

    const latestSubmission = await tx.codingSubmission.findFirst({
      where: { attemptId, questionId },
      orderBy: { submittedAt: "desc" },
      select: { id: true, status: true, language: true },
    });

    if (!latestSubmission || latestSubmission.status !== "PASSED") {
      throw new AssessmentAttemptError(
        "Compile & Run must pass every test case before this question can be submitted.",
        409,
      );
    }

    const answer = await tx.assessmentAnswer.upsert({
      where: { attemptId_questionId: { attemptId, questionId } },
      create: {
        attemptId,
        questionId,
        answer: "SUBMITTED",
        answeredAt: new Date(),
      },
      update: {
        answer: "SUBMITTED",
        answeredAt: new Date(),
      },
      select: { questionId: true, answer: true, answeredAt: true },
    });

    return {
      ...answer,
      submissionId: latestSubmission.id,
      language: latestSubmission.language,
    };
  });
}

export async function saveAssessmentAnswer(
  userId: string,
  attemptId: string,
  questionId: string,
  answer: string | null
) {
  const studentId = await requireStudentId(userId);
  await expireAttemptIfNeeded(studentId, attemptId);

  return prisma.$transaction(async (tx) => {
    const attempt = await tx.assessmentAttempt.findFirst({
      where: { id: attemptId, studentId },
      select: { id: true, status: true },
    });

    if (!attempt) {
      throw new AssessmentAttemptError("Assessment attempt not found", 404);
    }

    if (attempt.status !== "IN_PROGRESS") {
      throw new AssessmentAttemptError("This assessment is no longer accepting answers", 409);
    }

    const question = await tx.assessmentQuestion.findFirst({
      where: {
        id: questionId,
        assessment: { attempts: { some: { id: attemptId } } },
      },
      select: { id: true, type: true },
    });

    if (!question) {
      throw new AssessmentAttemptError("Question does not belong to this assessment", 404);
    }

    if (question.type !== "MCQ") {
      throw new AssessmentAttemptError(
        "Coding answers are handled by the coding submission workflow in Phase 7I",
        400
      );
    }

    if (answer === null) {
      await tx.assessmentAnswer.deleteMany({
        where: { attemptId, questionId },
      });

      return { questionId, answer: null };
    }

    const cleaned = answer.trim();
    if (!cleaned || cleaned.length > 100) {
      throw new AssessmentAttemptError("Answer is invalid", 400);
    }

    const saved = await tx.assessmentAnswer.upsert({
      where: {
        attemptId_questionId: { attemptId, questionId },
      },
      create: {
        attemptId,
        questionId,
        answer: cleaned,
        answeredAt: new Date(),
      },
      update: {
        answer: cleaned,
        answeredAt: new Date(),
      },
      select: {
        questionId: true,
        answer: true,
        answeredAt: true,
      },
    });

    return saved;
  });
}

export async function updateProctoringState(
  userId: string,
  attemptId: string,
  state: {
    cameraGranted?: boolean;
    microphoneGranted?: boolean;
    fullscreenActive?: boolean;
  }
) {
  const studentId = await requireStudentId(userId);
  await expireAttemptIfNeeded(studentId, attemptId);

  const attempt = await prisma.assessmentAttempt.findFirst({
    where: { id: attemptId, studentId },
    select: { id: true, status: true },
  });

  if (!attempt) {
    throw new AssessmentAttemptError("Assessment attempt not found", 404);
  }

  if (attempt.status !== "IN_PROGRESS") {
    throw new AssessmentAttemptError("Assessment attempt is no longer active", 409);
  }

  return prisma.proctoringSession.update({
    where: { attemptId },
    data: state,
    select: {
      id: true,
      cameraGranted: true,
      microphoneGranted: true,
      fullscreenActive: true,
      warningCount: true,
      startedAt: true,
      endedAt: true,
    },
  });
}

export async function recordProctoringEvent(
  userId: string,
  attemptId: string,
  input: {
    type: string;
    metadata?: unknown;
  }
) {
  const studentId = await requireStudentId(userId);
  await expireAttemptIfNeeded(studentId, attemptId);

  if (!PROCTORING_EVENT_TYPES.has(input.type)) {
    throw new AssessmentAttemptError("Invalid proctoring event type", 400);
  }

  for (let retry = 0; retry < 3; retry += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
    const attempt = await tx.assessmentAttempt.findFirst({
      where: { id: attemptId, studentId },
      include: { proctoringSession: true },
    });

    if (!attempt || !attempt.proctoringSession) {
      throw new AssessmentAttemptError("Proctoring session not found", 404);
    }

    if (attempt.status !== "IN_PROGRESS") {
      return {
        warningCount: attempt.proctoringWarnings,
        maxWarnings: MAX_PROCTORING_WARNINGS,
        autoSubmitted: attempt.status === "AUTO_SUBMITTED",
        attemptStatus: attempt.status,
      };
    }

    const now = new Date();
    const metadata = sanitizeMetadata(input.metadata);

    const createdEvent = await tx.proctoringEvent.create({
      data: {
        sessionId: attempt.proctoringSession.id,
        type: input.type as never,
        metadata,
        occurredAt: now,
      },
      select: { id: true },
    });

    const isBrowserIncident = BROWSER_INCIDENT_TYPES.has(input.type);
    let countsAsViolation = true;

    if (isBrowserIncident) {
      const since = new Date(now.getTime() - BROWSER_INCIDENT_WINDOW_MS);
      const recentRelatedEvent = await tx.proctoringEvent.findFirst({
        where: {
          sessionId: attempt.proctoringSession.id,
          occurredAt: { gte: since, lte: now },
          type: { in: ["TAB_SWITCH", "WINDOW_BLUR", "VISIBILITY_CHANGE", "FULLSCREEN_EXIT"] },
          id: { not: createdEvent.id },
        },
        orderBy: { occurredAt: "desc" },
        select: { id: true, occurredAt: true },
      });

      if (recentRelatedEvent && now.getTime() - recentRelatedEvent.occurredAt.getTime() < BROWSER_INCIDENT_WINDOW_MS) {
        countsAsViolation = false;
      }
    }

    if (!countsAsViolation) {
      return {
        warningCount: attempt.proctoringWarnings,
        maxWarnings: MAX_PROCTORING_WARNINGS,
        autoSubmitted: false,
        attemptStatus: "IN_PROGRESS" as const,
      };
    }

    const nextWarningCount = attempt.proctoringWarnings + 1;
    const autoSubmitted = nextWarningCount >= MAX_PROCTORING_WARNINGS + 1;

    await tx.proctoringSession.update({
      where: { id: attempt.proctoringSession.id },
      data: {
        warningCount: nextWarningCount,
      },
    });

    if (autoSubmitted) {
      await calculateAttemptScore(tx, attempt.id);
      await tx.assessmentAttempt.update({
        where: { id: attempt.id },
        data: {
          status: "AUTO_SUBMITTED",
          submissionReason: "PROCTORING_VIOLATION",
          submittedAt: now,
          proctoringWarnings: nextWarningCount,
        },
      });

      await tx.proctoringSession.update({
        where: { id: attempt.proctoringSession.id },
        data: { endedAt: now },
      });
    } else {
      await tx.assessmentAttempt.update({
        where: { id: attempt.id },
        data: { proctoringWarnings: nextWarningCount },
      });
    }

    return {
      warningCount: nextWarningCount,
      maxWarnings: MAX_PROCTORING_WARNINGS,
      autoSubmitted,
      attemptStatus: autoSubmitted ? "AUTO_SUBMITTED" as const : "IN_PROGRESS" as const,
    };
       }, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034" && retry < 2) {
        continue;
      }
      throw error;
    }
  }

  throw new AssessmentAttemptError("Unable to record the proctoring event", 503);
}

export async function submitAssessmentAttempt(
  userId: string,
  attemptId: string
) {
  const studentId = await requireStudentId(userId);
  await expireAttemptIfNeeded(studentId, attemptId);

  return prisma.$transaction(async (tx) => {
    const attempt = await tx.assessmentAttempt.findFirst({
      where: { id: attemptId, studentId },
      select: {
        id: true,
        status: true,
        expiresAt: true,
        assessmentId: true,
      },
    });

    if (!attempt) throw new AssessmentAttemptError("Assessment attempt not found", 404);

    if (attempt.status === "AUTO_SUBMITTED" || attempt.status === "TERMINATED") {
      const score = await calculateAttemptScore(tx, attempt.id);
      return { status: attempt.status, submissionReason: attempt.status === "AUTO_SUBMITTED" ? "TIME_EXPIRED" as const : "PROCTORING_VIOLATION" as const, ...score };
    }

    if (attempt.status === "SUBMITTED") {
      const score = await calculateAttemptScore(tx, attempt.id);
      return { status: "SUBMITTED" as const, submissionReason: "MANUAL" as const, ...score };
    }

    const codingQuestions = await tx.assessmentQuestion.findMany({
      where: { assessmentId: attempt.assessmentId, type: "CODING" },
      select: { id: true },
    });

    if (codingQuestions.length > 0) {
      const latest = await tx.codingSubmission.findMany({
        where: { attemptId: attempt.id },
        orderBy: [{ questionId: "asc" }, { submittedAt: "desc" }],
        select: { questionId: true, status: true },
      });
      const submittedAnswers = await tx.assessmentAnswer.findMany({
        where: {
          attemptId: attempt.id,
          questionId: { in: codingQuestions.map((question) => question.id) },
          answer: { equals: "SUBMITTED" },
        },
        select: { questionId: true },
      });
      const latestByQuestion = new Map<string, string>();
      for (const item of latest) {
        if (!latestByQuestion.has(item.questionId)) latestByQuestion.set(item.questionId, item.status);
      }
      const manuallySubmitted = new Set(submittedAnswers.map((item) => item.questionId));
      const incomplete = codingQuestions.filter(
        (question) => latestByQuestion.get(question.id) !== "PASSED" || !manuallySubmitted.has(question.id),
      );
      if (incomplete.length > 0) {
        throw new AssessmentAttemptError(
          `Each coding question must be compiled, passed, and manually submitted before final submission. ${incomplete.length} coding question${incomplete.length === 1 ? "" : "s"} still need${incomplete.length === 1 ? "s" : ""} action.`,
          409,
        );
      }
    }

    const now = new Date();
    const expired = Boolean(attempt.expiresAt && attempt.expiresAt <= now);
    const status = expired ? "AUTO_SUBMITTED" : "SUBMITTED";
    const reason = expired ? "TIME_EXPIRED" : "MANUAL";
    const score = await calculateAttemptScore(tx, attempt.id);

    await tx.assessmentAttempt.update({
      where: { id: attempt.id },
      data: {
        status,
        submissionReason: reason,
        submittedAt: now,
      },
    });

    await tx.proctoringSession.updateMany({
      where: { attemptId: attempt.id },
      data: { endedAt: now },
    });

    return { status, submissionReason: reason, ...score };
  });
}
