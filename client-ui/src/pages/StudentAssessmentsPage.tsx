import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import axios from "axios";
import AppShell from "../components/AppShell";
import { Badge, Card, SectionTitle } from "../components/UI";
import {
  getStudentAssessments,
  type StudentAssessmentListItem,
} from "../services/student-assessment.service";

function errorMessage(error: unknown) {
  if (axios.isAxiosError(error)) {
    return error.response?.data?.message || "Unable to load assessments.";
  }
  return "Unable to load assessments.";
}

function formatDate(value: string | null) {
  if (!value) return "Not scheduled";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function statusTone(item: StudentAssessmentListItem) {
  if (item.attempt?.status === "SUBMITTED" || item.attempt?.status === "AUTO_SUBMITTED") return "green";
  if (item.availability === "UPCOMING") return "orange";
  return "purple";
}

function statusLabel(item: StudentAssessmentListItem) {
  if (item.attempt?.status === "IN_PROGRESS") return "In progress";
  if (item.attempt?.status === "SUBMITTED") return "Completed";
  if (item.attempt?.status === "AUTO_SUBMITTED") return "Auto submitted";
  if (item.availability === "UPCOMING") return "Upcoming";
  return "Available";
}

export default function StudentAssessmentsPage() {
  const navigate = useNavigate();
  const [assessments, setAssessments] = useState<StudentAssessmentListItem[]>([]);
  const [filter, setFilter] = useState<"ALL" | "DSA" | "APTITUDE">("ALL");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let mounted = true;

    async function load() {
      try {
        setLoading(true);
        setError("");
        const result = await getStudentAssessments();
        if (mounted) setAssessments(result);
      } catch (err) {
        if (mounted) setError(errorMessage(err));
      } finally {
        if (mounted) setLoading(false);
      }
    }

    void load();
    return () => {
      mounted = false;
    };
  }, []);

  const filtered = useMemo(
    () => filter === "ALL" ? assessments : assessments.filter((item) => item.type === filter),
    [assessments, filter]
  );

  return (
    <AppShell
      title="Assessments"
      subtitle="Complete verified placement assessments and build evidence for your readiness."
    >
      <div className="filter-row">
        {(["ALL", "DSA", "APTITUDE"] as const).map((value) => (
          <button
            key={value}
            className={`badge ${filter === value ? "purple" : "gray"}`}
            onClick={() => setFilter(value)}
          >
            {value === "ALL" ? "All" : value === "DSA" ? "DSA" : "Aptitude"}
          </button>
        ))}
      </div>

      {loading && (
        <Card>
          <p className="muted">Loading published assessments...</p>
        </Card>
      )}

      {!loading && error && (
        <Card>
          <p className="error-text">{error}</p>
        </Card>
      )}

      {!loading && !error && filtered.length === 0 && (
        <Card className="empty">
          <div className="empty-icon">◉</div>
          <h3>No published assessments</h3>
          <p>There are no assessments available for you right now.</p>
        </Card>
      )}

      {!loading && !error && filtered.length > 0 && (
        <Card>
          <SectionTitle
            title="Published assessments"
            sub="Only assessments approved and published by your placement team appear here."
          />
          {filtered.map((item) => (
            <div className="assessment-row" key={item.id}>
              <div className="app-icon">{item.type === "DSA" ? "D" : "A"}</div>
              <div>
                <b>{item.title}</b>
                <small>
                  {item.type === "DSA" ? "Coding" : "Aptitude"} · {item.questionCount} questions · {item.durationMinutes} min · {item.difficulty}
                </small>
                <small>
                  {item.availability === "UPCOMING"
                    ? `Starts ${formatDate(item.startsAt)}`
                    : item.endsAt
                      ? `Available until ${formatDate(item.endsAt)}`
                      : "Available now"}
                </small>
              </div>
              <Badge tone={statusTone(item)}>{statusLabel(item)}</Badge>
              <button
                className="btn primary"
                onClick={() => navigate(`/student/assessment-instructions/${item.id}`)}
              >
                {item.attempt?.status === "IN_PROGRESS" ? "Continue" : item.attempt ? "Review" : "View"}
              </button>
            </div>
          ))}
        </Card>
      )}
    </AppShell>
  );
}
