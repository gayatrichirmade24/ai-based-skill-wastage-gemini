import { useMemo, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";

const API_BASE = "http://127.0.0.1:8000";
const ROLES = ["Frontend Developer", "Backend Developer", "Data Scientist", "ML Engineer", "Data Analyst", "DevOps Engineer", "Cloud Engineer", "NLP Engineer"];
const levels = ["Entry level", "Intermediate", "Experienced"];

function profileSkills() {
  try { return (JSON.parse(localStorage.getItem("userProfile") || "{}").skills || "").split(",").map((skill) => skill.trim()).filter(Boolean); }
  catch { return []; }
}

function ScoreCard({ label, value }) {
  return <div style={{ background: "#f8faff", border: "1px solid #dbeafe", borderRadius: 12, padding: 14 }}><p style={S.caption}>{label}</p><strong style={{ fontSize: "1.3rem", color: "#1d4ed8" }}>{value}%</strong></div>;
}

export default function MockInterview() {
  const { user } = useAuth();
  const skills = useMemo(profileSkills, []);
  const answerRef = useRef(null);
  const recognitionRef = useRef(null);
  const voiceAnswerStartRef = useRef("");
  const keepListeningRef = useRef(false);
  const [role, setRole] = useState(ROLES[0]);
  const [level, setLevel] = useState(levels[0]);
  const [count, setCount] = useState(5);
  const [resumeFile, setResumeFile] = useState(null);
  const [jobDescription, setJobDescription] = useState("");
  const [session, setSession] = useState(null);
  const [answer, setAnswer] = useState("");
  const [feedback, setFeedback] = useState(null);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [listening, setListening] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState("");

  const requestJson = async (url, options) => {
    try {
      const response = await fetch(url, options);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "The server could not complete this request.");
      return data;
    } catch (err) {
      if (err instanceof TypeError && /fetch/i.test(err.message)) {
        throw new Error("Cannot connect to the backend at http://127.0.0.1:8000. Start it with: cd backend; python -m uvicorn main:app --reload");
      }
      throw err;
    }
  };

  const start = async () => {
    setLoading(true); setError(""); setReport(null); setFeedback(null);
    try {
      let resumeText = "";
      if (resumeFile) {
        const formData = new FormData();
        formData.append("firebase_uid", user?.uid || "demo-user");
        formData.append("file", resumeFile);
        const upload = await requestJson(`${API_BASE}/upload-resume`, { method: "POST", body: formData });
        resumeText = upload.extracted_text || "";
      }
      const data = await requestJson(`${API_BASE}/interviews/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ firebase_uid: user?.uid || "demo-user", role, experience_level: level, skills, question_count: count, resume_text: resumeText, job_description: jobDescription }) });
      setSession({ ...data, index: 1 }); setAnswer("");
    } catch (err) { setError(err.message || "Could not start the mock interview."); }
    finally { setLoading(false); }
  };

  const submit = async () => {
    if (!answer.trim() || !session) return;
    setLoading(true); setError("");
    try {
      const data = await requestJson(`${API_BASE}/interviews/${session.interview_id}/answer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answer }) });
      setFeedback(data.feedback); setAnswer("");
      if (data.is_complete) setSession((old) => ({ ...old, question: null, complete: true, total_questions: data.total_questions }));
      else setSession((old) => ({ ...old, question: data.next_question, index: old.index + 1, total_questions: data.total_questions }));
    } catch (err) { setError(err.message || "Could not submit answer."); }
    finally { setLoading(false); answerRef.current?.focus(); }
  };

  const finish = async () => {
    setLoading(true); setError("");
    try {
      const data = await requestJson(`${API_BASE}/interviews/${session.interview_id}/finish`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ firebase_uid: user?.uid || "demo-user" }) });
      setReport(data); setSession(null); setFeedback(null);
    } catch (err) { setError(err.message || "Could not create report."); }
    finally { setLoading(false); }
  };

  const dictate = async () => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) { setError("Voice recognition is not available in this browser. Open the app in Google Chrome or Microsoft Edge."); return; }
    if (!navigator.mediaDevices?.getUserMedia) { setError("This browser cannot request microphone access. Use Google Chrome or Microsoft Edge."); return; }

    setError(""); setVoiceStatus("Requesting microphone access...");
    try {
      // Ask for the microphone before starting recognition. This makes permission
      // failures explicit rather than reporting every case as a capture failure.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
    } catch (err) {
      const message = err?.name === "NotAllowedError"
        ? "Microphone permission is blocked. Click the lock icon next to the website address, allow Microphone, then try again."
        : err?.name === "NotFoundError"
          ? "No microphone was found. Connect or select a microphone in Windows Sound settings."
          : "Microphone access failed. Check Windows microphone privacy settings, then try again.";
      setVoiceStatus(""); setError(message); return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = "en-IN";
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onstart = () => {
      // Keep any manually typed text, but replace the live speech section on
      // every interim event. SpeechRecognition repeats previous results by design.
      voiceAnswerStartRef.current = answer.trim();
      setListening(true); setVoiceStatus("Listening - speak now...");
    };
    recognition.onresult = (event) => {
      const transcript = Array.from(event.results).map((result) => result[0].transcript).join(" ");
      setAnswer(`${voiceAnswerStartRef.current}${voiceAnswerStartRef.current && transcript ? " " : ""}${transcript}`.trim());
      setVoiceStatus(event.results[event.results.length - 1].isFinal ? "Speech captured. You can edit it before submitting." : "Listening - speak now...");
    };
    recognition.onerror = (event) => {
      const messages = {
        "not-allowed": "Microphone permission is blocked. Allow microphone access in the browser and try again.",
        "service-not-allowed": "Speech recognition is disabled by the browser. Use Chrome or Edge and allow microphone access.",
        "no-speech": "No speech was detected. Check your microphone and speak after the Listening message appears.",
        "audio-capture": "The microphone could not be accessed. Close other apps using the microphone and try again.",
        "network": "Voice recognition needs an internet connection in this browser. Check your connection and try again.",
        "aborted": "Voice input was stopped.",
      };
      if (event.error === "no-speech" && keepListeningRef.current) {
        setVoiceStatus("No speech heard yet - still listening...");
        return;
      }
      keepListeningRef.current = false;
      setListening(false); setVoiceStatus(""); setError(messages[event.error] || `Voice recognition error: ${event.error}. Please try again.`);
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      // Chrome may end recognition after a short pause even with continuous
      // recognition enabled. Restart until the candidate deliberately stops it.
      if (keepListeningRef.current) {
        setVoiceStatus("Listening - speak now...");
        window.setTimeout(() => { if (keepListeningRef.current) dictate(); }, 180);
      } else {
        setListening(false); setVoiceStatus("Speech capture stopped. You can edit your answer before submitting.");
      }
    };
    recognitionRef.current = recognition;
    keepListeningRef.current = true;
    try { recognition.start(); }
    catch { setVoiceStatus(""); setError("Voice input is already starting. Please wait a moment and try again."); }
  };

  const stopDictation = () => {
    keepListeningRef.current = false;
    recognitionRef.current?.stop();
    setListening(false);
    setVoiceStatus("Speech capture stopped. You can edit your answer before submitting.");
  };

  return <div style={S.page}>
    <div style={S.hero}><div style={S.wrap}><p style={{ ...S.caption, color: "rgba(255,255,255,.62)" }}>AI PRACTICE LAB</p><h1 style={S.heroTitle}>Practice interviews with <span style={{ color: "#fbbf24" }}>clear feedback.</span></h1><p style={S.heroText}>Role-aware questions, browser voice input, and transparent evaluation for technical depth, relevance, structure, and clarity.</p></div></div>
    <main style={{ ...S.wrap, padding: "30px 40px 70px" }}>
      {error && <div style={S.error}>{error}</div>}
      {!session && !report && <section style={S.card}><h2 style={S.heading}>Set up your mock interview</h2><p style={S.muted}>Add the job description and resume for questions tailored to the actual opening. No webcam or emotion scoring is used.</p><div style={S.grid}>
        <label style={S.label}>Target role<select value={role} onChange={(event) => setRole(event.target.value)} style={S.input}>{ROLES.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label style={S.label}>Experience level<select value={level} onChange={(event) => setLevel(event.target.value)} style={S.input}>{levels.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label style={S.label}>Questions<select value={count} onChange={(event) => setCount(Number(event.target.value))} style={S.input}>{[3, 5, 7].map((item) => <option key={item} value={item}>{item} questions</option>)}</select></label>
      </div><div style={S.contextGrid}><label style={S.label}>Resume (PDF, optional)<input type="file" accept="application/pdf,.pdf" onChange={(event) => { const file = event.target.files?.[0] || null; if (file && file.type !== "application/pdf") { setError("Please choose a PDF resume."); return; } setError(""); setResumeFile(file); }} style={S.fileInput} /><span style={S.fileHint}>{resumeFile ? resumeFile.name : "Choose a resume to personalise questions"}</span></label><label style={S.label}>Job description (optional)<textarea value={jobDescription} onChange={(event) => setJobDescription(event.target.value)} placeholder="Paste the role responsibilities, skills, and requirements here..." style={S.contextTextarea} /></label></div><div style={S.skillBox}><strong>Profile context:</strong> {skills.length ? skills.join(", ") : "No saved skills yet - role-based questions will be used."}</div><button onClick={start} disabled={loading} style={S.primary}>{loading ? "Preparing..." : "Start mock interview"}</button></section>}
      {session && <section style={S.interviewGrid}><div style={S.card}><p style={S.caption}>QUESTION {Math.min(session.index, session.total_questions)} OF {session.total_questions}</p><div style={S.progress}><div style={{ ...S.progressFill, width: `${((session.index - (session.complete ? 0 : 1)) / session.total_questions) * 100}%` }} /></div>{session.question ? <><h2 style={{ ...S.heading, marginTop: 24 }}>{session.question}</h2><textarea ref={answerRef} value={answer} onChange={(event) => setAnswer(event.target.value)} placeholder="Type your answer, or use voice input..." style={S.textarea} /><div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}><button onClick={dictate} disabled={listening || loading} style={S.secondary}>{listening ? "Listening..." : "Use voice input"}</button>{listening && <button onClick={stopDictation} style={S.stopButton}>Stop voice input</button>}<button onClick={submit} disabled={!answer.trim() || loading} style={S.primary}>{loading ? "Evaluating..." : "Submit answer"}</button></div>{voiceStatus && <p style={S.voiceStatus}>{voiceStatus}</p>}</> : <><h2 style={S.heading}>Interview questions complete.</h2><p style={S.muted}>Create your feedback report to review your performance and next practice areas.</p><button onClick={finish} disabled={loading} style={S.primary}>{loading ? "Creating report..." : "View performance report"}</button></>}</div>
        <aside style={S.card}><p style={S.aiBadge}>{session.ai_mode}</p><h3 style={S.heading}>How answers are reviewed</h3><p style={S.muted}>Each response is scored using a visible rubric:</p>{["Relevance to the question", "Clear and structured explanation", "Communication clarity", "Technical depth and examples"].map((item) => <p key={item} style={S.rubric}>{item}</p>)}<p style={{ ...S.muted, fontSize: ".76rem" }}>Tip: use Situation, Task, Action, Result and include one measurable outcome.</p></aside></section>}
      {feedback && <section style={{ ...S.card, marginTop: 20, borderColor: "#86efac" }}><p style={{ ...S.caption, color: "#15803d" }}>INSTANT FEEDBACK</p><h3 style={S.heading}>Answer score: {feedback.overall}%</h3><div style={S.scoreGrid}>{Object.entries(feedback.scores).map(([key, value]) => <ScoreCard key={key} label={key.replace("_", " ")} value={value} />)}</div><ul style={S.list}>{feedback.tips.map((tip) => <li key={tip}>{tip}</li>)}</ul></section>}
      {report && <section style={S.card}><p style={S.caption}>PERFORMANCE REPORT</p><h2 style={S.heading}>{report.role} interview: {report.overall_score}%</h2><p style={S.muted}>{report.answered} answers reviewed. Continue practising to make your hidden skills visible in interviews.</p><div style={S.scoreGrid}>{Object.entries(report.scores).map(([key, value]) => <ScoreCard key={key} label={key.replace("_", " ")} value={value} />)}</div><div style={S.reportGrid}><div><h3 style={S.heading}>Strengths</h3><ul style={S.list}>{report.strengths.map((item) => <li key={item}>{item}</li>)}</ul></div><div><h3 style={S.heading}>Focus next</h3><ul style={S.list}>{report.improvement_areas.map((item) => <li key={item}>{item}</li>)}</ul></div></div><button onClick={() => setReport(null)} style={S.primary}>Start another interview</button></section>}
    </main></div>;
}

