import { prisma } from "../lib/prisma";
import { requireStudentId } from "./assessment-attempt.service";

type SkillEvidence = {
  name: string;
  category: string;
  questions: number;
  correct: number;
  assessmentProficiency: number;
  profileProficiency: number | null;
  proficiency: number;
  evidence: number;
};

function normalizeSkillName(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[_-]+/g, " ");
}

function titleCase(value: string): string {
  return value
    .split(" ")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

function sectionSkill(section: string | null): string | null {
  switch (section) {
    case "QUANTITATIVE":
      return "Quantitative Aptitude";
    case "LOGICAL":
      return "Logical Reasoning";
    case "VERBAL":
      return "Verbal Ability";
    case "TECHNICAL":
      return "Technical Aptitude";
    default:
      return null;
  }
}

function skillCategory(questionType: "MCQ" | "CODING", section: string | null): string {
  if (questionType === "CODING") return "DSA";
  if (section) return "Aptitude";
  return "Technical";
}

function assessmentScore(isCorrect: boolean): number {
  return isCorrect ? 1 : 0;
}

export async function getStudentSkillMap(userId: string) {
  const studentId = await requireStudentId(userId);

  const [profileSkills, attempts] = await Promise.all([
    prisma.studentSkill.findMany({
      where: { studentId },
      include: {
        skill: {
          select: {
            id: true,
            name: true,
            category: true,
          },
        },
      },
      orderBy: { createdAt: "asc" },
    }),
    prisma.assessmentAttempt.findMany({
      where: {
        studentId,
        status: {
          in: ["SUBMITTED", "AUTO_SUBMITTED"],
        },
      },
      select: {
        id: true,
        submittedAt: true,
        assessment: {
          select: {
            id: true,
            title: true,
            type: true,
          },
        },
        answers: {
          select: {
            questionId: true,
            isCorrect: true,
          },
        },
        codingSubmissions: {
          orderBy: [
            { questionId: "asc" },
            { submittedAt: "desc" },
          ],
          select: {
            questionId: true,
            status: true,
          },
        },
      },
      orderBy: { submittedAt: "desc" },
    }),
  ]);

  const questionIds = new Set<string>();
  for (const attempt of attempts) {
    for (const answer of attempt.answers) questionIds.add(answer.questionId);
    for (const submission of attempt.codingSubmissions) {
      questionIds.add(submission.questionId);
    }
  }

  const questions = questionIds.size
    ? await prisma.assessmentQuestion.findMany({
        where: { id: { in: [...questionIds] } },
        select: {
          id: true,
          type: true,
          section: true,
          topics: true,
          difficulty: true,
          assessmentId: true,
        },
      })
    : [];

  const questionMap = new Map(questions.map((question) => [question.id, question]));

  const evidence = new Map<
    string,
    {
      name: string;
      category: string;
      questions: number;
      correct: number;
    }
  >();

  const processedQuestions = new Set<string>();

  for (const attempt of attempts) {
    const latestSubmission = new Map<string, string>();
    for (const submission of attempt.codingSubmissions) {
      if (!latestSubmission.has(submission.questionId)) {
        latestSubmission.set(submission.questionId, submission.status);
      }
    }

    const answerMap = new Map(
      attempt.answers.map((answer) => [answer.questionId, answer.isCorrect === true])
    );

    const attemptQuestionIds = new Set([
      ...attempt.answers.map((answer) => answer.questionId),
      ...attempt.codingSubmissions.map((submission) => submission.questionId),
    ]);

    for (const questionId of attemptQuestionIds) {
      const question = questionMap.get(questionId);
      if (!question || processedQuestions.has(questionId)) continue;

      processedQuestions.add(questionId);

      let isCorrect = false;
      if (question.type === "MCQ") {
        isCorrect = answerMap.get(questionId) === true;
      } else {
        isCorrect =
          latestSubmission.get(questionId) === "PASSED";
      }

      const topicNames = question.topics
        .map(normalizeSkillName)
        .filter(Boolean)
        .map(titleCase);

      const names =
        topicNames.length > 0
          ? [...new Set(topicNames)]
          : sectionSkill(question.section)
            ? [sectionSkill(question.section)!]
            : ["General Technical"];

      for (const name of names) {
        const current = evidence.get(name) ?? {
          name,
          category: skillCategory(question.type, question.section),
          questions: 0,
          correct: 0,
        };

        current.questions += 1;
        current.correct += assessmentScore(isCorrect);
        evidence.set(name, current);
      }
    }
  }

  const profileByName = new Map(
    profileSkills.map((item) => [
      item.skill.name.trim().toLowerCase(),
      {
        proficiency:
          typeof item.proficiency === "number"
            ? Math.max(0, Math.min(100, item.proficiency))
            : null,
        category: item.skill.category,
      },
    ])
  );

  const skills: SkillEvidence[] = [];

  for (const item of evidence.values()) {
    const assessmentProficiency =
      item.questions === 0
        ? 0
        : Math.round((item.correct / item.questions) * 100);

    const profile = profileByName.get(item.name.toLowerCase());

    skills.push({
      ...item,
      assessmentProficiency,
      profileProficiency: profile?.proficiency ?? null,
      proficiency: assessmentProficiency,
      evidence: item.questions,
    });
  }

  for (const profile of profileSkills) {
    const name = profile.skill.name.trim();
    if (!name || skills.some((skill) => skill.name.toLowerCase() === name.toLowerCase())) {
      continue;
    }

    const proficiency =
      typeof profile.proficiency === "number"
        ? Math.max(0, Math.min(100, profile.proficiency))
        : 0;

    skills.push({
      name,
      category: profile.skill.category ?? "Profile",
      questions: 0,
      correct: 0,
      assessmentProficiency: 0,
      profileProficiency: proficiency,
      proficiency,
      evidence: 0,
    });
  }

  skills.sort((a, b) => b.proficiency - a.proficiency || a.name.localeCompare(b.name));

  const strengths = skills
    .filter((skill) => skill.evidence > 0)
    .slice(0, 5);

  const gaps = [...skills]
    .filter((skill) => skill.evidence > 0)
    .sort((a, b) => a.proficiency - b.proficiency || a.name.localeCompare(b.name))
    .slice(0, 5);

  const assessmentEvidence = skills.filter((skill) => skill.evidence > 0);
  const overallScore =
    assessmentEvidence.length === 0
      ? null
      : Math.round(
          assessmentEvidence.reduce(
            (sum, skill) => sum + skill.proficiency,
            0
          ) / assessmentEvidence.length
        );

  const recommendations = gaps.map((skill) => ({
    skill: skill.name,
    priority:
      skill.proficiency < 40
        ? "HIGH"
        : skill.proficiency < 70
          ? "MEDIUM"
          : "LOW",
    reason:
      skill.evidence > 0
        ? `${skill.proficiency}% assessment proficiency across ${skill.evidence} question${skill.evidence === 1 ? "" : "s"}`
        : "No assessment evidence yet",
    nextStep:
      skill.proficiency < 40
        ? `Build fundamentals in ${skill.name}`
        : `Practice more ${skill.name} questions`,
  }));

  return {
    overallScore,
    totalSkills: skills.length,
    proficient: skills.filter((skill) => skill.proficiency >= 70).length,
    inProgress: skills.filter(
      (skill) => skill.proficiency >= 40 && skill.proficiency < 70
    ).length,
    needsAttention: skills.filter((skill) => skill.proficiency < 40).length,
    strengths,
    gaps,
    recommendations,
    skills,
    completedAssessments: attempts.length,
  };
}
