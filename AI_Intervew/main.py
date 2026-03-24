import datetime
import json
import shutil
import uuid
from pathlib import Path
from typing import Dict, Any, List

import requests
import whisper
from fastapi import FastAPI, UploadFile, File, Form, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from gtts import gTTS
from pydantic import BaseModel

# -------------------------
# Paths & Directories
# -------------------------

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
MEDIA_DIR = BASE_DIR / "media"
AVATAR_AUDIO_DIR = MEDIA_DIR / "avatar"
ANSWER_AUDIO_DIR = MEDIA_DIR / "answers"
FULL_VIDEO_DIR = MEDIA_DIR / "full_videos"
INTERVIEW_JSON_DIR = BASE_DIR / "interview_data"

for d in [
    STATIC_DIR,
    MEDIA_DIR,
    AVATAR_AUDIO_DIR,
    ANSWER_AUDIO_DIR,
    FULL_VIDEO_DIR,
    INTERVIEW_JSON_DIR,
]:
    d.mkdir(parents=True, exist_ok=True)

# -------------------------
# App & Mounts
# -------------------------

app = FastAPI(title="AI Interview Backend")

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
app.mount("/media", StaticFiles(directory=str(MEDIA_DIR)), name="media")


@app.get("/", response_class=FileResponse)
def root():
    """Serve the frontend."""
    return FileResponse(STATIC_DIR / "index.html")


# -------------------------
# External services config
# -------------------------

# Ollama configuration
OLLAMA_URL = "http://localhost:11434/api/generate"  # default Ollama endpoint
OLLAMA_MODEL = "llama3"  # change to your local Ollama model name

# Whisper (local, open-source) model
# Requires: pip install openai-whisper and ffmpeg installed
print("Loading Whisper model ...")
whisper_model = whisper.load_model("base")
print("Whisper model loaded.")

# -------------------------
# In-memory store (replace with DB later)
# -------------------------

INTERVIEWS: Dict[str, Dict[str, Any]] = {}
TOTAL_QUESTIONS = 5

FALLBACK_QUESTIONS = [
    "Tell me about yourself.",
    "Why are you interested in this position?",
    "Describe a challenging problem you solved recently.",
    "Tell me about a time you worked in a team.",
    "What are your strengths and areas for improvement?",
]

# -------------------------
# Pydantic models
# -------------------------


class StartInterviewRequest(BaseModel):
    candidate_name: str | None = None
    role: str | None = None


class EndInterviewRequest(BaseModel):
    interview_id: str
    reason: str | None = None


class AutoRejectRequest(BaseModel):
    interview_id: str
    reason: str | None = None


# -------------------------
# Helper functions
# -------------------------


def generate_next_question(interview: Dict[str, Any]) -> str:
    """
    Generate next interview question using Ollama (LLaMA model).
    Falls back to static questions if Ollama is unavailable.
    """
    idx = len(interview["qa"]) + 1
    role = interview.get("role") or "software engineer"

    # Build short history for context
    history_lines: List[str] = []
    for qa in interview["qa"]:
        if qa.get("answer_transcript"):
            history_lines.append(
                f"Q{qa['index']}: {qa['question']}\nA{qa['index']}: {qa['answer_transcript']}"
            )
    history_text = "\n\n".join(history_lines) if history_lines else "No previous questions."

    prompt = (
        f"You are a professional job interviewer for a {role} position.\n\n"
        f"Conversation so far:\n{history_text}\n\n"
        f"Now ask the next concise interview question number {idx}. "
        f"Only output the question sentence, nothing else."
    )

    try:
        resp = requests.post(
            OLLAMA_URL,
            json={
                "model": OLLAMA_MODEL,
                "prompt": prompt,
                "stream": False,
            },
            timeout=60,
        )
        resp.raise_for_status()
        data = resp.json()
        question = (data.get("response") or "").strip()
        if not question:
            raise ValueError("Empty response from Ollama")
        return question
    except Exception as e:
        print("Ollama error, using fallback question:", e)
        if 0 <= (idx - 1) < len(FALLBACK_QUESTIONS):
            return FALLBACK_QUESTIONS[idx - 1]
        return "What relevant experience would you like to highlight for this role?"