const S = { page: { minHeight: "100vh", background: "#f1f5fb", fontFamily: "'Plus Jakarta Sans', sans-serif", color: "#0f172a" }, hero: { paddingTop: 64, background: "linear-gradient(135deg,#1a3a8f,#2563eb 58%,#2dd4bf)" }, wrap: { maxWidth: 1060, margin: "0 auto", padding: "42px 40px" }, heroTitle: { maxWidth: 680, margin: "8px 0", fontSize: "clamp(2rem,4vw,3rem)", lineHeight: 1.1, color: "#fff" }, heroText: { maxWidth: 700, margin: 0, color: "rgba(255,255,255,.76)", lineHeight: 1.65 }, card: { background: "#fff", border: "1px solid #e2e8f0", borderRadius: 18, padding: 28, boxShadow: "0 3px 16px rgba(15,23,42,.05)" }, heading: { margin: "0 0 10px", fontSize: "1.1rem" }, muted: { color: "#64748b", lineHeight: 1.6, fontSize: ".88rem" }, caption: { fontSize: ".7rem", fontWeight: 800, letterSpacing: ".11em", color: "#2563eb", margin: "0 0 8px", textTransform: "uppercase" }, aiBadge: { display: "inline-block", margin: "0 0 14px", padding: "6px 9px", borderRadius: 999, background: "#ecfdf5", color: "#047857", fontSize: ".72rem", fontWeight: 800 }, grid: { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(210px,1fr))", gap: 16, margin: "24px 0" }, contextGrid: { display: "grid", gridTemplateColumns: "minmax(230px,.85fr) minmax(300px,1.5fr)", gap: 16, marginBottom: 18 }, label: { display: "grid", gap: 7, color: "#334155", fontWeight: 700, fontSize: ".83rem" }, input: { padding: "11px 12px", border: "1px solid #cbd5e1", borderRadius: 9, background: "#fff", font: "inherit" }, fileInput: { padding: "10px", border: "1px dashed #93c5fd", borderRadius: 9, background: "#f8faff", font: "inherit" }, fileHint: { fontWeight: 500, color: "#64748b", fontSize: ".77rem" }, contextTextarea: { minHeight: 100, padding: 12, resize: "vertical", border: "1px solid #cbd5e1", borderRadius: 9, font: "inherit", lineHeight: 1.45 }, primary: { border: 0, borderRadius: 10, padding: "12px 19px", background: "linear-gradient(135deg,#2563eb,#3b82f6)", color: "#fff", fontWeight: 800, cursor: "pointer", fontFamily: "inherit" }, secondary: { border: "1px solid #2563eb", borderRadius: 10, padding: "11px 18px", background: "#fff", color: "#2563eb", fontWeight: 800, cursor: "pointer", fontFamily: "inherit" }, stopButton: { border: "1px solid #fecaca", borderRadius: 10, padding: "11px 18px", background: "#fff1f2", color: "#be123c", fontWeight: 800, cursor: "pointer", fontFamily: "inherit" }, skillBox: { background: "#eff6ff", borderRadius: 10, padding: 14, fontSize: ".83rem", lineHeight: 1.5, color: "#1e3a8a", marginBottom: 20 }, error: { marginBottom: 18, border: "1px solid #fecaca", background: "#fff1f2", color: "#be123c", borderRadius: 10, padding: 13, fontWeight: 700 }, voiceStatus: { margin: "12px 0 0", color: "#0369a1", fontSize: ".84rem", fontWeight: 700 }, interviewGrid: { display: "grid", gridTemplateColumns: "minmax(0,1.8fr) minmax(260px,.8fr)", gap: 20 }, textarea: { width: "100%", boxSizing: "border-box", minHeight: 180, resize: "vertical", margin: "18px 0", padding: 14, border: "1px solid #cbd5e1", borderRadius: 10, font: "inherit", lineHeight: 1.55 }, progress: { height: 7, background: "#dbeafe", borderRadius: 999, overflow: "hidden" }, progressFill: { height: "100%", background: "#2563eb", borderRadius: 999, transition: "width .3s" }, rubric: { borderBottom: "1px solid #f1f5f9", padding: "10px 0", color: "#334155", fontSize: ".84rem", fontWeight: 600 }, scoreGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 12, margin: "20px 0" }, list: { color: "#334155", lineHeight: 1.7, paddingLeft: 20 }, reportGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 24, marginBottom: 20 } };
