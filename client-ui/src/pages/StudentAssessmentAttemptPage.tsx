import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import axios from "axios";
import {
  getStudentAssessment,
  getStudentAssessmentAttempt,
  runStudentCodingQuestion,
  runStudentCustomInput,
  type CustomCodingRunResult,
  submitStudentCodingQuestion,
  saveStudentAssessmentAnswer,
  sendStudentProctoringEvent,
  startStudentAssessment,
  submitStudentAssessment,
  updateStudentProctoringState,
  SUPPORTED_CODING_LANGUAGES,
  type CodingRunResult,
  type SupportedCodingLanguage,
  type StudentAssessmentAttempt,
  type StudentAssessmentDetail,
  type ProctoringEventType,
} from "../services/student-assessment.service";

function errorMessage(error: unknown) {
  if (axios.isAxiosError(error)) {
    return error.response?.data?.message || "Unable to continue the assessment.";
  }
  return error instanceof Error ? error.message : "Unable to continue the assessment.";
}

function formatTime(seconds: number) {
  const safe = Math.max(0, seconds);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const remaining = safe % 60;
  return hours > 0
    ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`;
}

function optionKey(option: unknown) {
  if (!option || typeof option !== "object" || Array.isArray(option)) return "";
  const record = option as Record<string, unknown>;
  return typeof record.key === "string" ? record.key : "";
}

function optionText(option: unknown) {
  if (!option || typeof option !== "object" || Array.isArray(option)) return String(option);
  const record = option as Record<string, unknown>;
  return typeof record.text === "string" ? record.text : JSON.stringify(option);
}

function displayValue(value: unknown) {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function starterForLanguage(starterCode: unknown, language: SupportedCodingLanguage) {
  if (starterCode && typeof starterCode === "object" && !Array.isArray(starterCode)) {
    const value = (starterCode as Record<string, unknown>)[language];
    if (typeof value === "string" && value.trim()) return value;
  }

  if (typeof starterCode === "string" && starterCode.trim()) return starterCode;

  const templates: Record<SupportedCodingLanguage, string> = {
    Python: `import sys\n\n\ndef solve():\n    data = sys.stdin.read().strip()\n    # Write your solution here.\n    # Read input from stdin and print the required output.\n    pass\n\n\nif __name__ == "__main__":\n    solve()\n`,
    Java: `import java.io.*;\nimport java.util.*;\n\npublic class Main {\n    public static void main(String[] args) throws Exception {\n        BufferedReader br = new BufferedReader(new InputStreamReader(System.in));\n        String input = br.readLine();\n\n        // Write your solution here.\n        // Read input from stdin and print the required output.\n    }\n}\n`,
    C: `#include <stdio.h>\n#include <stdlib.h>\n\nint main(void) {\n    // Write your solution here.\n    // Read input from stdin and print the required output.\n\n    return 0;\n}\n`,
    "C++": `#include <bits/stdc++.h>\nusing namespace std;\n\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n\n    // Write your solution here.\n    // Read input from stdin and print the required output.\n\n    return 0;\n}\n`,
    JavaScript: `"use strict";\n\nconst fs = require("fs");\nconst input = fs.readFileSync(0, "utf8").trim();\n\nfunction solve() {\n    // Write your solution here.\n    // Read input from stdin and print the required output.\n}\n\nsolve();\n`,
  };

  return templates[language];
}

function getSelectedAnswer(attempt: StudentAssessmentAttempt, questionId: string) {
  return attempt.answers.find((answer) => answer.questionId === questionId)?.answer ?? null;
}

function codeLanguageLabel(language: SupportedCodingLanguage) {
  return language === "JavaScript" ? "JavaScript" : language;
}

