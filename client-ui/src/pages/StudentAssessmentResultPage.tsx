
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import axios from "axios";
import AppShell from "../components/AppShell";
import { Badge, Card, SectionTitle } from "../components/UI";
import {
  getStudentAssessmentAttempt,
  type StudentAssessmentAttempt,
} from "../services/student-assessment.service";

function errorMessage(error: unknown) {
  if (axios.isAxiosError(error)) {
    return error.response?.data?.message || "Unable to load assessment result.";
  }
  return error instanceof Error
    ? error.message
    : "Unable to load assessment result.";
}

const aptitudeSections = [
  "QUANTITATIVE",
  "LOGICAL",
  "VERBAL",
  "TECHNICAL",
] as const;

function sectionLabel(section: string) {
  return section === "QUANTITATIVE"
    ? "Quantitative"
    : section === "LOGICAL"
      ? "Logical Reasoning"
      : section === "VERBAL"
        ? "Verbal"
        : "Technical";
}

export default function StudentAssessmentResultPage() {
  const { attemptId } = useParams();

  const [attempt, setAttempt] =
    useState<StudentAssessmentAttempt | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let mounted = true;

    async function load() {
      if (!attemptId) {
        setError("Assessment attempt ID is missing.");
        setLoading(false);
        return;
      }

      try {
        const result = await getStudentAssessmentAttempt(attemptId);

        if (mounted) {
          setAttempt(result);
          setError("");
        }
      } catch (err) {
        if (mounted) {
          setError(errorMessage(err));
        }
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    }

    void load();

    return () => {
      mounted = false;
    };
  }, [attemptId]);

  // Hooks must execute before any conditional return.
  const aptitudeBreakdown = useMemo(() => {
    if (!attempt || attempt.assessment.type !== "APTITUDE") {
      return [];
    }

    const answers = new Map(
      attempt.answers.map((answer) => [answer.questionId, answer]),
    );

    return aptitudeSections
      .map((section) => {
        const questions = attempt.questions.filter(
          (question) => question.section === section,
        );

        const correct = questions.filter(
          (question) =>
            answers.get(question.id)?.isCorrect === true,
        ).length;

        const answered = questions.filter((question) =>
          answers.has(question.id),
        ).length;

        return {
          section,
          total: questions.length,
          correct,
          answered,
        };
      })
      .filter((item) => item.total > 0);
  }, [attempt]);

  const overallBreakdown = useMemo(() => {
    if (!attempt) {
      return { correct: 0, incorrect: 0, unanswered: 0 };
    }

    const answers = new Map(
      attempt.answers.map((answer) => [answer.questionId, answer]),
    );

    let correct = 0;
    let incorrect = 0;
    let unanswered = 0;

    for (const question of attempt.questions) {
      const answer = answers.get(question.id);

      if (question.type === "MCQ") {
        if (
          !answer ||
          answer.answer === null ||
          answer.answer === undefined ||
          answer.answer === ""
        ) {
          unanswered += 1;
        } else if (answer.isCorrect === true) {
          correct += 1;
        } else {
          incorrect += 1;
        }

        continue;
      }

      if (
        answer?.answer === "SUBMITTED" &&
        question.latestCodingSubmission?.status === "PASSED"
      ) {
        correct += 1;
      } else if (
        answer?.answer === "SUBMITTED" ||
        question.latestCodingSubmission
      ) {
        incorrect += 1;
      } else {
        unanswered += 1;
      }
    }

    return { correct, incorrect, unanswered };
  }, [attempt]);

  // Conditional returns now occur after every hook.
  if (loading) {
    return (
      <AppShell
        title="Assessment Result"
        subtitle="Loading your result."
      >
        <Card>
          <p className="muted">Loading result...</p>
        </Card>
      </AppShell>
    );
  }

  if (error || !attempt) {
    return (
      <AppShell
        title="Assessment Result"
        subtitle="Review your assessment performance."
      >
        <Card>
          <p className="error-text">
            {error || "Result not found."}
          </p>
          <Link
            className="btn secondary"
            to="/student/assessments"
          >
            Back to assessments
          </Link>
        </Card>
      </AppShell>
    );
  }

  const submitted = attempt.status !== "IN_PROGRESS";
  const codingQuestions = attempt.questions.filter(
    (question) => question.type === "CODING",
  );

  return (
    <AppShell
      title="Assessment Result"
      subtitle={`${attempt.assessment.title} · ${
        attempt.assessment.type === "DSA" ? "DSA" : "Aptitude"
      }`}
    >
      {!submitted && (
        <Card>
          <Badge tone="orange">In progress</Badge>
          <p className="mt-3 text-sm text-slate-600">
            This attempt has not been submitted yet.
          </p>
          <Link
            className="btn primary"
            style={{ marginTop: 14 }}
            to={`/student/assessment-attempt/${attempt.assessment.id}`}
          >
            Continue assessment
          </Link>
        </Card>
      )}

      {submitted && (
        <>
          <div className="grid three">
            <Card>
              <span className="eyebrow">SCORE</span>
              <h2>
                {attempt.score ?? 0} / {attempt.maxScore ?? 0}
              </h2>
            </Card>

            <Card>
              <span className="eyebrow">PERCENTAGE</span>
              <h2>{attempt.percentage ?? 0}%</h2>
            </Card>

            <Card>
              <span className="eyebrow">PROCTORING WARNINGS</span>
              <h2>{attempt.proctoringWarnings}</h2>
            </Card>
          </div>

          <Card>
            <SectionTitle
              title="Overall performance"
              sub="Correct, incorrect and unanswered questions across the assessment."
            />

            <div className="grid three">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                <span className="eyebrow">CORRECT</span>
                <h2 className="text-2xl font-bold text-emerald-700 mt-1">
                  {overallBreakdown.correct}
                </h2>
              </div>

              <div className="rounded-xl border border-red-200 bg-red-50 p-4">
                <span className="eyebrow">INCORRECT</span>
                <h2 className="text-2xl font-bold text-red-700 mt-1">
                  {overallBreakdown.incorrect}
                </h2>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <span className="eyebrow">UNANSWERED</span>
                <h2 className="text-2xl font-bold text-slate-700 mt-1">
                  {overallBreakdown.unanswered}
                </h2>
              </div>
            </div>
          </Card>

          {attempt.assessment.type === "APTITUDE" && (
            <Card>
              <SectionTitle
                title="Section breakdown"
                sub="Performance across the aptitude sections in this assessment."
              />

              <div className="grid two">
                {aptitudeBreakdown.map((item) => (
                  <div
                    key={item.section}
                    className="rounded-xl border border-slate-200 p-4"
                  >
                    <div className="flex items-center justify-between">
                      <b>{sectionLabel(item.section)}</b>
                      <span className="text-sm font-semibold">
                        {item.correct}/{item.total}
                      </span>
                    </div>

                    <div className="mt-3 h-2 rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className="h-full bg-emerald-500"
                        style={{
                          width: `${
                            item.total
                              ? (item.correct / item.total) * 100
                              : 0
                          }%`,
                        }}
                      />
                    </div>

                    <p className="text-xs text-slate-500 mt-2">
                      Answered {item.answered} of {item.total}
                    </p>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {attempt.assessment.type === "DSA" && (
            <Card>
              <SectionTitle
                title="Coding performance"
                sub="Latest recorded result for each coding problem."
              />

              <div className="space-y-3">
                {codingQuestions.map((question) => {
                  const submission = question.latestCodingSubmission;
                  const passed = submission?.status === "PASSED";

                  return (
                    <div
                      key={question.id}
                      className="rounded-xl border border-slate-200 p-4 flex items-center justify-between gap-4"
                    >
                      <div>
                        <p className="text-xs text-slate-500">
                          Question {question.questionNumber}
                        </p>
                        <b>{question.title}</b>
                        <p className="text-xs text-slate-500 mt-1">
                          {submission
                            ? `${submission.language} · ${
                                submission.executionTimeMs ?? 0
                              } ms`
                            : "Not successfully executed"}
                        </p>
                      </div>

                      <Badge tone={passed ? "green" : "orange"}>
                        {passed
                          ? "Passed"
                          : submission?.status ?? "Not attempted"}
                      </Badge>
                    </div>
                  );
                })}
              </div>
            </Card>
          )}

          <Card>
            <SectionTitle title="Assessment status" />

            <div className="flex flex-wrap gap-3">
              <Badge
                tone={
                  attempt.submissionReason === "PROCTORING_VIOLATION"
                    ? "orange"
                    : "green"
                }
              >
                {attempt.submissionReason === "PROCTORING_VIOLATION"
                  ? "Auto-submitted: proctoring violation"
                  : attempt.submissionReason === "TIME_EXPIRED"
                    ? "Auto-submitted: time expired"
                    : "Submitted manually"}
              </Badge>

              <Badge tone="gray">
                {attempt.proctoringWarnings} warning
                {attempt.proctoringWarnings === 1 ? "" : "s"}
              </Badge>
            </div>
          </Card>
        </>
      )}

      <div className="button-row">
        <Link
          className="btn secondary"
          to="/student/assessments"
        >
          Back to assessments
        </Link>
      </div>
    </AppShell>
  );
}
