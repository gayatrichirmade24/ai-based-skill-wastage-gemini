"""Transparent, resume-aware mock interview endpoints.

Questions are selected locally so the module works without an external AI key.  The
structure is intentionally compatible with replacing the question/evaluation helpers
with an LLM provider later.
"""
from datetime import datetime, timezone
from uuid import uuid4

from fastapi import APIRouter, HTTPException

from ai_logic import JOB_ROLES, extract_skills
from database import interview_collection
from gemini_service import GeminiError, generate_json, is_configured
from models import InterviewAnswerRequest, InterviewFinishRequest, InterviewStartRequest

router = APIRouter(prefix="/interviews")

ROLE_QUESTIONS = {
    "Frontend Developer": [
        "Tell me about a user interface you built. What problem did it solve and how did you measure success?",
        "How would you improve the performance of a React page that feels slow?",
        "Describe how you make an accessible, responsive component.",
    ],
    "Backend Developer": [
        "Walk me through the design of an API you have built, including validation and error handling.",
        "How would you investigate a slow database-backed endpoint?",
        "Describe a trade-off you made when designing data storage for a project.",
    ],
    "Data Scientist": [
        "Describe a data project from problem definition through evaluation of the final model.",
        "How do you check data quality before training a model?",
        "How would you explain precision and recall to a non-technical stakeholder?",
    ],
    "default": [
        "Please introduce yourself and connect your experience to this role.",
        "Describe a challenging project. What was your approach and outcome?",
        "Tell me about a time you learned a new skill to solve a problem.",
    ],
}


def question_set(role: str, skills: list[str], resume_text: str, job_description: str, count: int) -> list[str]:
    base = list(ROLE_QUESTIONS.get(role, ROLE_QUESTIONS["default"]))
    role_skills = JOB_ROLES.get(role, [])
    all_skills = sorted(set(skills) | set(extract_skills(resume_text)))
    relevant = [skill for skill in all_skills if skill.lower() in role_skills]
    if relevant:
        base.insert(1, f"Your resume mentions {relevant[0]}. Explain a project where you used it and the result.")
    if job_description.strip():
        requirement_skills = extract_skills(job_description)
        target = requirement_skills[0] if requirement_skills else "the responsibilities in the job description"
        base.insert(2, f"This job description highlights {target}. How does your experience prepare you for it?")
    base.append("What questions would you ask us about this role, team, or success measures?")
    return base[:max(3, min(count, 8))]


def gemini_questions(role: str, experience_level: str, skills: list[str], resume_text: str, job_description: str, count: int) -> list[str]:
    schema = {
        "type": "object", "properties": {"questions": {"type": "array", "items": {"type": "string"}, "minItems": count, "maxItems": count}},
        "required": ["questions"]
    }
    prompt = f"""You are an expert, fair mock interviewer. Create exactly {count} open-ended interview questions.
Target role: {role}
Experience level: {experience_level}
Candidate skills: {', '.join(skills) or 'Not provided'}
Resume text: {resume_text[:12000] or 'Not provided'}
Job description: {job_description[:12000] or 'Not provided'}
Ask role-specific questions based on the candidate's evidence. Include technical and behavioural questions. Do not ask discriminatory, medical, personal, or salary questions. Return only JSON matching the schema."""
    result = generate_json(prompt, schema)
    questions = [item.strip() for item in result.get("questions", []) if isinstance(item, str) and item.strip()]
    if len(questions) != count:
        raise GeminiError("Gemini returned an incomplete question set. Please try again.")
    return questions


