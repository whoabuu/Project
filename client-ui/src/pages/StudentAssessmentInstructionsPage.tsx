import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import axios from "axios";
import AppShell from "../components/AppShell";
import { Badge, Card, SectionTitle } from "../components/UI";
import {
  getStudentAssessment,
  type StudentAssessmentDetail,
} from "../services/student-assessment.service";

function errorMessage(error: unknown) {
  if (axios.isAxiosError(error)) {
    return error.response?.data?.message || "Unable to load assessment.";
  }
  return "Unable to load assessment.";
}

function formatDate(value: string | null) {
  if (!value) return "Not scheduled";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export default function StudentAssessmentInstructionsPage() {
  const { assessmentId } = useParams();
  const navigate = useNavigate();
  const [assessment, setAssessment] = useState<StudentAssessmentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
  let mounted = true;

  async function load() {
    if (!assessmentId) {
      if (mounted) {
        setError("Assessment ID is missing.");
        setLoading(false);
      }
      return;
    }

    try {
      const result = await getStudentAssessment(assessmentId);

      if (mounted) {
        setAssessment(result);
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
}, [assessmentId]);

  if (loading) {
    return <AppShell title="Assessment Instructions" subtitle="Preparing your assessment."><Card><p className="muted">Loading assessment...</p></Card></AppShell>;
  }

  if (error || !assessment) {
    return <AppShell title="Assessment Instructions" subtitle="Review the assessment before starting."><Card><p className="error-text">{error || "Assessment not found."}</p><Link className="btn secondary" to="/student/assessments">Back to assessments</Link></Card></AppShell>;
  }

  const existingAttempt = assessment.attempt;
  const completed = existingAttempt?.status === "SUBMITTED" || existingAttempt?.status === "AUTO_SUBMITTED";
  const upcoming = assessment.availability === "UPCOMING";

  return (
    <AppShell
      title="Assessment Instructions"
      subtitle="Review the rules, duration and proctoring requirements before you begin."
    >
      <Card>
        <div className="section-title">
          <div>
            <h2>{assessment.title}</h2>
            <p>{assessment.description || "Placement assessment"}</p>
          </div>
          <Badge tone={assessment.type === "DSA" ? "purple" : "green"}>{assessment.type}</Badge>
        </div>

        <div className="grid four">
          <div><span className="eyebrow">QUESTIONS</span><h3>{assessment.questionCount}</h3></div>
          <div><span className="eyebrow">DURATION</span><h3>{assessment.durationMinutes} min</h3></div>
          <div><span className="eyebrow">DIFFICULTY</span><h3>{assessment.difficulty}</h3></div>
          <div><span className="eyebrow">START</span><h3>{formatDate(assessment.startsAt)}</h3></div>
        </div>
      </Card>

      <div className="grid two">
        <Card>
          <SectionTitle title="Instructions" />
          <div className="instruction-copy">
            {assessment.instructions ? (
              <p style={{ whiteSpace: "pre-wrap" }}>{assessment.instructions}</p>
            ) : (
              <>
                <p>Answer every question carefully. Your attempt is timed from the moment it starts.</p>
                <p>The assessment must be completed in fullscreen mode.</p>
              </>
            )}
          </div>
        </Card>

        <Card>
          <SectionTitle title="Proctoring requirements" />
          <div className="placeholder-list">
            <div><span className="app-icon">1</span><div><b>Camera access</b><small>Your camera must remain available during the attempt. No recording is uploaded in this version.</small></div></div>
            <div><span className="app-icon">2</span><div><b>Microphone access</b><small>Your microphone must remain available during the attempt.</small></div></div>
            <div><span className="app-icon">3</span><div><b>Fullscreen</b><small>Leaving fullscreen, changing tabs or losing focus can create a proctoring warning.</small></div></div>
            <div><span className="app-icon">4</span><div><b>Maximum 2 warnings</b><small>The third counted violation automatically submits the assessment.</small></div></div>
          </div>
        </Card>
      </div>

      <Card>
        <SectionTitle title="Before you start" sub="Make sure you are ready for the complete timed session." />
        <div className="filter-row">
          <Badge tone="gray">Quiet environment</Badge>
          <Badge tone="gray">Stable internet</Badge>
          <Badge tone="gray">Camera available</Badge>
          <Badge tone="gray">Microphone available</Badge>
          <Badge tone="gray">Fullscreen required</Badge>
        </div>
        <div className="button-row" style={{ marginTop: 18 }}>
          <Link className="btn secondary" to="/student/assessments">Back</Link>
          {completed ? (
            <button className="btn secondary" disabled>Attempt already submitted</button>
          ) : upcoming ? (
            <button className="btn secondary" disabled>Assessment has not started</button>
          ) : (
            <button className="btn primary" onClick={() => navigate(`/student/assessment-attempt/${assessment.id}`)}>
              {existingAttempt?.status === "IN_PROGRESS" ? "Continue assessment" : "Start assessment"}
            </button>
          )}
        </div>
      </Card>
    </AppShell>
  );
}
