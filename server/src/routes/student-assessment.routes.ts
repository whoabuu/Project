import { Router, type Request, type Response } from "express";
import { requireAuth, requireStudent } from "../middleware/auth";
import { getStudentSkillMap } from "../services/skill-map.service";
import {
  AssessmentAttemptError,
  getAssessmentAttemptForStudent,
  getPublishedAssessmentForStudent,
  runCodingQuestion,
  runCustomCodingInput,
  submitCodingQuestion,
  listPublishedAssessmentsForStudent,
  recordProctoringEvent,
  saveAssessmentAnswer,
  startAssessmentAttempt,
  submitAssessmentAttempt,
  updateProctoringState,
} from "../services/assessment-attempt.service";

const router = Router();
router.use(requireAuth, requireStudent);

function handleError(res: Response, error: unknown, fallback: string) {
  if (error instanceof AssessmentAttemptError) {
    res.status(error.statusCode).json({ message: error.message });
    return;
  }

  console.error(fallback, error);
  res.status(500).json({ message: fallback });
}


router.get("/skill-map", async (req: Request, res: Response) => {
  try {
    const skillMap = await getStudentSkillMap(req.user!.id);
    res.json({ skillMap });
  } catch (error) {
    handleError(res, error, "Unable to load student skill map");
  }
});

router.get("/assessments", async (req: Request, res: Response) => {
  try {
    const assessments = await listPublishedAssessmentsForStudent(req.user!.id);
    res.json({ assessments });
  } catch (error) {
    handleError(res, error, "Unable to load student assessments");
  }
});

router.get("/assessments/:assessmentId", async (req: Request, res: Response) => {
  try {
    const assessment = await getPublishedAssessmentForStudent(
      req.user!.id,
      String(req.params.assessmentId)
    );
    res.json({ assessment });
  } catch (error) {
    handleError(res, error, "Unable to load assessment");
  }
});

router.post("/assessments/:assessmentId/attempts", async (req: Request, res: Response) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {};
    const attempt = await startAssessmentAttempt(
      req.user!.id,
      String(req.params.assessmentId),
      {
        cameraGranted: body.cameraGranted === true,
        microphoneGranted: body.microphoneGranted === true,
        fullscreenActive: body.fullscreenActive === true,
      }
    );
    res.status(201).json({ message: "Assessment attempt started", attempt });
  } catch (error) {
    handleError(res, error, "Unable to start assessment");
  }
});

router.get("/assessment-attempts/:attemptId", async (req: Request, res: Response) => {
  try {
    const attempt = await getAssessmentAttemptForStudent(
      req.user!.id,
      String(req.params.attemptId)
    );
    res.json({ attempt });
  } catch (error) {
    handleError(res, error, "Unable to load assessment attempt");
  }
});

router.put("/assessment-attempts/:attemptId/answers/:questionId", async (req: Request, res: Response) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {};
    const answer = body.answer === null ? null : typeof body.answer === "string" ? body.answer : undefined;

    if (answer === undefined) {
      res.status(400).json({ message: "answer must be a string or null" });
      return;
    }

    const saved = await saveAssessmentAnswer(
      req.user!.id,
      String(req.params.attemptId),
      String(req.params.questionId),
      answer
    );

    res.json({ answer: saved });
  } catch (error) {
    handleError(res, error, "Unable to save answer");
  }
});

router.post("/assessment-attempts/:attemptId/questions/:questionId/run", async (req: Request, res: Response) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {};
    if (typeof body.language !== "string" || typeof body.sourceCode !== "string") {
      res.status(400).json({ message: "language and sourceCode are required" });
      return;
    }

    const result = await runCodingQuestion(
      req.user!.id,
      String(req.params.attemptId),
      String(req.params.questionId),
      body.language,
      body.sourceCode,
    );

    res.json({ result });
  } catch (error) {
    handleError(res, error, "Unable to compile and test code");
  }
});

router.post("/assessment-attempts/:attemptId/questions/:questionId/custom-run", async (req: Request, res: Response) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {};

    if (
      typeof body.language !== "string" ||
      typeof body.sourceCode !== "string" ||
      typeof body.stdin !== "string"
    ) {
      res.status(400).json({ message: "language, sourceCode and stdin are required" });
      return;
    }

    const result = await runCustomCodingInput(
      req.user!.id,
      String(req.params.attemptId),
      String(req.params.questionId),
      body.language,
      body.sourceCode,
      body.stdin,
    );

    res.json({ result });
  } catch (error) {
    handleError(res, error, "Unable to run code with custom input");
  }
});

router.post("/assessment-attempts/:attemptId/questions/:questionId/submit", async (req: Request, res: Response) => {
  try {
    const result = await submitCodingQuestion(
      req.user!.id,
      String(req.params.attemptId),
      String(req.params.questionId),
    );
    res.json({ message: "Coding question submitted", result });
  } catch (error) {
    handleError(res, error, "Unable to submit coding question");
  }
});

router.patch("/assessment-attempts/:attemptId/proctoring", async (req: Request, res: Response) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {};
    const session = await updateProctoringState(
      req.user!.id,
      String(req.params.attemptId),
      {
        ...(typeof body.cameraGranted === "boolean" ? { cameraGranted: body.cameraGranted } : {}),
        ...(typeof body.microphoneGranted === "boolean" ? { microphoneGranted: body.microphoneGranted } : {}),
        ...(typeof body.fullscreenActive === "boolean" ? { fullscreenActive: body.fullscreenActive } : {}),
      }
    );
    res.json({ session });
  } catch (error) {
    handleError(res, error, "Unable to update proctoring state");
  }
});

router.post("/assessment-attempts/:attemptId/proctoring/events", async (req: Request, res: Response) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {};

    if (typeof body.type !== "string") {
      res.status(400).json({ message: "Proctoring event type is required" });
      return;
    }

    const result = await recordProctoringEvent(
      req.user!.id,
      String(req.params.attemptId),
      {
        type: body.type,
        metadata: body.metadata,
      }
    );

    res.json({ proctoring: result });
  } catch (error) {
    handleError(res, error, "Unable to record proctoring event");
  }
});

router.post("/assessment-attempts/:attemptId/submit", async (req: Request, res: Response) => {
  try {
    const result = await submitAssessmentAttempt(
      req.user!.id,
      String(req.params.attemptId)
    );
    res.json({ message: "Assessment submitted", result });
  } catch (error) {
    handleError(res, error, "Unable to submit assessment");
  }
});

export default router;