def evaluate(answer: str, question: str) -> dict:
    words = [word.strip(".,!?;:()[]{}\"").lower() for word in answer.split() if word.strip()]
    word_count = len(words)
    lower = answer.lower()
    question_terms = {word.strip(".,!?;:").lower() for word in question.split() if len(word) > 4}
    relevance = min(100, round(35 + min(35, len(question_terms & set(words)) * 10) + min(30, word_count / 4)))
    structure = min(100, 35 + sum(token in lower for token in ["situation", "task", "action", "result", "because", "therefore"]) * 11)
    clarity = min(100, 35 + min(40, word_count / 3) + (10 if any(char in answer for char in ".,!?") else 0))
    technical = min(100, 30 + sum(token in lower for token in ["api", "database", "model", "test", "metric", "algorithm", "performance", "security", "react", "python", "sql"]) * 12)
    scores = {"relevance": relevance, "structure": round(structure), "clarity": round(clarity), "technical_depth": round(technical)}
    overall = round(sum(scores.values()) / len(scores))
    tips = []
    if word_count < 45:
        tips.append("Add more detail: state the context, your specific action, and the outcome.")
    if structure < 60:
        tips.append("Use a STAR structure: Situation, Task, Action, Result.")
    if technical < 55:
        tips.append("Name the tools, decisions, trade-offs, or metrics that support your answer.")
    if not tips:
        tips.append("Strong answer. Make it even more memorable with one measurable result.")
    return {"scores": scores, "overall": overall, "tips": tips[:2], "word_count": word_count}


def follow_up_question(question: str, answer: str) -> str:
    """Generate a focused interviewer counter-question without requiring an API key."""
    lower = answer.lower()
    if any(token in lower for token in ["performance", "slow", "optimiz", "latency"]):
        return "You mentioned performance. Which metric did you track, and what trade-off did you make while improving it?"
    if any(token in lower for token in ["team", "stakeholder", "client", "manager"]):
        return "How did you communicate your approach to the team or stakeholder, and how did you handle disagreement?"
    if any(token in lower for token in ["problem", "challenge", "issue", "bug", "error"]):
        return "What was the most difficult part of that problem, and what would you do differently next time?"
    return "Can you give one specific example, including your individual contribution and a measurable outcome?"


def gemini_follow_up(question: str, answer: str, role: str) -> str:
    schema = {"type": "object", "properties": {"question": {"type": "string"}}, "required": ["question"]}
    prompt = f"""Act as a {role} interviewer. Write one concise, challenging but supportive follow-up question.
    Original question: {question}
    Candidate answer: {answer}
    Probe a missing detail, technical decision, trade-off, impact, or reasoning. Do not repeat the original question. Return only JSON."""
    result = generate_json(prompt, schema)
    follow_up = result.get("question", "").strip()
    if not follow_up:
        raise GeminiError("Gemini did not generate a follow-up question.")
    return follow_up


def gemini_evaluate(question: str, answer: str, role: str) -> dict:
    schema = {
        "type": "object",
        "properties": {
            "scores": {"type": "object", "properties": {key: {"type": "integer", "minimum": 0, "maximum": 100} for key in ["relevance", "structure", "clarity", "technical_depth"]}, "required": ["relevance", "structure", "clarity", "technical_depth"]},
            "tips": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 2},
        }, "required": ["scores", "tips"]
    }
    prompt = f"""Evaluate this mock-interview answer for a {role} role. Be constructive and evidence-based.
Question: {question}
Answer: {answer}
Score relevance, structure, clarity, and technical_depth from 0-100. Give one or two practical improvement tips. Do not infer personality, emotion, age, gender, ethnicity, disability, or other sensitive traits. Return only JSON."""
    result = generate_json(prompt, schema)
    scores = result["scores"]
    return {"scores": scores, "overall": round(sum(scores.values()) / 4), "tips": result["tips"], "word_count": len(answer.split())}


