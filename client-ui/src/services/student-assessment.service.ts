import api from "./api";

export type StudentAssessmentType = "DSA" | "APTITUDE";
export type StudentAssessmentStatus =
  | "PUBLISHED"
  | "ACTIVE"
  | "CLOSED";
export type StudentAttemptStatus =
  | "IN_PROGRESS"
  | "SUBMITTED"
  | "AUTO_SUBMITTED"
  | "TERMINATED";
export type StudentQuestionType = "MCQ" | "CODING";
export type StudentAptitudeSection =
  | "QUANTITATIVE"
  | "LOGICAL"
  | "VERBAL"
  | "TECHNICAL";
export const SUPPORTED_CODING_LANGUAGES = ["Python", "Java", "C", "C++", "JavaScript"] as const;
export type SupportedCodingLanguage = typeof SUPPORTED_CODING_LANGUAGES[number];

export type ProctoringEventType =
  | "TAB_SWITCH"
  | "WINDOW_BLUR"
  | "VISIBILITY_CHANGE"
  | "FULLSCREEN_EXIT"
  | "CAMERA_LOST"
  | "MICROPHONE_LOST"
  | "OTHER";

export interface StudentVisibleTestCase {
  id: string;
  input: unknown;
  expectedOutput: unknown;
  isHidden: false;
  weight: number;
}

export interface StudentAssessmentQuestion {
  id: string;
  questionNumber: number;
  type: StudentQuestionType;
  section: StudentAptitudeSection | null;
  difficulty: "EASY" | "MEDIUM" | "HARD";
  title: string;
  description: string | null;
  options: unknown;
  codingLanguage: string | null;
  starterCode: unknown;
  constraints: string | null;
  topics: string[];
  testCases: StudentVisibleTestCase[];
  latestCodingSubmission?: {
    id: string;
    language: string;
    status: string;
    score: number | null;
    executionTimeMs: number | null;
    compilerOutput: string | null;
    submittedAt: string;
    updatedAt: string;
  } | null;
}

export interface StudentAssessmentAttemptSummary {
  id: string;
  status: StudentAttemptStatus;
  startedAt: string | null;
  submittedAt: string | null;
  expiresAt: string | null;
  percentage: number | null;
}

export interface StudentAssessmentListItem {
  id: string;
  type: StudentAssessmentType;
  title: string;
  description: string | null;
  durationMinutes: number;
  difficulty: "EASY" | "MEDIUM" | "HARD";
  instructions: string | null;
  startsAt: string | null;
  endsAt: string | null;
  publishedAt: string | null;
  questionCount: number;
  availability: "UPCOMING" | "AVAILABLE";
  attempt: StudentAssessmentAttemptSummary | null;
}

export interface StudentAssessmentDetail {
  id: string;
  type: StudentAssessmentType;
  title: string;
  description: string | null;
  durationMinutes: number;
  difficulty: "EASY" | "MEDIUM" | "HARD";
  status: StudentAssessmentStatus;
  instructions: string | null;
  startsAt: string | null;
  endsAt: string | null;
  publishedAt: string | null;
  availability: "UPCOMING" | "AVAILABLE";
  questionCount: number;
  blueprint: {
    numberOfQuestions: number;
    durationMinutes: number;
    difficulty: "EASY" | "MEDIUM" | "HARD";
    aptitudeSections: StudentAptitudeSection[];
    dsaTopics: string[];
  };
  attempt: StudentAssessmentAttemptSummary | null;
}

export interface StudentAssessmentAnswer {
  questionId: string;
  answer: unknown;
  answeredAt: string | null;
  isCorrect?: boolean | null;
  score?: number | null;
}

export interface StudentProctoringSession {
  id: string;
  cameraGranted: boolean;
  microphoneGranted: boolean;
  fullscreenActive: boolean;
  warningCount: number;
  startedAt: string | null;
  endedAt: string | null;
}

export interface StudentAssessmentAttempt {
  id: string;
  status: StudentAttemptStatus;
  submissionReason: "MANUAL" | "TIME_EXPIRED" | "PROCTORING_VIOLATION" | null;
  startedAt: string | null;
  submittedAt: string | null;
  expiresAt: string | null;
  score: number | null;
  maxScore: number | null;
  percentage: number | null;
  proctoringWarnings: number;
  remainingSeconds: number;
  assessment: {
    id: string;
    type: StudentAssessmentType;
    title: string;
    description: string | null;
    durationMinutes: number;
    difficulty: "EASY" | "MEDIUM" | "HARD";
    instructions: string | null;
    startsAt: string | null;
    endsAt: string | null;
  };
  questions: StudentAssessmentQuestion[];
  answers: StudentAssessmentAnswer[];
  proctoringSession: StudentProctoringSession | null;
}

