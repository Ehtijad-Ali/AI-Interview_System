// app.js – AI Interview UI (FastAPI backend, Ollama + Whisper + TTS + full video)

window.addEventListener("DOMContentLoaded", () => {
  // Screens
  const landingScreen = document.getElementById("landingScreen");
  const interviewScreen = document.getElementById("interviewScreen");

  // Landing
  const startInterviewBtn = document.getElementById("startInterviewBtn");
  const permissionMessage = document.getElementById("permissionMessage");

  // Interview elements
  const userVideo = document.getElementById("userVideo");
  const recordingIndicator = document.getElementById("recordingIndicator");
  const answerStatus = document.getElementById("answerStatus");

  const avatarWrapper = document.getElementById("avatarWrapper");
  const avatarAudio = document.getElementById("avatarAudio");
  const aiSpeechStatus = document.getElementById("aiSpeechStatus");
  const currentQuestionText = document.getElementById("currentQuestionText");

  const questionCounter = document.getElementById("questionCounter");
  const questionTimer = document.getElementById("questionTimer");
  const progressFill = document.getElementById("progressFill");

  const finishAnswerBtn = document.getElementById("finishAnswerBtn");
  const endInterviewBtn = document.getElementById("endInterviewBtn");

  const errorBanner = document.getElementById("errorBanner");
  const errorText = document.getElementById("errorText");
  const retryButton = document.getElementById("retryButton");

  const rejectionBanner = document.getElementById("rejectionBanner");
  const rejectionTitle = document.getElementById("rejectionTitle");
  const rejectionReason = document.getElementById("rejectionReason");

  const yearSpan = document.getElementById("year");
  if (yearSpan) yearSpan.textContent = new Date().getFullYear().toString();

  // State: media
  let mediaStream = null;
  let audioStream = null;

  // Per-answer audio recorder (for Whisper)
  let mediaRecorder = null;
  let currentChunks = [];
  let isRecordingAnswer = false;

  // Full interview video recorder (webcam + audio)
  let fullVideoRecorder = null;
  let fullVideoChunks = [];
  let fullVideoStopped = false;

  // Interview state
  let interviewId = null;
  let interviewActive = false;
  let currentQuestionIndex = 0;
  let totalQuestions = 0;

  let questionTimerInterval = null;
  let questionStartTime = null;

  let lastRecoverableAction = null;
  let autoRejectedForTab = false;

  // --- UI helpers ---

  function showLandingScreen() {
    landingScreen.classList.remove("hidden");
    interviewScreen.classList.add("hidden");
  }

  function showInterviewScreen() {
    landingScreen.classList.add("hidden");
    interviewScreen.classList.remove("hidden");
  }

  function setPermissionMessage(msg, isError = false) {
    permissionMessage.textContent = msg || "";
    permissionMessage.style.color = isError ? "#b91c1c" : "#6b7280";
  }

  function setAnswerStatus(msg) {
    answerStatus.textContent = msg;
  }

  function setAISpeechStatus(msg) {
    aiSpeechStatus.textContent = msg;
  }

  function setQuestion(text) {
    currentQuestionText.textContent = text || "Waiting for next question…";
  }

  function showError(message, retryAction) {
    errorText.textContent = message || "An unknown error occurred.";
    errorBanner.classList.remove("hidden");

    if (typeof retryAction === "function") {
      lastRecoverableAction = retryAction;
      retryButton.classList.remove("hidden");
    } else {
      lastRecoverableAction = null;
      retryButton.classList.add("hidden");
    }
  }

  function clearError() {
    errorBanner.classList.add("hidden");
    lastRecoverableAction = null;
  }

  function showRecordingIndicator(show) {
    if (!recordingIndicator) return;
    if (show) recordingIndicator.classList.remove("hidden");
    else recordingIndicator.classList.add("hidden");
  }

  function disableInteraction() {
    finishAnswerBtn.disabled = true;
    endInterviewBtn.disabled = true;
  }

  function enableInteraction() {
    finishAnswerBtn.disabled = false;
    endInterviewBtn.disabled = false;
  }

  function showRejection(message, title) {
    if (title) rejectionTitle.textContent = title;
    rejectionReason.textContent =
      message ||
      "The AI interviewer has chosen to end this interview session early.";
    rejectionBanner.classList.remove("hidden");
  }

  function setAvatarSpeaking(state) {
    if (!avatarWrapper) return;
    if (state) avatarWrapper.classList.add("speaking");
    else avatarWrapper.classList.remove("speaking");
  }

  function updateProgress(index, total) {
    if (!index || !total) return;
    currentQuestionIndex = index;
    totalQuestions = total;
    if (questionCounter) {
      questionCounter.textContent = `Question ${index} of ${total}`;
    }
    if (progressFill) {
      const answered = Math.max(0, index - 1);
      const pct = Math.min(100, Math.round((answered / total) * 100));
      progressFill.style.width = `${pct}%`;
    }
  }

  function startQuestionTimer() {
    clearQuestionTimer();
    questionStartTime = Date.now();
    questionTimerInterval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - questionStartTime) / 1000);
      const mm = String(Math.floor(elapsed / 60)).padStart(2, "0");
      const ss = String(elapsed % 60).padStart(2, "0");
      if (questionTimer) {
        questionTimer.textContent = `${mm}:${ss}`;
      }
    }, 1000);
  }

  function clearQuestionTimer() {
    if (questionTimerInterval) {
      clearInterval(questionTimerInterval);
      questionTimerInterval = null;
    }
    if (questionTimer) {
      questionTimer.textContent = "00:00";
    }
  }

  // --- Media setup ---

  function ensureMediaAPISupported() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(
        "Your browser does not support camera/microphone access. Use latest Chrome, Edge, or Firefox."
      );
    }
    if (typeof MediaRecorder === "undefined") {
      throw new Error(
        "Your browser does not support media recording (MediaRecorder API). Use latest Chrome, Edge, or Firefox."
      );
    }
  }

  async function setupMedia() {
    ensureMediaAPISupported();

    try {
      setPermissionMessage("Requesting access to camera and microphone...");
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });

      mediaStream = stream;
      userVideo.srcObject = stream;

      // Audio-only stream for per-answer recording
      audioStream = new MediaStream(stream.getAudioTracks());
      initAnswerRecorder(audioStream);

      setPermissionMessage(
        "Camera and microphone enabled. Starting your interview..."
      );
    } catch (err) {
      console.error("getUserMedia error:", err);
      let msg =
        "Unable to access camera/microphone. Please check your browser settings.";
      if (err && err.name === "NotAllowedError") {
        msg =
          "Permission denied. Please allow camera and microphone access in your browser and try again.";
      } else if (err && err.name === "NotFoundError") {
        msg =
          "No camera or microphone found. Please connect a device and try again.";
      }

      setPermissionMessage(msg, true);
      showError(msg, () => {
        clearError();
        handleStartInterview();
      });

      throw err;
    }
  }

  function initAnswerRecorder(stream) {
    currentChunks = [];
    let options = { mimeType: "audio/webm" };
    let recorder;

    try {
      recorder = new MediaRecorder(stream, options);
    } catch (e) {
      recorder = new MediaRecorder(stream);
    }

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        currentChunks.push(event.data);
      }
    };

    recorder.onerror = (event) => {
      console.error("MediaRecorder error:", event.error);
      showError(
        "A recording error occurred. The interview will be stopped.",
        null
      );
      interviewActive = false;
      stopAnswerRecording(true);
    };

    mediaRecorder = recorder;
  }

  function initFullVideoRecorder(stream) {
    fullVideoChunks = [];
    let options = { mimeType: "video/webm;codecs=vp8,opus" };
    let recorder;
    try {
      recorder = new MediaRecorder(stream, options);
    } catch (e) {
      recorder = new MediaRecorder(stream);
    }

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        fullVideoChunks.push(event.data);
      }
    };

    recorder.onerror = (event) => {
      console.error("Full video recorder error:", event.error);
    };

    recorder.onstop = () => {
      const blob =
        fullVideoChunks.length > 0
          ? new Blob(fullVideoChunks, { type: "video/webm" })
          : null;
      if (!blob || !interviewId) return;
      uploadFullVideo(blob).catch((err) => {
        console.error("Upload full video failed:", err);
      });
    };

    fullVideoRecorder = recorder;
  }

  function startFullVideoRecording() {
    if (!mediaStream) {
      console.warn("No mediaStream available for full video recording.");
      return;
    }
    if (!fullVideoRecorder) {
      initFullVideoRecorder(mediaStream);
    }
    if (fullVideoRecorder.state !== "recording") {
      fullVideoChunks = [];
      fullVideoStopped = false;
      try {
        fullVideoRecorder.start(1000);
      } catch (e) {
        console.error("Failed to start full video recording:", e);
      }
    }
  }

  function stopFullVideoRecording() {
    if (fullVideoStopped) return;
    fullVideoStopped = true;
    if (fullVideoRecorder && fullVideoRecorder.state === "recording") {
      try {
        fullVideoRecorder.stop();
      } catch (e) {
        console.error("Error stopping full video recorder:", e);
      }
    }
  }

  function startAnswerRecording() {
    if (!mediaRecorder || mediaRecorder.state === "recording") return;
    currentChunks = [];
    isRecordingAnswer = true;
    showRecordingIndicator(true);
    setAnswerStatus("Recording your answer. Click 'Finish Answer' when done.");
    mediaRecorder.start(500);
    startQuestionTimer();
  }

  function stopAnswerRecording(skipUpload = false) {
    if (!mediaRecorder) return;

    if (mediaRecorder.state === "recording") {
      const chunksCopy = currentChunks.slice();
      mediaRecorder.onstop = () => {
        showRecordingIndicator(false);
        isRecordingAnswer = false;
        clearQuestionTimer();
        if (!skipUpload) {
          const blob = new Blob(chunksCopy, { type: "audio/webm" });
          submitAnswerWithBlob(blob);
        }
      };
      mediaRecorder.stop();
    } else {
      showRecordingIndicator(false);
      isRecordingAnswer = false;
      clearQuestionTimer();
      if (!skipUpload) {
        submitAnswerWithBlob(null);
      }
    }
  }

  // --- API helpers ---

  async function postJSON(url, payload) {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload || {}),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `Request failed (${res.status}): ${text || res.statusText}`
      );
    }

    const data = await res.json().catch(() => ({}));
    return data;
  }

  async function startInterviewSession() {
    setAnswerStatus("Contacting AI interviewer...");
    clearError();

    const payload = {
      candidate_name: null,
      role: null,
    };

    const data = await postJSON("/start-interview", payload);
    interviewActive = true;
    interviewId = data.interview_id;

    // Start full video recording for the whole session
    startFullVideoRecording();

    await handleInterviewResponse(data);
  }

  async function submitAnswerWithBlob(blob) {
    if (!interviewId) {
      showError("Missing interview session. Please restart.", null);
      return;
    }

    clearError();
    setAnswerStatus("Uploading and analyzing your answer...");
    disableInteraction();

    const formData = new FormData();
    formData.append("interview_id", interviewId);
    if (blob) {
      const filename = `answer_q${currentQuestionIndex || 1}.webm`;
      formData.append("answer_audio", blob, filename);
    }

    try {
      const res = await fetch("/submit-answer", {
        method: "POST",
        body: formData,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(
          `submit-answer failed (${res.status}): ${text || res.statusText}`
        );
      }

      const data = await res.json();
      await handleInterviewResponse(data);
    } catch (err) {
      console.error("submit-answer error:", err);
      showError(
        "Network issue while submitting your answer. Click retry.",
        () => {
          clearError();
          submitAnswerWithBlob(blob);
        }
      );
      enableInteraction();
    }
  }

  async function endInterviewOnServer(reason) {
    if (!interviewId) return;
    try {
      const data = await postJSON("/end-interview", {
        interview_id: interviewId,
        reason: reason || "user_ended",
      });
      await handleInterviewResponse(data);
    } catch (err) {
      console.error("end-interview error:", err);
      showError(
        "Failed to end interview on server. You may close the tab.",
        null
      );
    }
  }

  async function autoRejectOnServer() {
    if (!interviewId) return;
    try {
      const data = await postJSON("/auto-reject", {
        interview_id: interviewId,
        reason: "User left the interview tab",
      });
      await handleInterviewResponse(data);
    } catch (err) {
      console.error("auto-reject error:", err);
      showError(
        "We could not notify the server about the tab switch. Data may be incomplete.",
        null
      );
    }
  }

  async function uploadFullVideo(blob) {
    if (!interviewId || !blob) return;
    const formData = new FormData();
    formData.append("interview_id", interviewId);
    formData.append("video_file", blob, "interview_full.webm");

    try {
      const res = await fetch("/upload-full-video", {
        method: "POST",
        body: formData,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(
          `upload-full-video failed (${res.status}): ${
            text || res.statusText
          }`
        );
      }
      await res.json();
    } catch (err) {
      console.error("Error uploading full video:", err);
    }
  }

  // --- AI avatar audio ---

  async function playAvatarAudio(url) {
    if (!url) {
      setAISpeechStatus("Your turn to answer.");
      enableInteraction();
      startAnswerRecording();
      return;
    }

    disableInteraction();
    setAISpeechStatus("AI is speaking...");
    setAvatarSpeaking(true);
    avatarAudio.src = url;

    const tryPlay = async () => {
      try {
        await avatarAudio.play();
      } catch (err) {
        throw err;
      }
    };

    try {
      await tryPlay();
    } catch (err) {
      console.warn("Autoplay blocked, waiting for user gesture.", err);
      setAISpeechStatus("Tap here to play the AI question.");
      aiSpeechStatus.classList.add("clickable");

      const handleClickToPlay = async () => {
        aiSpeechStatus.classList.remove("clickable");
        aiSpeechStatus.removeEventListener("click", handleClickToPlay);
        try {
          await tryPlay();
        } catch (playErr) {
          console.error("Failed to play AI audio:", playErr);
          setAISpeechStatus(
            "Unable to play AI audio. Please check your sound settings."
          );
          setAvatarSpeaking(false);
          enableInteraction();
          startAnswerRecording();
        }
      };

      aiSpeechStatus.addEventListener("click", handleClickToPlay);
    }
  }

  avatarAudio.addEventListener("ended", () => {
    setAvatarSpeaking(false);
    setAISpeechStatus("Your turn to answer.");
    enableInteraction();
    startAnswerRecording();
  });

  avatarAudio.addEventListener("error", () => {
    console.error("Avatar audio error");
    setAvatarSpeaking(false);
    setAISpeechStatus(
      "Error playing AI audio. Please continue and answer verbally."
    );
    enableInteraction();
    startAnswerRecording();
  });

  // --- Interview response handler ---

  async function handleInterviewResponse(data) {
    if (!data) return;

    if (data.interview_id && !interviewId) {
      interviewId = data.interview_id;
    }

    // Rejection
    if (data.rejection_flag) {
      interviewActive = false;
      const reason =
        data.rejection_reason ||
        "The AI interviewer decided to end this interview early.";
      showRejection(reason, "Interview Rejected");
      setAnswerStatus("Interview ended by AI.");
      disableInteraction();
      stopFullVideoRecording();
      return;
    }

    if (
      typeof data.current_index === "number" &&
      typeof data.total_questions === "number"
    ) {
      updateProgress(data.current_index, data.total_questions);
    }

    if (data.next_question) {
      setQuestion(data.next_question);
    }

    if (data.interview_status === "completed") {
      interviewActive = false;
      showRejection(
        data.completion_message || "Thank you. Your interview is complete.",
        "Interview Completed"
      );
      setAnswerStatus("Interview completed.");
      disableInteraction();
      stopFullVideoRecording();
      return;
    }

    if (data.interview_status === "ended_by_user") {
      interviewActive = false;
      showRejection(
        "You ended the interview early. Your previous answers have been saved.",
        "Interview Ended"
      );
      setAnswerStatus("Interview ended.");
      disableInteraction();
      stopFullVideoRecording();
      return;
    }

    // Normal in-progress flow: play new AI question audio
    if (data.avatar_audio_url) {
      await playAvatarAudio(data.avatar_audio_url);
    } else if (data.next_question) {
      setAISpeechStatus("Your turn to answer.");
      enableInteraction();
      startAnswerRecording();
    } else {
      setAISpeechStatus("Awaiting next instructions from AI...");
    }
  }

  // --- Auto reject on tab switch ---

  function autoRejectForTabSwitch() {
    if (!interviewActive || !interviewId || autoRejectedForTab) return;
    autoRejectedForTab = true;
    interviewActive = false;

    setAnswerStatus(
      "Interview cancelled because you navigated away from the interview tab."
    );
    showRejection(
      "You moved away from the interview tab. For integrity reasons, the interview was automatically rejected.",
      "Interview Rejected"
    );
    disableInteraction();

    // Stop recording current answer (do not upload this partial answer)
    stopAnswerRecording(true);
    // Stop full session video and upload it
    stopFullVideoRecording();

    // Inform backend
    autoRejectOnServer();
  }

  function handleVisibilityChange() {
    if (document.hidden) {
      autoRejectForTabSwitch();
    }
  }

  // --- Event handlers ---

  async function handleStartInterview() {
    clearError();
    startInterviewBtn.disabled = true;
    setPermissionMessage("");

    try {
      await setupMedia();
      showInterviewScreen();
      await startInterviewSession();
    } catch (err) {
      console.error("Failed to start interview:", err);
      startInterviewBtn.disabled = false;
    }
  }

  function handleFinishAnswerClick() {
    if (!interviewActive) return;
    finishAnswerBtn.disabled = true;
    stopAnswerRecording(false);
  }

  function handleEndInterviewClick() {
    if (!interviewActive) {
      stopFullVideoRecording();
      endInterviewOnServer("user_ended");
      return;
    }

    const confirmed = window.confirm(
      "Are you sure you want to end the interview now?"
    );
    if (!confirmed) return;

    interviewActive = false;
    setAnswerStatus("Ending interview...");
    disableInteraction();

    // Stop recording without uploading the current partial answer
    if (isRecordingAnswer) {
      stopAnswerRecording(true);
    }
    stopFullVideoRecording();
    endInterviewOnServer("user_ended");
  }

  function handleRetryClick() {
    clearError();
    if (typeof lastRecoverableAction === "function") {
      lastRecoverableAction();
    }
  }

  // Clean up media on unload
  window.addEventListener("beforeunload", () => {
    try {
      if (mediaStream) {
        mediaStream.getTracks().forEach((t) => t.stop());
      }
      if (mediaRecorder && mediaRecorder.state === "recording") {
        mediaRecorder.stop();
      }
      stopFullVideoRecording();
    } catch {
      // ignore
    }
  });

  // Wire up events
  startInterviewBtn.addEventListener("click", handleStartInterview);
  finishAnswerBtn.addEventListener("click", handleFinishAnswerClick);
  endInterviewBtn.addEventListener("click", handleEndInterviewClick);
  retryButton.addEventListener("click", handleRetryClick);
  document.addEventListener("visibilitychange", handleVisibilityChange);

  // Initial screen
  showLandingScreen();
});