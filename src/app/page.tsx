

"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { db } from "@/lib/firebase";
import { collection, addDoc } from "firebase/firestore";

export default function Home() {
      // Track eye gaze start time
      const eyeGazeStartRef = useRef<{ direction: string; start: number } | null>(null);
    const [activityLog, setActivityLog] = useState<Array<{ reason: string; timestamp: number }>>([]);
    const [sessionId, setSessionId] = useState<string>("");
    const [sessionDocId, setSessionDocId] = useState<string>("");
    // Helper to get user events collection
    const getUserEventsCollection = () => {
      if (!user || !sessionDocId) return null;
      return collection(db, "users", user.uid, "sessions", sessionDocId, "suspicious_events");
    };
    // Cooldown for suspicious detection
    const cooldownRef = useRef<number>(0);
    const COOLDOWN_MS = 2000; // 2 seconds
  const [user, setUser] = useState<User | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [interviewStarted, setInterviewStarted] = useState(false);
  const [suspicious, setSuspicious] = useState<string>("");
  const [lastFaceTime, setLastFaceTime] = useState(Date.now());
  const lastReasonRef = useRef<string>("");
  const [cameraReady, setCameraReady] = useState(false);
  const [faceMeshReady, setFaceMeshReady] = useState(false);
  const cameraRef = useRef<any>(null);
  const faceMeshRef = useRef<any>(null);
  const lastScreenshotSentRef = useRef<number>(0);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (u) => {
      setUser(u);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (interviewStarted && videoRef.current) {
      navigator.mediaDevices.getUserMedia({ video: true })
        .then((stream) => {
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
          }
        })
        .catch(() => {
          setInterviewStarted(false);
        });
    }
    return () => {
      if (videoRef.current && videoRef.current.srcObject) {
        const tracks = (videoRef.current.srcObject as MediaStream).getTracks();
        tracks.forEach(track => track.stop());
      }
    };
  }, [interviewStarted]);

  // Load MediaPipe scripts when interview starts
  useEffect(() => {
    if (!interviewStarted) return;
    const cameraScript = document.createElement("script");
    cameraScript.src = "https://cdn.jsdelivr.net/npm/@mediapipe/camera_utils@0.3.1675466862/camera_utils.js";
    cameraScript.async = true;
    cameraScript.onload = () => setCameraReady(true);
    document.body.appendChild(cameraScript);

    const faceMeshScript = document.createElement("script");
    faceMeshScript.src = "https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4.1633559619/face_mesh.js";
    faceMeshScript.async = true;
    faceMeshScript.onload = () => setFaceMeshReady(true);
    document.body.appendChild(faceMeshScript);

    return () => {
      document.body.removeChild(cameraScript);
      document.body.removeChild(faceMeshScript);
      if (cameraRef.current) cameraRef.current.stop();
    };
  }, [interviewStarted]);

  // Detection logic
  useEffect(() => {
    if (!interviewStarted) return;
    if (faceMeshReady && cameraReady && videoRef.current && canvasRef.current) {
      // @ts-ignore
      faceMeshRef.current = new window.FaceMesh({
        locateFile: (file: string) => `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh/${file}`,
      });
      faceMeshRef.current.setOptions({
        maxNumFaces: 2,
        refineLandmarks: true,
        minDetectionConfidence: 0.7,
        minTrackingConfidence: 0.7,
      });

      faceMeshRef.current.onResults((results: any) => {
        const ctx = canvasRef.current?.getContext("2d");
        if (!ctx || !videoRef.current) return;
        ctx.save();
        ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        // Mirror the canvas drawing to match the mirrored video
        ctx.translate(ctx.canvas.width, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(videoRef.current, 0, 0, ctx.canvas.width, ctx.canvas.height);
        ctx.restore();

        let faceCount = results.multiFaceLandmarks.length;
        if (faceCount === 0) {
          if (
            Date.now() - lastFaceTime > 5000 &&
            lastReasonRef.current !== "No face detected for 5 seconds" &&
            Date.now() > cooldownRef.current
          ) {
            setSuspicious("No face detected for 5 seconds");
            lastReasonRef.current = "No face detected for 5 seconds";
            setActivityLog((prev) => [
              { reason: "No face detected for 5 seconds", timestamp: Date.now() },
              ...prev
            ]);
            (async () => {
              const col = getUserEventsCollection();
              if (col) {
                await addDoc(col, {
                  reason: "No face detected for 5 seconds",
                  timestamp: Date.now(),
                });
              }
            })();
            cooldownRef.current = Date.now() + COOLDOWN_MS;
          }
        } else {
          setLastFaceTime(Date.now());
          if (lastReasonRef.current === "No face detected for 5 seconds") {
            lastReasonRef.current = "";
          }
        }

        results.multiFaceLandmarks.forEach((landmarks: any, idx: number) => {
          // Draw rectangle bounding box (mirror x coordinates)
          const xs = landmarks.map((pt: any) => ctx.canvas.width - pt.x * ctx.canvas.width);
          const ys = landmarks.map((pt: any) => pt.y * ctx.canvas.height);
          const minX = Math.min(...xs), maxX = Math.max(...xs);
          const minY = Math.min(...ys), maxY = Math.max(...ys);
          ctx.strokeStyle = "#00FF00";
          ctx.lineWidth = 2;
          ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);

          // Draw eye points (mirror x coordinates)
          // Inner eye points (33, 263) - blue
          ctx.fillStyle = "#0000FF";
          [33, 263].forEach((i: number) => {
            const pt = landmarks[i];
            ctx.beginPath();
            ctx.arc(ctx.canvas.width - pt.x * ctx.canvas.width, pt.y * ctx.canvas.height, 3, 0, 2 * Math.PI);
            ctx.fill();
          });
          // Outer eye points (133, 362) - light blue
          ctx.fillStyle = "#7FDBFF";
          [133, 362].forEach((i: number) => {
            const pt = landmarks[i];
            ctx.beginPath();
            ctx.arc(ctx.canvas.width - pt.x * ctx.canvas.width, pt.y * ctx.canvas.height, 3, 0, 2 * Math.PI);
            ctx.fill();
          });
          // Draw small red point at iris center (mirror x coordinates)
          ctx.fillStyle = "#FF0000";
          [468, 473].forEach((i: number) => {
            const pt = landmarks[i];
            ctx.beginPath();
            ctx.arc(ctx.canvas.width - pt.x * ctx.canvas.width, pt.y * ctx.canvas.height, 2, 0, 2 * Math.PI);
            ctx.fill();
          });

          // Strict cooldown: skip detection if cooldown is active
          if (Date.now() < cooldownRef.current) return;

          // Improved gaze and head direction detection
          const nose = landmarks[1];
          const leftEye = landmarks[33];
          const rightEye = landmarks[263];
          const leftEyeOuter = landmarks[133];
          const rightEyeOuter = landmarks[362];
          const midX = (leftEye.x + rightEye.x) / 2;
          const forehead = landmarks[10];
          const chin = landmarks[152];
          // Simplest up/down detection: compare nose.y to fixed range
          let reason = "";
          if (nose.y < 0.35) reason = "Looking up";
          else if (nose.y > 0.65) reason = "Looking down";
          // Iris landmarks
          const leftIris = landmarks[468];
          const rightIris = landmarks[473];
          // Eye gaze left/right (iris movement, only if head is straight)
          let eyeGazeReason = "";
          if (Math.abs(nose.x - midX) < 0.03) {
            // Use only outer points for left/right gaze
            const leftDistOuter = Math.abs(leftIris.x - landmarks[133].x);
            if (leftDistOuter < 0.025) eyeGazeReason = "Looking left (eyes)";
            const rightDistOuter = Math.abs(rightIris.x - landmarks[362].x);
            if (!eyeGazeReason && rightDistOuter < 0.025) eyeGazeReason = "Looking right (eyes)";
          }
          // Only log eye gaze if held for more than 2 seconds
          if (eyeGazeReason === "Looking left (eyes)" || eyeGazeReason === "Looking right (eyes)") {
            if (
              eyeGazeStartRef.current &&
              eyeGazeStartRef.current.direction === eyeGazeReason
            ) {
              // Already tracking this gaze
              if (Date.now() - eyeGazeStartRef.current.start > 2000) {
                reason = eyeGazeReason;
              } else {
                reason = "";
              }
            } else {
              // Start tracking new gaze
              eyeGazeStartRef.current = { direction: eyeGazeReason, start: Date.now() };
              reason = "";
            }
          } else {
            // Not looking left/right, reset timer
            eyeGazeStartRef.current = null;
          }
          // Head turn left/right (nose position, only if eye detection did not trigger)
          if (!reason && nose.x < midX - 0.05) reason = "Head was turned right";
          else if (!reason && nose.x > midX + 0.05) reason = "Head was turned left";
          // Always log eye looking left/right as suspicious
          if (
            reason &&
            lastReasonRef.current !== reason
          ) {
            setSuspicious(reason);
            lastReasonRef.current = reason;
            setActivityLog((prev) => [
              { reason, timestamp: Date.now() },
              ...prev
            ]);
            (async () => {
              const col = getUserEventsCollection();
              if (col) {
                await addDoc(col, {
                  reason,
                  timestamp: Date.now(),
                });
              }
            })();
            cooldownRef.current = Date.now() + COOLDOWN_MS;
          } else if (!reason && lastReasonRef.current && lastReasonRef.current !== "No face detected for 5 seconds") {
            setSuspicious("");
            lastReasonRef.current = "";
          }
        });

        if (faceCount > 1 && Date.now() - lastScreenshotSentRef.current > 5000) {
          if (
            lastReasonRef.current !== "Multiple faces detected" &&
            Date.now() > cooldownRef.current
          ) {
            setSuspicious("Multiple faces detected");
            lastReasonRef.current = "Multiple faces detected";
            setActivityLog((prev) => [
              { reason: "Multiple faces detected", timestamp: Date.now() },
              ...prev
            ]);
            // Take screenshot
            const screenshot = canvasRef.current?.toDataURL();
            (async () => {
              const col = getUserEventsCollection();
              if (col) {
                await addDoc(col, {
                  reason: "Multiple faces detected",
                  screenshot,
                  timestamp: Date.now(),
                });
              }
            })();
            lastScreenshotSentRef.current = Date.now();
            cooldownRef.current = Date.now() + COOLDOWN_MS;
          }
        }
      });

      // @ts-ignore
      cameraRef.current = new window.Camera(videoRef.current, {
        onFrame: async () => {
          await faceMeshRef.current.send({ image: videoRef.current! });
        },
        width: 640,
        height: 480,
      });
      cameraRef.current.start();
    }
    return () => {
      if (cameraRef.current) cameraRef.current.stop();
    };
  }, [cameraReady, faceMeshReady, interviewStarted]);

  return (
    <div className="min-h-screen bg-[#181824] flex flex-col">
      {/* Header */}
      <header className="w-full bg-[#232336] shadow flex items-center justify-between px-8 py-4 border-b border-[#35354a]">
        <h1 className="text-2xl font-extrabold tracking-wide text-[#FFD3D5]">AI Interview Portal</h1>
        <div className="flex gap-4">
          {!user ? (
            <Link
              href="/login"
              className="px-5 py-2 rounded-full font-bold shadow transition-colors bg-[#540863] text-white border-2 border-white hover:bg-[#92487A]"
              style={{ letterSpacing: '0.5px' }}
            >
              Login
            </Link>
          ) : (
            <button
              onClick={async () => {
                const { signOut } = await import("firebase/auth");
                await signOut(auth);
                window.location.reload();
              }}
              className="px-5 py-2 rounded-full font-bold shadow transition-colors bg-[#92487A] text-white border-2 border-white hover:bg-[#540863]"
              style={{ letterSpacing: '0.5px' }}
            >
              Sign Out
            </button>
          )}
        </div>
      </header>
      {/* Main Content */}
      <main className="flex flex-col items-center justify-center flex-1 px-4 py-8">
        <div className="w-full max-w-5xl flex flex-col md:flex-row items-center justify-center gap-8">
          {/* Detection and activity log box */}
          {interviewStarted && (
            <div className="w-full md:w-[320px] min-h-[220px] bg-[#232336] border-2 border-[#540863] rounded-xl shadow-lg p-4 flex flex-col gap-2 mb-6 md:mb-0">
              <h3 className="text-lg font-bold mb-2 text-[#FFD3D5]">Suspicious Activity Log</h3>
              <div className="flex flex-col gap-2 overflow-y-auto scrollbar-thin scrollbar-thumb-[#540863] scrollbar-track-[#232336]" style={{ maxHeight: '260px' }}>
                {activityLog.length === 0 ? (
                  <div className="text-gray-400 text-center">No suspicious activity yet.</div>
                ) : (
                  activityLog.map((item, idx) => (
                    <div key={idx} className="p-2 bg-[#35354a] border border-[#92487A] rounded text-sm flex flex-col">
                      <span className="font-semibold text-[#FFD3D5]">{item.reason}</span>
                      <span className="text-xs text-gray-400">{new Date(item.timestamp).toLocaleTimeString()}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
          <div className="w-full flex flex-col items-center justify-center">
            {/* Suspicious message box above camera box, only when interview started */}
            {interviewStarted && (
              <div className="w-full max-w-md mx-auto mb-2">
                <div className="p-2 bg-[#92487A] text-[#FFD3D5] rounded text-center font-semibold shadow text-base">
                  {suspicious ? `Current: ${suspicious}` : "All good"}
                </div>
              </div>
            )}
            {interviewStarted && (
              <div className="relative flex justify-center w-full items-center">
                <div
                  className="rounded-xl overflow-hidden border-4 border-[#540863] shadow-lg bg-[#232336] mx-auto flex justify-center items-center"
                  style={{
                    width: '100%',
                    maxWidth: '700px',
                    aspectRatio: '16/9',
                    minWidth: '220px',
                    minHeight: '140px',
                    position: 'relative',
                  }}
                >
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    width={700}
                    height={394}
                    className="absolute top-0 left-0 w-full h-full object-cover"
                    style={{ borderRadius: '0.75rem', zIndex: 1, background: '#232336', transform: 'scaleX(-1)' }}
                  />
                  <canvas
                    ref={canvasRef}
                    width={700}
                    height={394}
                    className="absolute top-0 left-0 w-full h-full"
                    style={{ zIndex: 2, borderRadius: '0.75rem', background: '#232336' }}
                  />
                </div>
              </div>
            )}
            {/* Brief description above Start Interview button */}
            {!interviewStarted && (
              <div className="w-full max-w-lg mx-auto text-center mb-4">
                <h2 className="text-xl font-semibold text-[#FFD3D5] mb-2">Interview Monitoring</h2>
                <p className="text-[#FFD3D5] text-base mb-2">Start your interview session. Your camera will be monitored for suspicious activity such as head movement, gaze direction, and multiple faces. All flagged events will be logged for review.</p>
              </div>
            )}
            {interviewStarted ? (
              <button
                onClick={async () => {
                  setInterviewStarted(false);
                  // Mark session end in Firestore
                  if (user && sessionDocId) {
                    const sessionRef = (await import("firebase/firestore")).doc(db, "users", user.uid, "sessions", sessionDocId);
                    await (await import("firebase/firestore")).updateDoc(sessionRef, {
                      endTime: Date.now(),
                    });
                  }
                }}
                className="mt-4 px-6 py-2 rounded-full font-bold transition-colors bg-[#540863] text-[#FFD3D5] hover:bg-[#92487A] shadow"
              >
                Stop Interview
              </button>
            ) : (
              <button
                onClick={async () => {
                  // Create new sessionId and reset log
                  const newSessionId = Math.random().toString(36).substring(2, 12) + Date.now();
                  setSessionId(newSessionId);
                  setActivityLog([]);
                  // Start cooldown at interview start (3 seconds, no detection)
                  cooldownRef.current = Date.now() + 3000;
                  setInterviewStarted(true);
                  // Create new session in Firestore
                  if (user) {
                    const sessionsCol = collection(db, "users", user.uid, "sessions");
                    const docRef = await (await import("firebase/firestore")).addDoc(sessionsCol, {
                      sessionId: newSessionId,
                      startTime: Date.now(),
                    });
                    setSessionDocId(docRef.id);
                  }
                }}
                className="mt-6 px-8 py-2 rounded-full font-bold text-base transition-colors bg-gradient-to-r from-[#540863] to-[#92487A] text-[#FFD3D5] shadow hover:scale-105 duration-150"
                style={{ maxWidth: '220px', margin: '0 auto' }}
                disabled={!user}
              >
                Start Interview
              </button>
            )}
          </div>
        </div>
        {!interviewStarted && !user && <p className="mt-2 text-red-500 text-center">You must login to start the interview.</p>}
      </main>
    </div>
  );
}