export interface StartAssessmentResponse {
  message: string;
  attempt: StudentAssessmentAttempt;
}

export interface ProctoringEventResponse {
  proctoring: {
    warningCount: number;
    maxWarnings: number;
    autoSubmitted: boolean;
    attemptStatus: StudentAttemptStatus;
  };
}

export async function getStudentAssessments() {
  const response = await api.get("/students/assessments");
  return response.data.assessments as StudentAssessmentListItem[];
}

export async function getStudentAssessment(assessmentId: string) {
  const response = await api.get(`/students/assessments/${assessmentId}`);
  return response.data.assessment as StudentAssessmentDetail;
}

export async function startStudentAssessment(
  assessmentId: string,
  proctoring: {
    cameraGranted: boolean;
    microphoneGranted: boolean;
    fullscreenActive: boolean;
  }
) {
  const response = await api.post(
    `/students/assessments/${assessmentId}/attempts`,
    proctoring
  );
  return response.data as StartAssessmentResponse;
}

export async function getStudentAssessmentAttempt(attemptId: string) {
  const response = await api.get(
    `/students/assessment-attempts/${attemptId}`
  );
  return response.data.attempt as StudentAssessmentAttempt;
}

export async function saveStudentAssessmentAnswer(
  attemptId: string,
  questionId: string,
  answer: string | null
) {
  const response = await api.put(
    `/students/assessment-attempts/${attemptId}/answers/${questionId}`,
    { answer }
  );
  return response.data.answer as StudentAssessmentAnswer;
}

export async function updateStudentProctoringState(
  attemptId: string,
  state: {
    cameraGranted?: boolean;
    microphoneGranted?: boolean;
    fullscreenActive?: boolean;
  }
) {
  const response = await api.patch(
    `/students/assessment-attempts/${attemptId}/proctoring`,
    state
  );
  return response.data.session as StudentProctoringSession;
}

export async function sendStudentProctoringEvent(
  attemptId: string,
  type: ProctoringEventType,
  metadata?: Record<string, unknown>
) {
  const response = await api.post(
    `/students/assessment-attempts/${attemptId}/proctoring/events`,
    { type, metadata }
  );
  return response.data as ProctoringEventResponse;
}

export interface CodingRunResult {
  language: SupportedCodingLanguage;
  status: "PASSED" | "FAILED" | "ERROR" | "TIME_LIMIT" | "MEMORY_LIMIT";
  passedTests: number;
  totalTests: number;
  score: number;
  executionTimeMs: number;
  compilerOutput: string | null;
  runtimeOutput: string | null;
  failedTestCase: string | null;
  testResults: Array<{
    id: string;
    passed: boolean;
    hidden: boolean;
    input?: string;
    expectedOutput?: string;
    actualOutput?: string;
    executionTimeMs?: number;
    error?: string;
  }>;
}

export async function runStudentCodingQuestion(
  attemptId: string,
  questionId: string,
  language: SupportedCodingLanguage,
  sourceCode: string,
) {
  const response = await api.post(
    `/students/assessment-attempts/${attemptId}/questions/${questionId}/run`,
    { language, sourceCode },
  );
  return response.data.result as CodingRunResult;
}

export interface CustomCodingRunResult {
  language: SupportedCodingLanguage;
  status: "PASSED" | "ERROR" | "TIME_LIMIT";
  executionTimeMs: number;
  output: string;
  error: string | null;
}

export async function runStudentCustomInput(
  attemptId: string,
  questionId: string,
  language: SupportedCodingLanguage,
  sourceCode: string,
  stdin: string,
) {
  const response = await api.post(
    `/students/assessment-attempts/${attemptId}/questions/${questionId}/custom-run`,
    { language, sourceCode, stdin },
  );
  return response.data.result as CustomCodingRunResult;
}

export async function submitStudentCodingQuestion(
  attemptId: string,
  questionId: string,
) {
  const response = await api.post(
    `/students/assessment-attempts/${attemptId}/questions/${questionId}/submit`,
  );
  return response.data.result as {
    questionId: string;
    answer: "SUBMITTED";
    answeredAt: string | null;
    submissionId: string;
    language: SupportedCodingLanguage;
  };
}

export async function submitStudentAssessment(attemptId: string) {
  const response = await api.post(
    `/students/assessment-attempts/${attemptId}/submit`
  );
  return response.data.result as {
    status: StudentAttemptStatus;
    submissionReason: "MANUAL" | "TIME_EXPIRED" | "PROCTORING_VIOLATION";
    score: number;
    maxScore: number;
    percentage: number;
  };
}
