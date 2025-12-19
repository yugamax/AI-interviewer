"use client";

import React, { useEffect, useRef, useState } from "react";
import { auth, db } from "../../lib/firebase";
import {
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from "firebase/auth";
import {
  doc,
  getDoc,
  collection,
  query,
  limit,
  getDocs,
} from "firebase/firestore";

const BACKEND_WS_BASE = process.env.NEXT_PUBLIC_BACKEND_WS_BASE;

export default function AIChatPage() {
  const [user, setUser] = useState<any>(null);
  const [status, setStatus] = useState("");
  const [logs, setLogs] = useState<string[]>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [interviewId, setInterviewId] = useState("");
  const [result, setResult] = useState<any>(null);
  const [showInterview, setShowInterview] = useState(false);
  const [messages, setMessages] = useState<Array<{role: string; text: string;}>>([]);
  const [questionText, setQuestionText] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [faceCount, setFaceCount] = useState<number | null>(null);
  const [faceDetectionSupported, setFaceDetectionSupported] = useState<boolean | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<BlobPart[]>([]);
  const lastTtsEndedAtRef = useRef<number | null>(null);
  const recordingStartedAtRef = useRef<number | null>(null);
  const currentQuestionIndexRef = useRef<number>(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const faceDetectorRef = useRef<any>(null);
  const faceIntervalRef = useRef<number | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      if (u) pushLog(`[auth] Logged in: ${u.email || u.uid}`);
      else pushLog("[auth] Logged out");
    });
    return () => unsub();
  }, []);

  function pushLog(msg: string) {
    setLogs((s) => [...s, msg]);
  }

  async function signIn() {
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
    } catch (err: any) {
      pushLog("[auth] Login error: " + (err.message || err));
    }
  }

  async function signOutUser() {
    try {
      await signOut(auth);
      if (wsRef.current) wsRef.current.close();
      setResult(null);
    } catch (err: any) {
      pushLog("[auth] Logout error: " + (err.message || err));
    }
  }

  async function interviewIdExists(id: string) {
    try {
      // Debug: log current auth state to help diagnose permission issues
      try {
        pushLog('[debug] Current user uid: ' + (auth.currentUser ? auth.currentUser.uid : 'null'));
        if (auth.currentUser) {
          const token = await auth.currentUser.getIdToken();
          pushLog('[debug] Current idToken length: ' + String(token ? token.length : '0'));
        }
      } catch (e) {
        pushLog('[debug] Error fetching idToken: ' + String(e));
      }
      const docRef = doc(db, "interviews", id);
      const snap = await getDoc(docRef);
      if (snap.exists()) return true;
      const q = query(collection(db, "interviews", id, "questions"), limit(1));
      const qs = await getDocs(q);
      return qs.size > 0;
    } catch (err) {
      console.error('interviewIdExists error:', err);
      pushLog('[error] interviewIdExists: ' + String((err as any).message || err));
      return false;
    }
  }

  async function startInterview() {
    if (!auth.currentUser) {
      alert("You must be logged in to start the interview.");
      return;
    }
    const id = interviewId.trim();
    if (!id) {
      alert("Please enter a valid Interview ID to start.");
      return;
    }
    setStatus("Checking interview...");
    const exists = await interviewIdExists(id);
    if (!exists) {
      alert("Interview ID not found in database. Please check and try again.");
      setStatus("");
      return;
    }
    setResult(null);
    setShowInterview(true);
    setStatus("Requesting camera permission...");
    const cameraOk = await startCamera();
    if (!cameraOk) {
      alert("Camera permission required to start the interview.");
      setStatus("");
      setShowInterview(false);
      return;
    }
    setStatus("Camera ready. Connecting...");
    const idToken = await auth.currentUser!.getIdToken(true);
    const params = new URLSearchParams({ idToken, interviewId: id });
    const url = `${BACKEND_WS_BASE}/groqspeaks?${params.toString()}`;
    pushLog("User Connecting to " + url);
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;

    ws.onopen = () => {
      pushLog("User WebSocket open");
      setStatus("Connected. Wait for the first question, then record your answer.");
      setWsConnected(true);
    };

    ws.onmessage = (ev) => {
      try {
        // handle binary audio frames directly
        if (typeof ev.data !== "string" && ev.data instanceof ArrayBuffer) {
          const arr = new Uint8Array(ev.data as ArrayBuffer);
          // try to play raw audio blob (server may send raw wav/ogg frames)
          const blob = new Blob([arr], { type: "audio/wav" });
          pushLog("[server] Received binary audio frame (" + arr.byteLength + " bytes)");
          playBlobAudio(blob);
          return;
        }

        const payload = JSON.parse(ev.data as string);
        if (typeof payload.questionIndex === "number") {
          currentQuestionIndexRef.current = payload.questionIndex;
        }
        if (payload.type === "transcript" && typeof payload.transcript === "string") {
          setTranscript(payload.transcript);
          setMessages((m) => [...m, { role: "user-transcript", text: payload.transcript }]);
          return;
        }
        if (payload.type === "final_score") {
          setResult(payload);
          setStatus("Interview finished. Review your score above.");
          return;
        }
        if (payload.text) {
          pushLog("[AI Interviewer] " + payload.text);
          setQuestionText(payload.text);
          setMessages((m) => [...m, { role: "ai", text: payload.text }]);
        }
        if (payload.raw) {
          pushLog("[server.raw] " + JSON.stringify(payload.raw).slice(0, 200));
        }
        if (payload.audio_base64) playBase64Audio(payload.audio_base64);
      } catch (e) {
        pushLog("[server] " + String((ev as any).data));
      }
    };

    ws.onerror = (err) => {
      console.error("WebSocket error:", err);
      try { pushLog("User WebSocket error: " + (err && (err as any).message ? (err as any).message : JSON.stringify(err))); } catch { pushLog("User WebSocket error"); }
    };

    ws.onclose = (ev) => {
      pushLog(`User WebSocket closed (code=${ev.code}, reason=${ev.reason || 'n/a'})`);
      setWsConnected(false);
      // stop camera when socket closes
      try { stopCamera(); } catch(e) {}
    };
  }

  async function toggleRecording() {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      alert("WebSocket not connected yet.");
      return;
    }
    if (isAudioPlaying) {
      alert("AI is still speaking. Please wait before recording.");
      return;
    }

    if (!isRecording) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mr = new MediaRecorder(stream);
        mediaRecorderRef.current = mr;
        audioChunksRef.current = [];
        mr.ondataavailable = (e) => {
          if (e.data.size > 0) audioChunksRef.current.push(e.data);
        };
        mr.onstop = async () => {
          const blob = new Blob(audioChunksRef.current, { type: "audio/webm" });
          // send metrics placeholder (client may choose to compute metrics)
          try {
            const metricsPayload = {
              type: "metrics",
              interviewId: interviewId,
              questionIndex: currentQuestionIndexRef.current,
              metrics: {},
            };
            ws.send(JSON.stringify(metricsPayload));
            await new Promise((r) => setTimeout(r, 50));
          } catch (e) {
            console.error(e);
          }
          const ab = await blob.arrayBuffer();
          ws.send(ab);
          pushLog("User Sent audio answer (" + ab.byteLength + " bytes)");
          setStatus("Answer sent. Wait for the next question.");
        };
        mr.start();
        recordingStartedAtRef.current = performance.now();
        setIsRecording(true);
        setStatus("Recording... speak your answer, then click again to send.");
      } catch (err: any) {
        console.error(err);
        pushLog("User Mic access error: " + (err.message || err));
      }
    } else {
      mediaRecorderRef.current?.stop();
      setIsRecording(false);
      setStatus("Sending answer...");
    }
  }

  function playBase64Audio(base64Data: string) {
    const audioBytes = Uint8Array.from(atob(base64Data), (c) => c.charCodeAt(0));
    const blob = new Blob([audioBytes], { type: "audio/wav" });
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    setIsAudioPlaying(true);
    audio.onended = () => {
      setIsAudioPlaying(false);
      setStatus("AI finished speaking. Ready to record your answer.");
      lastTtsEndedAtRef.current = performance.now();
    };
    audio.play().catch((err) => {
      console.error(err);
      pushLog("User Audio playback error: " + (err.message || err));
      setIsAudioPlaying(false);
    });
  }

  function playBlobAudio(blob: Blob) {
    try {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      setIsAudioPlaying(true);
      audio.onended = () => {
        setIsAudioPlaying(false);
        setStatus("AI finished speaking. Ready to record your answer.");
        lastTtsEndedAtRef.current = performance.now();
        URL.revokeObjectURL(url);
      };
      audio.play().catch((err) => {
        console.error("playBlobAudio error:", err);
        pushLog("User Audio playback error: " + (err && (err as any).message ? (err as any).message : String(err)));
        setIsAudioPlaying(false);
        URL.revokeObjectURL(url);
      });
    } catch (e) {
      console.error(e);
    }
  }

  // auto-scroll messages when new messages arrive
  useEffect(() => {
    try {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    } catch (e) {}
  }, [messages]);

  // ---------- Camera + Face Detection ----------
  async function startCamera(): Promise<boolean> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }

      if ((window as any).FaceDetector) {
        try {
          faceDetectorRef.current = new (window as any).FaceDetector();
          setFaceDetectionSupported(true);
          faceIntervalRef.current = window.setInterval(async () => {
            if (!videoRef.current || !faceDetectorRef.current) return;
            try {
              const faces = await faceDetectorRef.current.detect(videoRef.current);
              setFaceCount(faces.length);
              // draw to canvas for a lightweight overlay
              if (canvasRef.current) {
                const ctx = canvasRef.current.getContext("2d");
                canvasRef.current.width = videoRef.current.videoWidth;
                canvasRef.current.height = videoRef.current.videoHeight;
                ctx && ctx.drawImage(videoRef.current, 0, 0);
                if (ctx) {
                  ctx.strokeStyle = "#22c55e";
                  ctx.lineWidth = 2;
                  faces.forEach((f: any) => {
                    const { width, height, top, left } = f.boundingBox || {};
                    if (width && height) ctx.strokeRect(left, top, width, height);
                  });
                }
              }
            } catch (e) {
              // detection error
            }
            }, 5000);
        } catch (e) {
          setFaceDetectionSupported(false);
        }
      } else {
        setFaceDetectionSupported(false);
      }
      return true;
    } catch (err) {
      pushLog("Camera access error: " + String(err));
      setFaceDetectionSupported(false);
      return false;
    }
  }

  function stopCamera() {
    try {
      if (faceIntervalRef.current) {
        clearInterval(faceIntervalRef.current);
        faceIntervalRef.current = null;
      }
      if (videoRef.current && videoRef.current.srcObject) {
        const tracks = (videoRef.current.srcObject as MediaStream).getTracks();
        tracks.forEach((t) => t.stop());
        videoRef.current.srcObject = null;
      }
      setFaceCount(null);
    } catch (e) {
      // ignore
    }
  }

  // stop camera when ws closes or on unmount
  useEffect(() => {
    return () => {
      stopCamera();
      if (wsRef.current) wsRef.current.close();
    };
  }, []);

  return (
    <div>
      <style dangerouslySetInnerHTML={{ __html: `
        /* minimal adaptation of original styles scoped to #aichat-root */
        #aichat-root { font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #e5e7eb; }
        .card { background: linear-gradient(145deg, #0d0d23 0%, #16112b 100%); border-radius: 24px; padding: 24px; max-width: 760px; width: 100%; box-shadow: 0 25px 50px rgba(88,28,135,0.3); border:1px solid rgba(139,92,246,0.2); }
        h1 { margin:0 0 8px 0; font-size: 2rem; font-weight:700; }
        .subtitle { color:#9ca3af; margin-bottom:24px }
        .row { display:flex; gap:12px; flex-wrap:wrap; align-items:center }
        button{ padding:10px 18px; border-radius:12px; border:none; cursor:pointer }
        .outline { background: rgba(139,92,246,0.1); color:#c4b5fd; border:1px solid rgba(139,92,246,0.3) }
        .primary { background: linear-gradient(135deg,#7c3aed,#6d28d9); color:white }
        .text-input { flex:1 1 180px; min-width:180px; padding:10px 12px; border-radius:10px; border:1px solid rgba(139,92,246,0.4); background: rgba(255,255,255,0.04); color:#e5e7eb }
        #log { margin-top:12px; background: rgba(5,5,20,0.6); border-radius:16px; padding:14px; min-height:240px; overflow:auto }
        .log-line { padding:8px 12px; margin:4px 0; }
        .server { color:#6ee7b7; background: rgba(16,185,129,0.06); }
        .client { color:#7dd3fc; background: rgba(14,165,233,0.06); }
        .system { color:#fbbf24; }
        .chip { display:inline-flex; align-items:center; gap:8px; padding:6px 14px; border-radius:10px; background:rgba(139,92,246,0.1) }
        .result-card { margin-top:8px; padding:16px; border-radius:14px; background: rgba(16,22,40,0.8); display: ${result ? "block" : "none"}; }
      ` }} />

      <div id="aichat-root" className="card">
        <h1>AI Interviewer</h1>
        <div className="subtitle">Login with Firebase, then start your voice-based interview.</div>

        {!showInterview ? (
          <>
            <div className="row">
              {!user ? (
                <button className="outline" onClick={signIn}>Sign in with Google</button>
              ) : (
                <>
                  <button className="outline" onClick={signOutUser}>Logout</button>
                  <div className="badge">Logged in as: {user.email || user.uid}</div>
                </>
              )}
            </div>

            <div className="row" style={{ marginTop: 12 }}>
              <input className="text-input" placeholder="Enter Interview ID" value={interviewId} onChange={(e)=>setInterviewId(e.target.value)} />
              <button className="primary" onClick={startInterview} disabled={!user}>Start Interview</button>
            </div>

            <div className="row" style={{ marginTop: 12 }}>
              <span id="status">{status}</span>
            </div>

            <div id="log">
              {logs.map((l, i) => (
                <div key={i} className={`log-line ${l.startsWith('[AI Interviewer]')? 'server' : l.startsWith('User') ? 'client' : 'system'}`}>
                  {l}
                </div>
              ))}
            </div>
          </>
        ) : (
          // Interview layout: left = camera, right = chat/messages + controls stacked
          <div style={{ display: 'grid', gridTemplateColumns: '360px 1fr', gap: 16 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ position: 'relative', borderRadius: 12, overflow: 'hidden', border: '1px solid rgba(139,92,246,0.15)' }}>
                <video ref={videoRef} style={{ width: '100%', height: 'auto', display: 'block', background: '#000' }} muted playsInline />
                <canvas ref={canvasRef} style={{ position: 'absolute', top: 0, left: 0, pointerEvents: 'none', width: '100%', height: '100%' }} />
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <div className="chip">Faces: {faceCount === null ? '—' : faceCount}</div>
                <div className="chip">FaceDetect: {faceDetectionSupported === null ? 'checking' : faceDetectionSupported ? 'available' : 'unavailable'}</div>
                <div style={{ marginLeft: 'auto' }}>
                  <button className="outline" onClick={() => { stopCamera(); setShowInterview(false); if (wsRef.current) wsRef.current.close(); }}>End Interview</button>
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ padding: 12, borderRadius: 12, background: 'rgba(255,255,255,0.02)', minHeight: 140 }}>
                <div style={{ fontWeight: 700, marginBottom: 6 }}>Question</div>
                <div style={{ color: '#d1d5db' }}>{questionText || 'Waiting for the AI to send the first question...'}</div>
              </div>

              <div style={{ flex: 1, overflow: 'auto', borderRadius: 12, padding: 8, background: 'rgba(5,5,20,0.6)' }}>
                {messages.map((m, i) => (
                  <div key={i} style={{ marginBottom: 8 }}>
                    <div style={{ fontSize: 12, color: '#9ca3af' }}>{m.role}</div>
                    <div style={{ padding: 8, borderRadius: 8, background: m.role.startsWith('ai') ? 'rgba(34,197,94,0.06)' : 'rgba(14,165,233,0.06)' }}>{m.text}</div>
                  </div>
                ))}
                <div ref={messagesEndRef} />
              </div>

              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button className="outline" onClick={toggleRecording} disabled={!wsConnected || !user}>{isRecording ? 'Stop & Send Answer' : 'Start Recording Answer'}</button>
                <div style={{ marginLeft: 'auto' }}>
                  <span className="chip">WS: {wsConnected ? 'connected' : 'disconnected'}</span>
                  <span className="chip" style={{ marginLeft: 8 }}>Audio: {isAudioPlaying ? 'playing' : 'idle'}</span>
                </div>
              </div>

              <div className="result-card">
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 10 }}>
                  <div style={{ fontSize: '0.95rem', color: '#c4b5fd', textTransform: 'uppercase' }}>Final Score</div>
                  <div style={{ fontSize: '1.8rem', fontWeight:700, color:'#22c55e' }}>{result ? `${result.score}/100` : '--'}</div>
                </div>
                <div style={{ color:'#9ca3af', fontSize: '0.85rem', marginBottom:8 }}>Attempt #{result?.attempt_count || 1}</div>
                <p style={{ color:'#e5e7eb', lineHeight:1.5 }}>{result?.justification}</p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