export default function StudentAssessmentAttemptPage() {
  const { assessmentId } = useParams();
  const navigate = useNavigate();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const cameraVideoRefs = useRef<Set<HTMLVideoElement>>(new Set());
  const streamRef = useRef<MediaStream | null>(null);
  const endingRef = useRef(false);
  const fullscreenViolationOpenRef = useRef(false);
  const windowAwayViolationOpenRef = useRef(false);
  const cameraViolationOpenRef = useRef(false);
  const microphoneViolationOpenRef = useRef(false);
  const lastWarningCountRef = useRef(0);

  const [assessment, setAssessment] = useState<StudentAssessmentDetail | null>(null);
  const [attempt, setAttempt] = useState<StudentAssessmentAttempt | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [savingQuestion, setSavingQuestion] = useState<string | null>(null);
  const [runningCode, setRunningCode] = useState(false);
  const [runningCustomInput, setRunningCustomInput] = useState(false);
  const [error, setError] = useState("");
  const [permissionError, setPermissionError] = useState("");
  const [cameraReady, setCameraReady] = useState(false);
  const [microphoneReady, setMicrophoneReady] = useState(false);
  const [fullscreenReady, setFullscreenReady] = useState(false);
  const [warningBanner, setWarningBanner] = useState("");
  const [currentQuestion, setCurrentQuestion] = useState(0);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [selectedLanguage, setSelectedLanguage] = useState<Record<string, SupportedCodingLanguage>>({});
  const [localCode, setLocalCode] = useState<Record<string, string>>({});
  const [runResults, setRunResults] = useState<Record<string, CodingRunResult>>({});
  const [sampleIndex, setSampleIndex] = useState(0);
  const [testPanel, setTestPanel] = useState<"cases" | "result">("cases");
  const [customInputOpen, setCustomInputOpen] = useState(false);
  const [customInput, setCustomInput] = useState("");
  const [customResult, setCustomResult] = useState<CustomCodingRunResult | null>(null);
  const [submitConfirm, setSubmitConfirm] = useState(false);
  const [aptitudeFilter, setAptitudeFilter] = useState("ALL");

  const stopMedia = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setCameraReady(false);
    setMicrophoneReady(false);
    cameraVideoRefs.current.forEach((video) => {
      video.pause();
      video.srcObject = null;
    });
  }, []);

  const exitFullscreen = useCallback(async () => {
    if (document.fullscreenElement && document.exitFullscreen) {
      try {
        await document.exitFullscreen();
      } catch {
        // Browser may already have exited fullscreen.
      }
    }
  }, []);

  const finishLocalSession = useCallback(async () => {
    endingRef.current = true;
    stopMedia();
    await exitFullscreen();
  }, [exitFullscreen, stopMedia]);

  const registerCameraVideo = useCallback((video: HTMLVideoElement | null) => {
    if (video) cameraVideoRefs.current.add(video);
    return () => {
      if (video) cameraVideoRefs.current.delete(video);
    };
  }, []);

  const attachCamera = useCallback(async () => {
    const stream = streamRef.current;
    if (!stream) return;

    const camera = stream.getVideoTracks().some((track) => track.readyState === "live");
    const microphone = stream.getAudioTracks().some((track) => track.readyState === "live");
    setCameraReady(camera);
    setMicrophoneReady(microphone);

    if (!camera) return;

    const videos = Array.from(cameraVideoRefs.current);
    await Promise.all(videos.map(async (video) => {
      video.muted = true;
      video.autoplay = true;
      video.playsInline = true;
      video.setAttribute("autoplay", "true");
      video.setAttribute("playsinline", "true");
      video.setAttribute("muted", "true");

      if (video.srcObject !== stream) {
        video.srcObject = stream;
      }

      const playVideo = async () => {
        try {
          await video.play();
        } catch {
          // Retry from metadata/canplay/user interaction.
        }
      };

      video.onloadedmetadata = () => void playVideo();
      video.oncanplay = () => void playVideo();
      await playVideo();
    }));
  }, []);

  const restoreMedia = useCallback(async () => {
    if (!attempt || attempt.status !== "IN_PROGRESS" || endingRef.current) return;
    setPermissionError("");
    setError("");

    try {
      const oldStream = streamRef.current;
      oldStream?.getTracks().forEach((track) => track.stop());
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      streamRef.current = stream;
      const cameraGranted = stream.getVideoTracks().some((track) => track.readyState === "live");
      const microphoneGranted = stream.getAudioTracks().some((track) => track.readyState === "live");
      setCameraReady(cameraGranted);
      setMicrophoneReady(microphoneGranted);
      await attachCamera();
      await updateStudentProctoringState(attempt.id, { cameraGranted, microphoneGranted });
      cameraViolationOpenRef.current = false;
      microphoneViolationOpenRef.current = false;
    } catch (err) {
      setPermissionError(errorMessage(err));
    }
  }, [attempt, attachCamera]);

  const loadAssessment = useCallback(async () => {
    if (!assessmentId) return;
    setLoading(true);
    setError("");
    try {
      const result = await getStudentAssessment(assessmentId);
      setAssessment(result);
      if (result.attempt) {
        const existing = await getStudentAssessmentAttempt(result.attempt.id);
        setAttempt(existing);
        setRemainingSeconds(existing.remainingSeconds);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [assessmentId]);

  useEffect(() => {
    void loadAssessment();
  }, [loadAssessment]);

  useEffect(() => {
    if (!streamRef.current) return;
    const frame = window.requestAnimationFrame(() => void attachCamera());
    return () => window.cancelAnimationFrame(frame);
  }, [attempt?.status, attachCamera]);

  useEffect(() => {
    if (!streamRef.current) return;
    const frame = window.requestAnimationFrame(() => void attachCamera());
    return () => window.cancelAnimationFrame(frame);
  }, [attempt?.id, currentQuestion, attachCamera]);

  const startOrResume = async () => {
    if (!assessment || !assessmentId) return;
    setStarting(true);
    setPermissionError("");
    setError("");
    endingRef.current = false;

    try {
      let stream = streamRef.current;
      if (!stream || !stream.getVideoTracks().some((track) => track.readyState === "live")) {
        if (stream) stream.getTracks().forEach((track) => track.stop());
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: { echoCancellation: true, noiseSuppression: true },
        });
        streamRef.current = stream;
      }

      const cameraGranted = stream.getVideoTracks().some((track) => track.readyState === "live");
      const microphoneGranted = stream.getAudioTracks().some((track) => track.readyState === "live");
      setCameraReady(cameraGranted);
      setMicrophoneReady(microphoneGranted);

      if (!cameraGranted) throw new Error("Camera access is required. Allow camera access in the browser before starting the test.");
      if (!microphoneGranted) throw new Error("Microphone access is required. Allow microphone access in the browser before starting the test.");

      if (!document.fullscreenElement) {
        if (!rootRef.current?.requestFullscreen) throw new Error("This browser does not support fullscreen mode.");
        await rootRef.current.requestFullscreen();
      }

      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const fullscreenActive = document.fullscreenElement === rootRef.current;
      setFullscreenReady(fullscreenActive);
      if (!fullscreenActive) throw new Error("Fullscreen mode is required before the assessment can start.");

      await attachCamera();

      let started: StudentAssessmentAttempt;
      if (assessment.attempt?.status === "IN_PROGRESS") {
        started = await getStudentAssessmentAttempt(assessment.attempt.id);
        await updateStudentProctoringState(started.id, {
          cameraGranted,
          microphoneGranted,
          fullscreenActive,
        });
      } else {
        const response = await startStudentAssessment(assessment.id, {
          cameraGranted,
          microphoneGranted,
          fullscreenActive,
        });
        started = response.attempt;
      }

      setAttempt(started);
      setRemainingSeconds(started.remainingSeconds);
      lastWarningCountRef.current = started.proctoringWarnings;
      await attachCamera();
    } catch (err) {
      stopMedia();
      await exitFullscreen();
      setPermissionError(errorMessage(err));
    } finally {
      setStarting(false);
    }
  };

  const sendEvent = useCallback(
    async (type: ProctoringEventType, metadata?: Record<string, unknown>) => {
      if (!attempt || attempt.status !== "IN_PROGRESS" || endingRef.current) return;

      try {
        const response = await sendStudentProctoringEvent(attempt.id, type, metadata);
        const warningCount = response.proctoring.warningCount;

        if (warningCount > lastWarningCountRef.current) {
          const message =
            type === "FULLSCREEN_EXIT"
              ? "Fullscreen was exited. Return to fullscreen immediately."
              : type === "CAMERA_LOST"
                ? "Camera access was lost. Restore camera access immediately."
                : type === "MICROPHONE_LOST"
                  ? "Microphone access was lost. Restore microphone access immediately."
                  : "Leaving the assessment window was detected. Return to the assessment immediately.";
          setWarningBanner(`Warning ${warningCount} of 2: ${message} A third counted violation will automatically submit the test.`);
          lastWarningCountRef.current = warningCount;
          window.setTimeout(() => setWarningBanner(""), 7000);
        }

        if (response.proctoring.autoSubmitted) {
          const latest = await getStudentAssessmentAttempt(attempt.id).catch(() => null);
          if (latest) setAttempt(latest);
          await finishLocalSession();
          navigate(`/student/assessment-result/${attempt.id}`);
        } else {
          setAttempt((current) =>
            current
              ? {
                  ...current,
                  proctoringWarnings: warningCount,
                  status: response.proctoring.attemptStatus,
                }
              : current,
          );
        }
      } catch (err) {
        setError(errorMessage(err));
      }
    },
    [attempt, finishLocalSession, navigate],
  );

  useEffect(() => {
    if (!attempt || attempt.status !== "IN_PROGRESS") return;

    const reportWindowAway = () => {
      if (windowAwayViolationOpenRef.current) return;
      windowAwayViolationOpenRef.current = true;
      void sendEvent(document.hidden ? "VISIBILITY_CHANGE" : "WINDOW_BLUR");
    };

    const handleVisibility = () => {
      if (document.hidden) reportWindowAway();
      else windowAwayViolationOpenRef.current = false;
    };

    const handleBlur = () => {
      if (!document.hasFocus()) reportWindowAway();
    };

    const handleFocus = () => {
      if (!document.hidden) windowAwayViolationOpenRef.current = false;
    };

    const handleFullscreen = () => {
      const active = document.fullscreenElement === rootRef.current;
      setFullscreenReady(active);
      void updateStudentProctoringState(attempt.id, { fullscreenActive: active }).catch(() => undefined);

      if (!active && !endingRef.current && !fullscreenViolationOpenRef.current) {
        fullscreenViolationOpenRef.current = true;
        void sendEvent("FULLSCREEN_EXIT");
      }
      if (active) fullscreenViolationOpenRef.current = false;
    };

    const checkState = () => {
      if (endingRef.current) return;

      const stream = streamRef.current;
      const camera = Boolean(stream?.getVideoTracks().some((track) => track.readyState === "live"));
      const microphone = Boolean(stream?.getAudioTracks().some((track) => track.readyState === "live"));
      const fullscreen = document.fullscreenElement === rootRef.current;

      setCameraReady(camera);
      setMicrophoneReady(microphone);
      setFullscreenReady(fullscreen);

      if (!camera && !cameraViolationOpenRef.current) {
        cameraViolationOpenRef.current = true;
        void updateStudentProctoringState(attempt.id, { cameraGranted: false }).catch(() => undefined);
        void sendEvent("CAMERA_LOST");
      } else if (camera) {
        cameraViolationOpenRef.current = false;
      }

      if (!microphone && !microphoneViolationOpenRef.current) {
        microphoneViolationOpenRef.current = true;
        void updateStudentProctoringState(attempt.id, { microphoneGranted: false }).catch(() => undefined);
        void sendEvent("MICROPHONE_LOST");
      } else if (microphone) {
        microphoneViolationOpenRef.current = false;
      }

      if (!fullscreen && !fullscreenViolationOpenRef.current) {
        fullscreenViolationOpenRef.current = true;
        void sendEvent("FULLSCREEN_EXIT");
      } else if (fullscreen) {
        fullscreenViolationOpenRef.current = false;
      }

      if (document.hidden || !document.hasFocus()) {
        reportWindowAway();
      } else {
        windowAwayViolationOpenRef.current = false;
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("focus", handleFocus);
    document.addEventListener("fullscreenchange", handleFullscreen);

    const interval = window.setInterval(checkState, 400);
    const tracks = streamRef.current?.getTracks() ?? [];
    tracks.forEach((track) => track.addEventListener("ended", checkState));

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("fullscreenchange", handleFullscreen);
      window.clearInterval(interval);
      tracks.forEach((track) => track.removeEventListener("ended", checkState));
    };
  }, [attempt?.id, attempt?.status, sendEvent]);

  useEffect(() => {
    if (!attempt || attempt.status !== "IN_PROGRESS") return;
    setRemainingSeconds(attempt.remainingSeconds);

    const timer = window.setInterval(() => {
      setRemainingSeconds((current) => {
        if (current <= 1) {
          window.clearInterval(timer);
          void (async () => {
            if (endingRef.current) return;
            endingRef.current = true;
            try {
              const result = await submitStudentAssessment(attempt.id);
              const latest = await getStudentAssessmentAttempt(attempt.id);
              setAttempt({ ...latest, status: result.status, submissionReason: result.submissionReason });
              navigate(`/student/assessment-result/${attempt.id}`);
            } catch (err) {
              endingRef.current = false;
              setError(errorMessage(err));
            } finally {
              stopMedia();
              await exitFullscreen();
            }
          })();
          return 0;
        }
        return current - 1;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [attempt?.id, attempt?.status, attempt?.remainingSeconds, exitFullscreen, stopMedia, navigate]);

  useEffect(() => {
    return () => {
      endingRef.current = true;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, []);

  const selectAnswer = async (questionId: string, answer: string) => {
    if (!attempt || attempt.status !== "IN_PROGRESS") return;
    setSavingQuestion(questionId);
    try {
      await saveStudentAssessmentAnswer(attempt.id, questionId, answer);
      setAttempt((current) =>
        current
          ? {
              ...current,
              answers: [
                ...current.answers.filter((item) => item.questionId !== questionId),
                { questionId, answer, answeredAt: new Date().toISOString() },
              ],
            }
          : current,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingQuestion(null);
    }
  };

  const runCode = async () => {
    if (!attempt || !current || current.type !== "CODING" || runningCode) return;
    const language = selectedLanguage[current.id] ?? "Python";
    const codeKey = `${current.id}:${language}`;
    const sourceCode = localCode[codeKey] ?? starterForLanguage(current.starterCode, language);
    setRunningCode(true);
    setError("");
    setTestPanel("result");

    try {
      const result = await runStudentCodingQuestion(attempt.id, current.id, language, sourceCode);
      setRunResults((state) => ({ ...state, [current.id]: result }));
      const refreshed = await getStudentAssessmentAttempt(attempt.id);
      setAttempt(refreshed);
      if (result.status === "PASSED") {
        setWarningBanner(`Question ${current.questionNumber}: all ${result.totalTests} test cases passed. You can submit once every coding question passes.`);
        window.setTimeout(() => setWarningBanner(""), 5000);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRunningCode(false);
    }
  };

  const runCustom = async () => {
    if (!attempt || !current || current.type !== "CODING" || runningCustomInput) return;

    const sourceCode = localCode[codeKey] ?? starterForLanguage(current.starterCode, language);
    setRunningCustomInput(true);
    setError("");
    setCustomResult(null);

    try {
      const result = await runStudentCustomInput(
        attempt.id,
        current.id,
        language,
        sourceCode,
        customInput,
      );
      setCustomResult(result);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRunningCustomInput(false);
    }
  };

  const submitCurrentCodingQuestion = async () => {
    if (!attempt || !current || current.type !== "CODING" || attempt.status !== "IN_PROGRESS") return;
    const result = runResults[current.id];
    if (!result || result.status !== "PASSED") {
      setError("Compile & Run must pass every test case before you can submit this question.");
      return;
    }

    setError("");
    try {
      await submitStudentCodingQuestion(attempt.id, current.id);
      const latest = await getStudentAssessmentAttempt(attempt.id);
      setAttempt(latest);
      setWarningBanner(`Question ${current.questionNumber} submitted successfully.`);
      window.setTimeout(() => setWarningBanner(""), 4000);

      if (currentQuestion < attempt.questions.length - 1) {
        setCurrentQuestion((value) => Math.min(attempt.questions.length - 1, value + 1));
        setSampleIndex(0);
        setTestPanel("cases");
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const manualSubmit = async () => {
    if (!attempt || attempt.status !== "IN_PROGRESS") return;
    setError("");
    try {
      const result = await submitStudentAssessment(attempt.id);
      const latest = await getStudentAssessmentAttempt(attempt.id);
      setAttempt({ ...latest, status: result.status, submissionReason: result.submissionReason });
      setSubmitConfirm(false);
      await finishLocalSession();
      navigate(`/student/assessment-result/${attempt.id}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const answeredCount = attempt?.answers.length ?? 0;
  const isSubmitted = Boolean(attempt && attempt.status !== "IN_PROGRESS");
  const current = attempt?.questions[currentQuestion] ?? null;
  const selectedAnswer = current && attempt ? getSelectedAnswer(attempt, current.id) : null;

  const allCodingPassed = useMemo(() => {
    if (!attempt) return false;
    const codingQuestions = attempt.questions.filter((question) => question.type === "CODING");
    return codingQuestions.every((question) =>
      question.latestCodingSubmission?.status === "PASSED" &&
      attempt.answers.some((answer) => answer.questionId === question.id && answer.answer === "SUBMITTED")
    );
  }, [attempt]);

  const currentCodingSubmitted = Boolean(
    current?.type === "CODING" &&
    attempt?.answers.some((answer) => answer.questionId === current.id && answer.answer === "SUBMITTED")
  );

  if (loading) {
    return <div className="min-h-screen bg-[#0f1115] text-white flex items-center justify-center">Loading assessment...</div>;
  }

  if (error && !assessment) {
    return (
      <div className="min-h-screen bg-[#0f1115] text-white flex items-center justify-center p-6">
        <div className="max-w-lg">
          <h1 className="text-2xl font-semibold">Unable to load assessment</h1>
          <p className="mt-3 text-slate-300">{error}</p>
          <button className="mt-6 rounded-lg bg-slate-800 px-5 py-3" onClick={() => navigate("/student/assessments")}>Back</button>
        </div>
      </div>
    );
  }

  if (!assessment) return null;

  const showGate =
    !attempt ||
    (attempt.status === "IN_PROGRESS" &&
      (!cameraReady || !microphoneReady || !fullscreenReady));

  if (showGate) {
    return (
      <div ref={rootRef} className="min-h-screen bg-[#0f1115] text-white p-5 md:p-8">
        <div className="max-w-6xl mx-auto">
          <div className="flex items-start justify-between gap-4 mb-7">
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">TalentBridge Secure Assessment</p>
              <h1 className="text-3xl font-bold mt-2">{assessment.title}</h1>
              <p className="text-slate-400 mt-2">{assessment.type === "DSA" ? "Coding assessment" : "Aptitude assessment"} · {assessment.questionCount} questions · {assessment.durationMinutes} minutes</p>
            </div>
            <button className="rounded-lg border border-slate-700 px-4 py-2 text-sm" onClick={() => navigate(`/student/assessment-instructions/${assessment.id}`)}>Back</button>
          </div>

          <div className="grid lg:grid-cols-[1fr_420px] gap-6">
            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
              <h2 className="text-xl font-semibold">Secure check before you start</h2>
              <p className="text-sm text-slate-400 mt-2">Camera, microphone and fullscreen are mandatory. The timer starts only after every check passes.</p>
              <div className="mt-6 space-y-3">
                {[["Camera", cameraReady], ["Microphone", microphoneReady], ["Fullscreen", fullscreenReady]].map(([label, ready]) => (
                  <div key={String(label)} className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-4 py-4">
                    <span>{String(label)}</span>
                    <span className={ready ? "text-emerald-400" : "text-amber-400"}>{ready ? "Ready" : "Required"}</span>
                  </div>
                ))}
              </div>
              {permissionError && <div className="mt-5 rounded-xl border border-red-800 bg-red-950/40 p-4 text-sm text-red-200">{permissionError}</div>}
              <button disabled={starting} onClick={() => void startOrResume()} className="mt-6 w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-5 py-3 font-semibold">
                {starting ? "Checking camera, microphone and fullscreen..." : attempt?.status === "IN_PROGRESS" ? "Resume secure assessment" : "Allow access and start assessment"}
              </button>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
              <div className="flex items-center justify-between mb-3"><p className="text-xs uppercase tracking-wider text-slate-500">Camera preview</p><span className="text-xs text-emerald-400">Local only</span></div>
              <div className="aspect-video rounded-xl overflow-hidden bg-black relative">
                <video ref={registerCameraVideo} autoPlay muted playsInline className="w-full h-full object-cover [transform:scaleX(-1)]" />
                {!cameraReady && <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-500">Camera preview will appear after permission is granted.</div>}
              </div>
              <p className="text-xs text-slate-500 mt-3">Your video is displayed locally for presence verification. This version does not record or upload the camera stream.</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (isSubmitted) {
    return (
      <div className="min-h-screen bg-[#0f1115] text-white flex items-center justify-center p-6">
        <div className="w-full max-w-2xl rounded-3xl border border-slate-800 bg-slate-900 p-8 text-center">
          <div className="mx-auto w-16 h-16 rounded-full bg-emerald-500/15 text-emerald-400 flex items-center justify-center text-3xl">✓</div>
          <h1 className="text-3xl font-bold mt-5">Assessment submitted</h1>
          <p className="text-slate-400 mt-2">{attempt?.submissionReason === "PROCTORING_VIOLATION" ? "The assessment was auto-submitted after the maximum proctoring violations." : attempt?.submissionReason === "TIME_EXPIRED" ? "The assessment was auto-submitted when the timer expired." : "Your assessment has been submitted successfully."}</p>
          <div className="grid grid-cols-3 gap-3 mt-8 text-left">
            <div className="rounded-xl bg-slate-950 border border-slate-800 p-4"><p className="text-xs text-slate-500">Marks</p><p className="text-2xl font-bold mt-1">{attempt?.score ?? 0} / {attempt?.maxScore ?? assessment.questionCount}</p></div>
            <div className="rounded-xl bg-slate-950 border border-slate-800 p-4"><p className="text-xs text-slate-500">Percentage</p><p className="text-2xl font-bold mt-1">{attempt?.percentage ?? 0}%</p></div>
            <div className="rounded-xl bg-slate-950 border border-slate-800 p-4"><p className="text-xs text-slate-500">Warnings</p><p className="text-2xl font-bold mt-1">{attempt?.proctoringWarnings ?? 0}</p></div>
          </div>
          <button className="mt-8 rounded-xl bg-emerald-600 px-6 py-3 font-semibold" onClick={() => navigate("/student/assessments")}>Back to assessments</button>
        </div>
      </div>
    );
  }

  if (!attempt || !current) return null;

  const isCoding = current.type === "CODING";
  const language = selectedLanguage[current.id] ?? "Python";
  const codeKey = `${current.id}:${language}`;
  const code = localCode[codeKey] ?? starterForLanguage(current.starterCode, language);
  const sampleCases = current.testCases;
  const selectedSample = sampleCases[Math.min(sampleIndex, Math.max(0, sampleCases.length - 1))];
  const runResult = runResults[current.id];
  const latestPassed = current.latestCodingSubmission?.status === "PASSED";
  const aptitudeSections = ["ALL", "QUANTITATIVE", "LOGICAL", "VERBAL", "TECHNICAL"];
  const visibleQuestions = attempt.questions.filter((question) => aptitudeFilter === "ALL" || question.section === aptitudeFilter);

  const handleEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Tab") return;
    event.preventDefault();
    const target = event.currentTarget;
    const start = target.selectionStart;
    const end = target.selectionEnd;
    const next = `${code.slice(0, start)}    ${code.slice(end)}`;
    setLocalCode((state) => ({ ...state, [codeKey]: next }));
    requestAnimationFrame(() => {
      target.selectionStart = start + 4;
      target.selectionEnd = start + 4;
    });
  };

  return (
    <div ref={rootRef} className="min-h-screen bg-[#f7f8fa] text-slate-900">
      <header className="h-14 bg-[#202124] text-white flex items-center justify-between px-4 border-b border-black sticky top-0 z-40">
        <div className="flex items-center gap-4 min-w-0">
          <div className="font-black text-lg tracking-tight text-emerald-400">TB</div>
          <div className="h-6 w-px bg-slate-600" />
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-wider text-slate-400">Assessment</p>
            <h1 className="text-sm font-semibold truncate max-w-[360px]">{attempt.assessment.title}</h1>
          </div>
        </div>
        <div className="flex items-center gap-2 sm:gap-4">
          <div className={`hidden sm:flex items-center gap-2 text-xs rounded-md px-3 py-1.5 border ${cameraReady && microphoneReady && fullscreenReady ? "border-emerald-700 bg-emerald-950/40 text-emerald-300" : "border-red-700 bg-red-950/40 text-red-300"}`}>
            <span className="w-2 h-2 rounded-full bg-current" /> Secure mode
          </div>
          <div className={`font-mono font-bold text-sm px-3 py-1.5 rounded-md ${remainingSeconds <= 60 ? "bg-red-600" : "bg-[#303134]"}`}>{formatTime(remainingSeconds)}</div>
          <button disabled={!allCodingPassed} onClick={() => setSubmitConfirm(true)} className="rounded-md bg-emerald-600 hover:bg-emerald-500 px-4 py-2 text-sm font-semibold disabled:opacity-40 disabled:cursor-not-allowed">
            Submit
          </button>
        </div>
      </header>

      {warningBanner && <div className="fixed top-16 left-1/2 -translate-x-1/2 z-[70] w-[min(760px,calc(100%-24px))] rounded-lg border border-amber-400 bg-amber-50 text-amber-950 px-5 py-4 shadow-2xl text-sm font-semibold flex items-center gap-4">
        <span className="flex-1">⚠ {warningBanner}</span>
        {(!cameraReady || !microphoneReady) && attempt?.status === "IN_PROGRESS" && <button onClick={() => void restoreMedia()} className="shrink-0 rounded-md bg-slate-900 text-white px-3 py-2 text-xs">Restore camera/mic</button>}
        {!fullscreenReady && attempt?.status === "IN_PROGRESS" && <button onClick={() => void (rootRef.current?.requestFullscreen?.())} className="shrink-0 rounded-md bg-slate-900 text-white px-3 py-2 text-xs">Restore fullscreen</button>}
      </div>}

      {isCoding ? (
        <main className="h-[calc(100vh-56px)] min-h-[700px] flex flex-col lg:flex-row overflow-hidden">
          <section className="w-full lg:w-[48%] bg-[#0d0f10] text-white border-r border-[#343638] flex flex-col min-h-0">
            <div className="h-12 shrink-0 bg-[#181a1b] border-b border-[#343638] flex items-center justify-between px-4">
              <div className="flex items-center gap-2">
                <button disabled={currentQuestion === 0} onClick={() => setCurrentQuestion((value) => Math.max(0, value - 1))} className="w-8 h-8 rounded border border-[#3d4042] text-slate-300 disabled:opacity-30">‹</button>
                <button disabled={currentQuestion === attempt.questions.length - 1} onClick={() => setCurrentQuestion((value) => Math.min(attempt.questions.length - 1, value + 1))} className="w-8 h-8 rounded border border-[#3d4042] text-slate-300 disabled:opacity-30">›</button>
                <span className="text-sm font-semibold">Question {current.questionNumber} of {attempt.questions.length}</span>
              </div>
              <span className={`text-xs px-2.5 py-1 rounded border ${latestPassed ? "border-emerald-700 bg-emerald-950/50 text-emerald-300" : "border-slate-600 text-slate-400"}`}>{latestPassed ? "Passed" : current.difficulty}</span>
            </div>

            <div className="flex-1 overflow-y-auto p-6 lg:p-7">
              <div className="flex items-start justify-between gap-4">
                <h2 className="text-2xl font-bold leading-tight">{current.title}</h2>
                <span className="text-xs text-slate-500 whitespace-nowrap">{current.topics.slice(0, 2).join(" · ")}</span>
              </div>

              <div className="mt-5 text-[15px] leading-7 text-slate-200 whitespace-pre-wrap">{current.description}</div>

              {current.constraints && (
                <div className="mt-7">
                  <h3 className="text-sm font-bold mb-2">Constraints</h3>
                  <div className="text-sm text-slate-300 whitespace-pre-wrap leading-6">{current.constraints}</div>
                </div>
              )}

              <div className="mt-8">
                <h3 className="text-sm font-bold mb-3">Examples</h3>
                <div className="space-y-3">
                  {sampleCases.map((testCase, index) => (
                    <button key={testCase.id} onClick={() => { setSampleIndex(index); setTestPanel("cases"); }} className={`w-full text-left rounded-md border p-4 transition ${sampleIndex === index ? "border-emerald-600 bg-[#151a17]" : "border-[#343638] bg-[#17191a] hover:border-[#555]"}`}>
                      <div className="text-xs text-slate-500 mb-2">Example {index + 1}</div>
                      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                        <div><p className="text-[10px] font-bold tracking-wider text-slate-500">INPUT</p><pre className="mt-1 text-sm text-slate-200 whitespace-pre-wrap font-mono">{displayValue(testCase.input)}</pre></div>
                        <div><p className="text-[10px] font-bold tracking-wider text-slate-500">OUTPUT</p><pre className="mt-1 text-sm text-slate-200 whitespace-pre-wrap font-mono">{displayValue(testCase.expectedOutput)}</pre></div>
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              <details className="mt-8 border-t border-[#2e3031] pt-4 group">
                <summary className="cursor-pointer text-sm font-semibold list-none flex justify-between">Expected Complexity <span>⌄</span></summary>
                <p className="mt-3 text-sm text-slate-400">Choose an algorithm appropriate for the stated constraints and target placement difficulty.</p>
              </details>
              <details className="mt-4 border-t border-[#2e3031] pt-4 group">
                <summary className="cursor-pointer text-sm font-semibold list-none flex justify-between">Topic Tags <span>⌄</span></summary>
                <div className="mt-3 flex flex-wrap gap-2">{current.topics.map((topic) => <span key={topic} className="rounded-full border border-[#3a3c3e] px-3 py-1 text-xs text-slate-400">{topic}</span>)}</div>
              </details>
            </div>
          </section>

          <section className="w-full lg:w-[52%] bg-[#111214] flex flex-col min-h-0">
            <div className="h-12 shrink-0 bg-[#18191b] border-b border-[#343638] flex items-center justify-between px-3">
              <div className="flex items-center gap-2">
                <label htmlFor="coding-language" className="sr-only">Programming language</label>
                <select id="coding-language" disabled={currentCodingSubmitted} value={language} onChange={(event) => {
                  const next = event.target.value as SupportedCodingLanguage;
                  const nextCodeKey = `${current.id}:${next}`;
                  setSelectedLanguage((state) => ({ ...state, [current.id]: next }));
                  setLocalCode((state) =>
                    state[nextCodeKey] !== undefined
                      ? state
                      : { ...state, [nextCodeKey]: starterForLanguage(current.starterCode, next) },
                  );
                  setRunResults((state) => { const copy = { ...state }; delete copy[current.id]; return copy; });
                  setTestPanel("cases");
                }} className="bg-[#25272a] border border-[#46484b] text-white rounded-md px-3 py-1.5 text-sm outline-none">
                  {SUPPORTED_CODING_LANGUAGES.map((item) => <option key={item} value={item}>{codeLanguageLabel(item)}</option>)}
                </select>
                <span className="text-xs text-slate-500 hidden md:inline">stdin / stdout</span>
              </div>
              <div className="flex items-center gap-3 text-xs text-slate-400">
                <span>{currentCodingSubmitted ? "✓ Question submitted" : latestPassed ? "✓ All tests passed" : "Not submitted"}</span>
                <span className="text-slate-600">|</span>
                <span>Q{current.questionNumber}/{attempt.questions.length}</span>
              </div>
            </div>

            <div className="flex-1 min-h-0 flex overflow-hidden">
              <div className="w-12 shrink-0 bg-[#18191b] text-[#62666b] font-mono text-sm leading-6 text-right pr-3 pt-4 select-none overflow-hidden">
                {code.split("\n").map((_, index) => <div key={index}>{index + 1}</div>)}
              </div>
              <textarea
                value={code}
                onChange={(event) => setLocalCode((state) => ({ ...state, [codeKey]: event.target.value }))}
                onKeyDown={handleEditorKeyDown}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                className="flex-1 min-h-[430px] resize-none bg-[#111214] text-[#e8eaed] font-mono text-[15px] leading-6 p-4 outline-none border-0 whitespace-pre"
                aria-label="Code editor"
              />
            </div>

            <div className="shrink-0 border-t border-[#343638] bg-[#18191b]">
              <div className="h-11 flex items-center gap-1 px-3 border-b border-[#2e3032]">
                <button onClick={() => setTestPanel("cases")} className={`px-4 py-2 text-sm ${testPanel === "cases" ? "text-white border-b-2 border-emerald-500" : "text-slate-500"}`}>Test Cases</button>
                <button onClick={() => setTestPanel("result")} className={`px-4 py-2 text-sm ${testPanel === "result" ? "text-white border-b-2 border-emerald-500" : "text-slate-500"}`}>Result</button>
                <span className="ml-auto text-xs text-slate-500">Hidden tests are checked on Compile & Test</span>
              </div>

              <div className="h-[190px] overflow-y-auto px-4 py-3 text-sm">
                {testPanel === "cases" ? (
                  <div>
                    <div className="flex gap-2 mb-3 flex-wrap">
                      {sampleCases.map((testCase, index) => <button key={testCase.id} onClick={() => setSampleIndex(index)} className={`rounded-md px-3 py-1.5 text-xs border ${sampleIndex === index ? "border-emerald-600 bg-emerald-950/40 text-emerald-300" : "border-[#3a3c3e] text-slate-400"}`}>Case {index + 1}</button>)}
                    </div>
                    {selectedSample ? (
                      <div className="grid md:grid-cols-2 gap-3">
                        <div className="rounded-md border border-[#343638] bg-[#111214] p-3"><p className="text-[10px] font-bold text-slate-500">INPUT</p><pre className="mt-2 font-mono text-xs text-slate-300 whitespace-pre-wrap">{displayValue(selectedSample.input)}</pre></div>
                        <div className="rounded-md border border-[#343638] bg-[#111214] p-3"><p className="text-[10px] font-bold text-slate-500">EXPECTED OUTPUT</p><pre className="mt-2 font-mono text-xs text-slate-300 whitespace-pre-wrap">{displayValue(selectedSample.expectedOutput)}</pre></div>
                      </div>
                    ) : <p className="text-slate-500">No visible sample cases are configured.</p>}
                  </div>
                ) : (
                  <div>
                    {!runResult && <p className="text-slate-500">Run Compile & Test to execute the solution against all configured test cases.</p>}
                    {runResult && (
                      <div>
                        <div className={`rounded-md border p-3 ${runResult.status === "PASSED" ? "border-emerald-700 bg-emerald-950/30" : "border-red-700 bg-red-950/30"}`}>
                          <div className="flex items-center justify-between"><b className={runResult.status === "PASSED" ? "text-emerald-300" : "text-red-300"}>{runResult.status === "PASSED" ? "All test cases passed" : runResult.status.replace("_", " ")}</b><span className="text-xs text-slate-400">{runResult.passedTests}/{runResult.totalTests} passed · {runResult.executionTimeMs} ms</span></div>
                          {runResult.compilerOutput && <pre className="mt-3 text-xs whitespace-pre-wrap text-red-300">{runResult.compilerOutput}</pre>}
                        </div>
                        <div className="mt-3 space-y-2">
                          {runResult.testResults.map((test, index) => <div key={test.id} className="flex items-center justify-between rounded-md border border-[#343638] bg-[#111214] px-3 py-2"><span className="text-xs text-slate-300">Test case {index + 1}{test.hidden ? " · hidden" : ""}</span><span className={test.passed ? "text-xs text-emerald-400" : "text-xs text-red-400"}>{test.passed ? "Passed" : test.error || "Failed"}</span></div>)}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="h-14 border-t border-[#343638] flex items-center justify-end gap-3 px-4">
                <button onClick={() => { setCustomResult(null); setCustomInputOpen(true); }} disabled={runningCode || currentCodingSubmitted} className="rounded-md border border-[#4a4c4f] text-slate-200 px-4 py-2 text-sm disabled:opacity-40">Custom Input</button>
                <button disabled={runningCode || currentCodingSubmitted} onClick={() => void runCode()} className="rounded-md bg-[#3f454a] hover:bg-[#50565b] text-white px-5 py-2 text-sm font-semibold disabled:opacity-50">{runningCode ? "Compiling..." : "Compile & Run"}</button>
                <button disabled={currentCodingSubmitted || !latestPassed || runningCode} onClick={() => void submitCurrentCodingQuestion()} className="rounded-md bg-emerald-600 hover:bg-emerald-500 text-white px-6 py-2 text-sm font-semibold disabled:opacity-40 disabled:cursor-not-allowed">{currentCodingSubmitted ? "Question Submitted" : "Submit Question"}</button>
              </div>
            </div>
          </section>
        </main>
      ) : (
        <main className="h-[calc(100vh-56px)] min-h-[700px] flex flex-col overflow-hidden bg-[#f6f7f9]">
          <div className="shrink-0 bg-white border-b px-4 py-2 flex items-center gap-2 overflow-x-auto">
            {aptitudeSections.map((section) => <button key={section} onClick={() => setAptitudeFilter(section)} className={`px-4 py-2 rounded-md text-sm whitespace-nowrap ${aptitudeFilter === section ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"}`}>{section === "ALL" ? "All Questions" : section[0] + section.slice(1).toLowerCase()}</button>)}
          </div>
          <div className="flex-1 min-h-0 grid lg:grid-cols-[220px_minmax(0,1fr)_260px]">
            <aside className="bg-white border-r p-4 overflow-y-auto">
              <h3 className="font-semibold text-sm">Question Palette</h3>
              <p className="text-xs text-slate-500 mt-1">Green = answered</p>
              <div className="grid grid-cols-5 gap-2 mt-4">{visibleQuestions.map((question) => { const index = attempt.questions.findIndex((item) => item.id === question.id); const answered = attempt.answers.some((answer) => answer.questionId === question.id); return <button key={question.id} onClick={() => setCurrentQuestion(index)} className={`h-9 rounded-md text-sm border ${index === currentQuestion ? "bg-slate-900 text-white border-slate-900" : answered ? "bg-emerald-50 border-emerald-300 text-emerald-700" : "bg-white border-slate-300 text-slate-700"}`}>{question.questionNumber}</button>; })}</div>
              <div className="mt-6 pt-4 border-t text-xs text-slate-500 space-y-2"><div>Answered: <b>{answeredCount}</b></div><div>Not answered: <b>{attempt.questions.length - answeredCount}</b></div><div>Warnings: <b className="text-amber-700">{attempt.proctoringWarnings}/2</b></div></div>
            </aside>

            <section className="overflow-y-auto p-5 lg:p-8">
              <div className="max-w-4xl mx-auto bg-white border rounded-xl min-h-[620px] flex flex-col">
                <div className="px-6 py-5 border-b flex items-start justify-between"><div><p className="text-xs text-slate-500">Question {current.questionNumber} of {attempt.questions.length}</p><h2 className="text-xl font-bold mt-1">{current.title}</h2><p className="text-xs text-slate-500 mt-1">{current.section ? current.section.replace("_", " ") : "Technical"}</p></div><span className="rounded-full bg-slate-100 px-3 py-1 text-xs">{current.difficulty}</span></div>
                <div className="p-6 flex-1"><p className="text-[15px] leading-7 whitespace-pre-wrap">{current.description}</p>{Array.isArray(current.options) && <div className="mt-7 space-y-3">{current.options.map((option) => { const key = optionKey(option); const selected = selectedAnswer === key; return <button key={key} disabled={savingQuestion === current.id} onClick={() => void selectAnswer(current.id, key)} className={`w-full text-left rounded-lg border px-4 py-4 flex items-start gap-3 transition ${selected ? "border-slate-900 bg-slate-50" : "border-slate-200 hover:border-slate-400"}`}><span className={`w-8 h-8 rounded-full border flex items-center justify-center text-sm font-semibold shrink-0 ${selected ? "bg-slate-900 text-white border-slate-900" : "bg-white"}`}>{key}</span><span className="text-sm leading-6">{optionText(option)}</span></button>; })}</div>}</div>
                <div className="border-t px-6 py-4 flex items-center justify-between"><button disabled={currentQuestion === 0} onClick={() => setCurrentQuestion((value) => Math.max(0, value - 1))} className="rounded-md border px-5 py-2.5 text-sm disabled:opacity-40">Previous</button><button onClick={() => setCurrentQuestion((value) => Math.min(attempt.questions.length - 1, value + 1))} className="rounded-md bg-slate-900 text-white px-6 py-2.5 text-sm font-semibold">{currentQuestion === attempt.questions.length - 1 ? "Review" : "Save & Next"}</button></div>
              </div>
            </section>

            <aside className="bg-white border-l p-4 overflow-y-auto">
              <div className="rounded-lg border p-4"><div className="flex justify-between items-center"><b className="text-sm">Proctoring</b><span className="text-xs text-emerald-600">Active</span></div><div className="mt-4 space-y-3 text-xs"><div className="flex justify-between"><span>Camera</span><b className={cameraReady ? "text-emerald-600" : "text-red-600"}>{cameraReady ? "ON" : "OFF"}</b></div><div className="flex justify-between"><span>Microphone</span><b className={microphoneReady ? "text-emerald-600" : "text-red-600"}>{microphoneReady ? "ON" : "OFF"}</b></div><div className="flex justify-between"><span>Fullscreen</span><b className={fullscreenReady ? "text-emerald-600" : "text-red-600"}>{fullscreenReady ? "ON" : "OFF"}</b></div><div className="flex justify-between"><span>Warnings</span><b className="text-amber-700">{attempt.proctoringWarnings}/2</b></div></div></div>
              <div className="mt-3 rounded-lg border bg-slate-50 p-4 text-xs text-slate-600">Select one answer for each question. You can revisit questions from the palette before submitting.</div>
            </aside>
          </div>
        </main>
      )}

      {cameraReady && attempt?.status === "IN_PROGRESS" && (
        <div className="fixed bottom-20 right-4 z-50 w-44 rounded-lg overflow-hidden border-2 border-emerald-500 bg-black shadow-2xl">
          <div className="px-2 py-1 bg-[#202124] text-[10px] text-white flex justify-between"><span>Camera</span><span className="text-emerald-400">● LIVE</span></div>
          <video ref={registerCameraVideo} autoPlay muted playsInline className="w-full aspect-video object-cover [transform:scaleX(-1)]" />
        </div>
      )}

      {customInputOpen && isCoding && (
        <div className="fixed inset-0 z-[90] bg-black/70 flex items-center justify-center p-5">
          <div className="w-full max-w-3xl rounded-2xl border border-slate-700 bg-[#17191c] text-white shadow-2xl">
            <div className="px-5 py-4 border-b border-slate-700 flex items-center justify-between">
              <div>
                <h3 className="font-semibold">Custom Input</h3>
                <p className="text-xs text-slate-400 mt-1">Runs only your current code. It does not affect official test results or submission status.</p>
              </div>
              <button onClick={() => setCustomInputOpen(false)} className="text-slate-400 hover:text-white text-xl">×</button>
            </div>
            <div className="p-5 grid gap-4">
              <label className="text-sm">Standard input
                <textarea value={customInput} onChange={(event) => setCustomInput(event.target.value)} maxLength={16384} rows={7} spellCheck={false} placeholder="Enter the input your program should read..." className="mt-2 w-full rounded-lg border border-slate-700 bg-[#0d0f11] p-3 font-mono text-sm text-slate-200 outline-none focus:border-emerald-500" />
              </label>
              {customResult && (
                <div className={`rounded-lg border p-4 ${customResult.status === "PASSED" ? "border-emerald-700 bg-emerald-950/20" : "border-red-700 bg-red-950/20"}`}>
                  <div className="flex items-center justify-between">
                    <span className={customResult.status === "PASSED" ? "text-emerald-300 font-semibold" : "text-red-300 font-semibold"}>{customResult.status === "PASSED" ? "Execution successful" : customResult.status.replace("_", " ")}</span>
                    <span className="text-xs text-slate-400">{customResult.executionTimeMs} ms</span>
                  </div>
                  <pre className="mt-3 max-h-48 overflow-auto rounded bg-black/30 p-3 text-xs whitespace-pre-wrap text-slate-200">{customResult.output || "(no output)"}</pre>
                  {customResult.error && <pre className="mt-2 max-h-32 overflow-auto rounded bg-red-950/30 p-3 text-xs whitespace-pre-wrap text-red-200">{customResult.error}</pre>}
                </div>
              )}
            </div>
            <div className="px-5 py-4 border-t border-slate-700 flex justify-end gap-3">
              <button onClick={() => setCustomInputOpen(false)} className="rounded-md border border-slate-600 px-4 py-2 text-sm">Close</button>
              <button disabled={runningCustomInput} onClick={() => void runCustom()} className="rounded-md bg-emerald-600 hover:bg-emerald-500 px-5 py-2 text-sm font-semibold disabled:opacity-50">{runningCustomInput ? "Running..." : "Run Custom Input"}</button>
            </div>
          </div>
        </div>
      )}

      {error && <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[80] max-w-[90%] rounded-lg border border-red-300 bg-red-50 text-red-800 px-5 py-3 text-sm shadow-xl">{error}</div>}

      {submitConfirm && (
        <div className="fixed inset-0 z-[90] bg-black/70 flex items-center justify-center p-5">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-2xl">
            <h2 className="text-xl font-bold">Submit assessment?</h2>
            <p className="text-sm text-slate-600 mt-2">Final submission is available only after every coding question has passed all test cases and has been manually submitted.</p>
            <div className="mt-4 rounded-lg bg-slate-50 p-4 text-sm"><div className="flex justify-between"><span>Coding questions submitted</span><b>{attempt.questions.filter((q) => q.type === "CODING" && attempt.answers.some((a) => a.questionId === q.id && a.answer === "SUBMITTED")).length}/{attempt.questions.filter((q) => q.type === "CODING").length}</b></div><div className="flex justify-between mt-2"><span>MCQs answered</span><b>{answeredCount}/{attempt.questions.filter((q) => q.type === "MCQ").length}</b></div></div>
            <div className="flex justify-end gap-3 mt-6"><button onClick={() => setSubmitConfirm(false)} className="rounded-md border px-5 py-2.5">Continue test</button><button disabled={!allCodingPassed} onClick={() => void manualSubmit()} className="rounded-md bg-emerald-600 text-white px-5 py-2.5 disabled:opacity-40">Final Submit</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