@router.post("/start")
def start_interview(data: InterviewStartRequest):
    try:
        ai_enabled = is_configured()
        questions = gemini_questions(data.role, data.experience_level, data.skills, data.resume_text, data.job_description, data.question_count) if ai_enabled else question_set(data.role, data.skills, data.resume_text, data.job_description, data.question_count)
    except GeminiError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    interview = {
        "_id": str(uuid4()), "firebase_uid": data.firebase_uid, "role": data.role,
        "experience_level": data.experience_level, "skills": data.skills,
        "resume_text": data.resume_text, "job_description": data.job_description,
        "questions": questions, "question_types": ["main"] * len(questions),
        "counter_questions_remaining": 2, "ai_enabled": ai_enabled, "answers": [], "current_index": 0,
        "status": "in_progress", "created_at": datetime.now(timezone.utc),
    }
    inserted = interview_collection.insert_one(interview)
    return {"interview_id": str(inserted.inserted_id), "question": questions[0], "total_questions": len(questions) + 2, "ai_mode": "Gemini" if ai_enabled else "Local fallback (add GEMINI_API_KEY to enable Gemini)"}


@router.post("/{interview_id}/answer")
def submit_answer(interview_id: str, data: InterviewAnswerRequest):
    interview = interview_collection.find_one({"_id": interview_id})
    if not interview or interview.get("status") != "in_progress":
        raise HTTPException(status_code=404, detail="Active interview not found.")
    index = interview["current_index"]
    try:
        feedback = gemini_evaluate(interview["questions"][index], data.answer.strip(), interview["role"]) if interview.get("ai_enabled") else evaluate(data.answer.strip(), interview["questions"][index])
    except GeminiError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    question_type = interview.get("question_types", ["main"] * len(interview["questions"]))[index]
    interview["answers"].append({"question": interview["questions"][index], "answer": data.answer.strip(), "feedback": feedback, "type": question_type})
    interview["current_index"] += 1
    if question_type == "main" and interview.get("counter_questions_remaining", 0) > 0:
        next_index = interview["current_index"]
        try:
            counter = gemini_follow_up(interview["questions"][index], data.answer.strip(), interview["role"]) if interview.get("ai_enabled") else follow_up_question(interview["questions"][index], data.answer.strip())
        except GeminiError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        interview["questions"].insert(next_index, counter)
        interview["question_types"].insert(next_index, "counter")
        interview["counter_questions_remaining"] -= 1
    finished = interview["current_index"] >= len(interview["questions"])
    if finished:
        interview["status"] = "ready_to_finish"
    interview_collection.replace_one({"_id": interview_id}, interview)
    return {"feedback": feedback, "is_complete": finished, "next_question": None if finished else interview["questions"][interview["current_index"]], "total_questions": len(interview["questions"])}


@router.post("/{interview_id}/finish")
def finish_interview(interview_id: str, data: InterviewFinishRequest):
    interview = interview_collection.find_one({"_id": interview_id})
    if not interview or interview.get("firebase_uid") != data.firebase_uid:
        raise HTTPException(status_code=404, detail="Interview not found.")
    answers = interview.get("answers", [])
    if not answers:
        raise HTTPException(status_code=400, detail="Submit at least one answer before finishing.")
    dimensions = ["relevance", "structure", "clarity", "technical_depth"]
    scores = {key: round(sum(item["feedback"]["scores"][key] for item in answers) / len(answers)) for key in dimensions}
    overall = round(sum(scores.values()) / len(scores))
    strengths = [key.replace("_", " ").title() for key, value in scores.items() if value >= 65]
    improvements = [key.replace("_", " ").title() for key, value in scores.items() if value < 65]
    report = {"overall_score": overall, "scores": scores, "strengths": strengths or ["Interview participation"], "improvement_areas": improvements or ["Continue practising concise examples"], "answered": len(answers), "role": interview["role"], "answers": answers}
    interview["status"] = "completed"; interview["report"] = report; interview["completed_at"] = datetime.now(timezone.utc)
    interview_collection.replace_one({"_id": interview_id}, interview)
    return report


@router.get("/history/{firebase_uid}")
def interview_history(firebase_uid: str):
    items = interview_collection.find_many({"firebase_uid": firebase_uid}, sort=[("created_at", -1)], limit=20)
    completed = [item.get("report") | {"interview_id": str(item.get("_id")), "completed_at": item.get("completed_at")} for item in items if item.get("status") == "completed" and item.get("report")]
    return {"interviews": completed}
