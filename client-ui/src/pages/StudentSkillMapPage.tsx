import { useEffect, useState } from "react";
import AppShell from "../components/AppShell";
import {
  Badge,
  Card,
  Progress,
  SectionTitle,
  Stat,
} from "../components/UI";
import {
  getStudentSkillMap,
  type StudentSkillMap,
  type StudentSkillMapItem,
} from "../services/student.service";

function proficiencyTone(value: number): "green" | "orange" | "purple" {
  if (value >= 70) return "green";
  if (value < 40) return "orange";
  return "purple";
}

function proficiencyLabel(value: number): string {
  if (value >= 70) return "Proficient";
  if (value >= 40) return "In Progress";
  return "Needs Attention";
}

function SkillRow({ skill }: { skill: StudentSkillMapItem }) {
  return (
    <div className="skill-row" key={skill.name}>
      <div>
        <span>{skill.name}</span>
        <b>{skill.proficiency}%</b>
      </div>
      <Progress value={skill.proficiency} tone={proficiencyTone(skill.proficiency)} />
    </div>
  );
}

function SkillTableRow({ skill }: { skill: StudentSkillMapItem }) {
  return (
    <div className="table-row" key={skill.name}>
      <div>
        <b>{skill.name}</b>
        <small>
          {skill.category} ·{" "}
          {skill.evidence > 0
            ? `${skill.evidence} assessed question${skill.evidence === 1 ? "" : "s"}`
            : "Profile skill"}
        </small>
      </div>
      <Badge tone={proficiencyTone(skill.proficiency)}>
        {proficiencyLabel(skill.proficiency)}
      </Badge>
      <Progress value={skill.proficiency} tone={proficiencyTone(skill.proficiency)} />
      <span>{skill.proficiency}%</span>
    </div>
  );
}

export default function StudentSkillMapPage() {
  const [skillMap, setSkillMap] = useState<StudentSkillMap | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    getStudentSkillMap()
      .then((data) => {
        if (active) setSkillMap(data);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(
          err instanceof Error ? err.message : "Unable to load skill map"
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <AppShell
        title="Skill Map"
        subtitle="Building your assessment-derived skill profile."
      >
        <Card>
          <p>Loading skill evidence...</p>
        </Card>
      </AppShell>
    );
  }

  if (error || !skillMap) {
    return (
      <AppShell
        title="Skill Map"
        subtitle="Track your skills, identify gaps, and focus your preparation."
      >
        <Card>
          <SectionTitle title="Unable to load skill map" />
          <p>{error || "No skill-map data is available."}</p>
        </Card>
      </AppShell>
    );
  }

  return (
    <AppShell
      title="Skill Map"
      subtitle="Assessment performance translated into clear strengths and skill gaps."
    >
      <div className="grid four">
        <Stat
          label="Assessment Score"
          value={skillMap.overallScore === null ? "—" : `${skillMap.overallScore}/100`}
          meta={`${skillMap.completedAssessments} completed assessment${skillMap.completedAssessments === 1 ? "" : "s"}`}
        />
        <Stat
          label="Proficient"
          value={String(skillMap.proficient)}
          meta="70% or above"
          tone="green"
        />
        <Stat
          label="In Progress"
          value={String(skillMap.inProgress)}
          meta="40–69%"
        />
        <Stat
          label="Needs Attention"
          value={String(skillMap.needsAttention)}
          meta="Below 40%"
          tone="orange"
        />
      </div>

      {skillMap.skills.length === 0 ? (
        <Card>
          <SectionTitle
            title="No skill evidence yet"
            sub="Complete a published assessment or add skills to your profile to start building the map."
          />
        </Card>
      ) : (
        <>
          <div className="grid two">
            <Card>
              <SectionTitle
                title="Top Strengths"
                sub="Highest-performing skills supported by assessment evidence."
              />
              {skillMap.strengths.length === 0 ? (
                <p>No completed assessment evidence yet.</p>
              ) : (
                skillMap.strengths.map((skill) => <SkillRow skill={skill} key={skill.name} />)
              )}
            </Card>

            <Card>
              <SectionTitle
                title="Priority Gaps"
                sub="Lower-performing assessed skills should receive attention first."
              />
              {skillMap.gaps.length === 0 ? (
                <p>No priority gaps yet.</p>
              ) : (
                skillMap.gaps.map((skill) => (
                  <div className="metric-row" key={skill.name}>
                    <div>
                      <b>{skill.name}</b>
                      <small>{skill.category}</small>
                    </div>
                    <Progress
                      value={skill.proficiency}
                      tone={proficiencyTone(skill.proficiency)}
                    />
                    <strong>{skill.proficiency}</strong>
                  </div>
                ))
              )}
            </Card>
          </div>

          <Card>
            <SectionTitle
              title="All Skills"
              sub="Assessment evidence takes precedence over profile-only proficiency."
            />
            <div className="table">
              {skillMap.skills.map((skill) => (
                <SkillTableRow skill={skill} key={skill.name} />
              ))}
            </div>
          </Card>

          <Card>
            <SectionTitle
              title="Recommended Next Steps"
              sub="Simple actions derived from your current assessment gaps."
            />
            {skillMap.recommendations.length === 0 ? (
              <p>Complete more assessments to unlock targeted recommendations.</p>
            ) : (
              <div className="placeholder-list">
                {skillMap.recommendations.map((item) => (
                  <div key={item.skill}>
                    <span className="app-icon">!</span>
                    <div>
                      <b>{item.skill}</b>
                      <small>{item.nextStep}</small>
                    </div>
                    <Badge tone={item.priority === "HIGH" ? "orange" : "purple"}>
                      {item.priority}
                    </Badge>
                    <small>{item.reason}</small>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </>
      )}
    </AppShell>
  );
}
