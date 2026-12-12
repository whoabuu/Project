import pdfParse from "pdf-parse";

export interface ResumeAtsAnalysis {
  score: number;
  breakdown: { sectionCompleteness: number; skillsCoverage: number; evidence: number; parseability: number };
  sections: string[];
  skills: string[];
  warnings: string[];
  recommendations: string[];
  extractedText: string;
  scoringVersion: string;
}

const SECTION_PATTERNS: Record<string, RegExp> = {
  Summary: /\b(summary|objective|profile)\b/i,
  Skills: /\b(technical skills|skills|technologies|tech stack)\b/i,
  Education: /\b(education|academic background|qualification)\b/i,
  Projects: /\b(projects|personal projects|academic projects)\b/i,
  Experience: /\b(experience|internship|employment|work history)\b/i,
  Certifications: /\b(certifications|certificates|courses)\b/i,
};

const SKILLS = [
  "JavaScript", "TypeScript", "Python", "Java", "C++", "SQL", "PostgreSQL", "MySQL",
  "MongoDB", "React", "Next.js", "Node.js", "Express", "REST API", "Prisma", "Git",
  "Docker", "Kubernetes", "AWS", "Azure", "GCP", "Linux", "HTML", "CSS", "Tailwind CSS",
  "Machine Learning", "Deep Learning", "NLP", "TensorFlow", "PyTorch", "Pandas", "NumPy",
  "Power BI", "Tableau", "Excel", "ETL", "Data Engineering", "Data Warehousing", "Airflow",
  "Spark", "Hadoop", "CI/CD", "Jest", "Playwright", "Figma", "Agile", "OOP", "Data Structures",
];

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function hasSkill(text: string, skill: string): boolean {
  const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-zA-Z0-9+#.])${escaped}($|[^a-zA-Z0-9+#.])`, "i").test(text);
}

export async function extractPdfText(fileUrl: string): Promise<string> {
  const match = /^data:application\/pdf;base64,([A-Za-z0-9+/=\r\n]+)$/.exec(fileUrl);
  if (!match) throw new Error("The stored resume is not a supported PDF data URL. Please upload the PDF again.");
  const buffer = Buffer.from(match[1].replace(/\s/g, ""), "base64");
  if (!buffer.length || buffer.length > 5 * 1024 * 1024) throw new Error("Resume file is empty or exceeds the 5 MB limit.");
  if (buffer.subarray(0, 5).toString() !== "%PDF-") throw new Error("The uploaded file does not appear to be a valid PDF.");
  const parsed = await pdfParse(buffer);
  const text = String(parsed.text ?? "").replace(/\u0000/g, " ").replace(/[\t ]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (countWords(text) < 40) throw new Error("Very little selectable text was found. This may be a scanned PDF; OCR support is not enabled yet.");
  return text;
}

export function analyzeResumeText(text: string): ResumeAtsAnalysis {
  const normalized = text.replace(/\r/g, "\n").replace(/[\t ]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  const wordCount = countWords(normalized);
  const sections = Object.entries(SECTION_PATTERNS).filter(([, pattern]) => pattern.test(normalized)).map(([name]) => name);
  const skills = SKILLS.filter((skill) => hasSkill(normalized, skill));
  const projectEvidence = /\b(project|developed|built|implemented|designed|deployed|created)\b/i.test(normalized);
  const experienceEvidence = /\b(experience|internship|worked|responsible for|contributed)\b/i.test(normalized);
  const sectionCompleteness = Math.round((sections.length / Object.keys(SECTION_PATTERNS).length) * 100);
  const skillsCoverage = Math.round(Math.min(100, (skills.length / 8) * 100));
  const evidence = Math.round((Number(projectEvidence) + Number(experienceEvidence)) / 2 * 100);
  const parseability = Math.round(Math.min(100, (wordCount / 250) * 100));
  const breakdown = { sectionCompleteness, skillsCoverage, evidence, parseability };
  const score = Math.round(sectionCompleteness * 0.25 + skillsCoverage * 0.25 + evidence * 0.25 + parseability * 0.25);
  const warnings: string[] = [];
  if (wordCount < 150) warnings.push("The extracted resume is short; verify that all pages were parsed.");
  if (!sections.includes("Skills")) warnings.push("No clear Skills section was detected.");
  if (!sections.includes("Projects") && !sections.includes("Experience")) warnings.push("No Projects or Experience section was detected.");
  if (!skills.length) warnings.push("No recognized technical skills were detected. Add skills or review extraction.");
  const recommendations: string[] = [];
  if (!sections.includes("Skills")) recommendations.push("Add a clearly labelled Skills or Technical Skills section.");
  if (!sections.includes("Projects")) recommendations.push("Include 2–3 relevant projects with your role, technologies, and measurable outcomes.");
  if (!sections.includes("Experience")) recommendations.push("Add internship, work, or relevant practical experience where applicable.");
  if (skills.length < 5) recommendations.push("Make your relevant technical skills explicit and use consistent names for technologies.");
  if (!/\b(email|@)\b/i.test(normalized) && !/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/.test(normalized)) recommendations.push("Check that your contact email is present and readable.");
  return { score, breakdown, sections, skills, warnings, recommendations, extractedText: normalized, scoringVersion: "rules-v1" };
}

export function matchResumeToJob(resumeText: string, jobDescription: string) {
  const jdSkills = SKILLS.filter((skill) => hasSkill(jobDescription, skill));
  const matchedSkills = jdSkills.filter((skill) => hasSkill(resumeText, skill));
  const missingSkills = jdSkills.filter((skill) => !hasSkill(resumeText, skill));
  const score = jdSkills.length ? Math.round((matchedSkills.length / jdSkills.length) * 100) : 0;
  return { score, matchedSkills, missingSkills, requirementsDetected: jdSkills.length, method: "skill-overlap-v1", warning: jdSkills.length ? null : "No supported skills were detected in this job description; match score was not calculated." };
}