def synthesize_question_audio(interview_id: str, index: int, text: str) -> Path:
    """
    Generate TTS audio file for a question and return its path.
    """
    filename = f"{interview_id}_q{index}.mp3"
    out_path = AVATAR_AUDIO_DIR / filename
    tts = gTTS(text)
    tts.save(str(out_path))
    return out_path


def transcribe_answer_audio(
    interview_id: str, index: int, upload: UploadFile
) -> tuple[Path, str]:
    """
    Save uploaded answer audio and run Whisper transcription on it.
    Returns (path, transcript).
    """
    ext = Path(upload.filename or "").suffix or ".webm"
    filename = f"{interview_id}_a{index}{ext}"
    out_path = ANSWER_AUDIO_DIR / filename

    with out_path.open("wb") as f:
        shutil.copyfileobj(upload.file, f)

    # Whisper transcription
    print(f"Whisper: transcribing {out_path} ...")
    result = whisper_model.transcribe(str(out_path))
    transcript = (result.get("text") or "").strip()
    print(f"Whisper transcript (q{index}): {transcript[:80]}...")
    return out_path, transcript


def save_interview_json(interview: Dict[str, Any]) -> None:
    """
    Persist interview to JSON file on disk.
    """
    out_path = INTERVIEW_JSON_DIR / f"{interview['id']}.json"
    data = json.loads(json.dumps(interview))
    with out_path.open("w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print(f"Saved interview JSON to {out_path}")


# -------------------------
# Routes
# -------------------------


@app.post("/start-interview")
def start_interview(req: StartInterviewRequest):
    """Start a new interview session."""
    interview_id = str(uuid.uuid4())
    timestamp = datetime.datetime.utcnow().isoformat()

    interview = {
        "id": interview_id,
        "created_at": timestamp,
        "finished_at": None,
        "status": "in_progress",  # in_progress | completed | rejected | ended_by_user
        "role": req.role or "software engineer",
        "candidate_name": req.candidate_name,
        "current_question_index": 1,
        "total_questions": TOTAL_QUESTIONS,
        "qa": [],  # list of {index, question, question_audio_path, answer_audio_path, answer_transcript}
        "end_reason": None,
        "full_video_path": None,
    }
    INTERVIEWS[interview_id] = interview

    # Generate first question
    question = generate_next_question(interview)
    q_audio_path = synthesize_question_audio(interview_id, 1, question)

    interview["qa"].append(
        {
            "index": 1,
            "question": question,
            "question_audio_path": str(q_audio_path),
            "answer_audio_path": None,
            "answer_transcript": None,
        }
    )

    save_interview_json(interview)

    avatar_audio_url = f"/media/{q_audio_path.relative_to(MEDIA_DIR).as_posix()}"

    return {
        "interview_id": interview_id,
        "next_question": question,
        "interview_status": "in_progress",
        "rejection_flag": False,
        "avatar_audio_url": avatar_audio_url,
        "current_index": 1,
        "total_questions": TOTAL_QUESTIONS,
    }


@app.post("/submit-answer")
async def submit_answer(
    interview_id: str = Form(...),
    answer_audio: UploadFile = File(...),
):
    """
    Receive one answer's audio, transcribe with Whisper, then:
    - Append to interview history.
    - Generate next question with LLaMA (if any).
    - Or mark interview as completed / rejected.
    """
    interview = INTERVIEWS.get(interview_id)
    if not interview:
        raise HTTPException(status_code=404, detail="Interview not found")

    if interview["status"] != "in_progress":
        return {
            "interview_id": interview_id,
            "interview_status": interview["status"],
            "rejection_flag": interview["status"] == "rejected",
        }

    current_index = interview["current_question_index"]

    qa_list: List[Dict[str, Any]] = interview["qa"]
    current_qa = next((qa for qa in qa_list if qa["index"] == current_index), None)
    if not current_qa:
        raise HTTPException(status_code=400, detail="Internal QA state mismatch")

    # Save & transcribe audio with Whisper
    audio_path, transcript = transcribe_answer_audio(
        interview_id, current_index, answer_audio
    )
    current_qa["answer_audio_path"] = str(audio_path)
    current_qa["answer_transcript"] = transcript

    # Example early rejection logic: if user explicitly says "quit"
    rejection_flag = False
    rejection_reason = None
    if "quit" in (transcript or "").lower():
        rejection_flag = True
        rejection_reason = "Candidate chose to quit the interview."
        interview["status"] = "rejected"
        interview["finished_at"] = datetime.datetime.utcnow().isoformat()
        interview["end_reason"] = rejection_reason
        save_interview_json(interview)
        return {
            "interview_id": interview_id,
            "interview_status": "rejected",
            "rejection_flag": True,
            "rejection_reason": rejection_reason,
        }

    # If we've reached the number of questions, mark completed
    if current_index >= interview["total_questions"]:
        interview["status"] = "completed"
        interview["finished_at"] = datetime.datetime.utcnow().isoformat()
        save_interview_json(interview)
        return {
            "interview_id": interview_id,
            "interview_status": "completed",
            "rejection_flag": False,
            "completion_message": "Thank you. The interview is complete.",
        }

    # Otherwise, generate next question
    interview["current_question_index"] += 1
    next_index = interview["current_question_index"]

    next_question = generate_next_question(interview)
    q_audio_path = synthesize_question_audio(interview_id, next_index, next_question)

    qa_list.append(
        {
            "index": next_index,
            "question": next_question,
            "question_audio_path": str(q_audio_path),
            "answer_audio_path": None,
            "answer_transcript": None,
        }
    )

    save_interview_json(interview)

    avatar_audio_url = f"/media/{q_audio_path.relative_to(MEDIA_DIR).as_posix()}"

    return {
        "interview_id": interview_id,
        "next_question": next_question,
        "interview_status": "in_progress",
        "rejection_flag": False,
        "avatar_audio_url": avatar_audio_url,
        "current_index": next_index,
        "total_questions": interview["total_questions"],
    }


@app.post("/end-interview")
def end_interview(req: EndInterviewRequest):
    """
    Gracefully end an interview early (user ended).
    No audio upload here; just mark status and save JSON.
    """
    interview = INTERVIEWS.get(req.interview_id)
    if not interview:
        raise HTTPException(status_code=404, detail="Interview not found")

    if interview["status"] == "in_progress":
        interview["status"] = "ended_by_user"
        interview["end_reason"] = req.reason or "user_ended"

    if not interview.get("finished_at"):
        interview["finished_at"] = datetime.datetime.utcnow().isoformat()

    save_interview_json(interview)

    return {
        "interview_id": req.interview_id,
        "interview_status": interview["status"],
        "rejection_flag": interview["status"] == "rejected",
    }


@app.post("/upload-full-video")
async def upload_full_video(
    interview_id: str = Form(...),
    video_file: UploadFile = File(...),
):
    """
    Receive the full interview video (webcam + audio) and save it.
    """
    interview = INTERVIEWS.get(interview_id)
    if not interview:
        raise HTTPException(status_code=404, detail="Interview not found")

    ext = Path(video_file.filename or "").suffix or ".webm"
    filename = f"{interview_id}_full{ext}"
    out_path = FULL_VIDEO_DIR / filename

    with out_path.open("wb") as f:
        shutil.copyfileobj(video_file.file, f)

    interview["full_video_path"] = str(out_path)
    save_interview_json(interview)

    video_url = f"/media/{out_path.relative_to(MEDIA_DIR).as_posix()}"
    return {"ok": True, "video_url": video_url}


@app.post("/auto-reject")
def auto_reject(req: AutoRejectRequest):
    """
    Automatically reject interview (e.g. user switched tabs).
    """
    interview = INTERVIEWS.get(req.interview_id)
    if not interview:
        raise HTTPException(status_code=404, detail="Interview not found")

    if interview["status"] in ("completed", "rejected"):
        # Already finished
        return {
            "interview_id": interview["id"],
            "interview_status": interview["status"],
            "rejection_flag": interview["status"] == "rejected",
            "rejection_reason": interview.get("end_reason"),
        }

    interview["status"] = "rejected"
    interview["end_reason"] = req.reason or "tab_switch"
    interview["finished_at"] = datetime.datetime.utcnow().isoformat()
    save_interview_json(interview)

    return {
        "interview_id": interview["id"],
        "interview_status": "rejected",
        "rejection_flag": True,
        "rejection_reason": interview["end_reason"],
    }