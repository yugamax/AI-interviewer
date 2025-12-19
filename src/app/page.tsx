"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { db } from "@/lib/firebase";
import { collection, addDoc, doc, setDoc, getDoc, updateDoc } from "firebase/firestore";
const BACKEND_WS_BASE = process.env.NEXT_PUBLIC_BACKEND_WS_BASE || "wss://yugamax-talking-ai.hf.space";


export default function Home() {
  // Track if "User might not be real" has already been sent to Firestore for this session
  const userNotRealSentRef = useRef<boolean>(false);
  const verticalGazeLostRef = useRef<number | null>(null);
  // Blink detection state
  const blinkTimesRef = useRef<number[]>([]); // timestamps of blinks
  const lastBlinkStateRef = useRef<boolean>(false); // true if eyes closed last frame
  const blinkWindowStartRef = useRef<number | null>(null); // start time for blink window
  const BLINK_EAR_THRESH = 0.3;
  // Track eye gaze start time
  const verticalGazeStartRef = useRef<{ direction: string; start: number } | null>(null);
  const horizontalGazeStartRef = useRef<{ direction: string; start: number } | null>(null);
  const [activityLog, setActivityLog] = useState<Array<{ reason: string; timestamp: number }>>([]);
  const [sessionId, setSessionId] = useState<string>("");
  const [sessionDocId, setSessionDocId] = useState<string>("");
  const noBinkDetectedRef = useRef<number | null>(null); // Timestamp when "no blink" was detected
  // Helper to get user events collection
  // Helper to get interview session document reference
  const getInterviewSessionDoc = () => {
    if (!user || !sessionDocId) return null;
    return doc(db, "users", user.uid, "sessions", sessionDocId);
  };

  // Helper to get events collection reference
  const getEventsCollectionRef = () => {
    if (!user || !sessionDocId) return null;
    return collection(db, "users", user.uid, "sessions", sessionDocId, "events");
  };
  // Cooldown for suspicious detection
  const cooldownRef = useRef<number>(0);
  const COOLDOWN_MS = 2000; // 2 seconds
  const BLINK_NO_DETECT_MS = 10000; // Non-blinking time limit (20 seconds)
  const GRACE_PERIOD_MS = 5000; // 5 seconds grace period after interview starts
  const [user, setUser] = useState<User | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [interviewStarted, setInterviewStarted] = useState(false);
  // Reset userNotRealSentRef when interview restarts
  useEffect(() => {
    if (!interviewStarted) {
      userNotRealSentRef.current = false;
      noBinkDetectedRef.current = null;
    }
  }, [interviewStarted]);
  const [suspicious, setSuspicious] = useState<string>("");
  const [lastFaceTime, setLastFaceTime] = useState(Date.now());
  const lastReasonRef = useRef<string>("");
  // Per-reason first-seen timestamps (for stability confirmation)
  const reasonFirstSeenRef = useRef<Record<string, number>>({});
  // Per-reason last-logged timestamps (to enforce per-reason cooldowns)
  const reasonLastLoggedRef = useRef<Record<string, number>>({});
  const REASON_CONFIRM_MS = 800; // Require reason to persist this long before logging
  const REASON_LOG_COOLDOWN_MS = 5000; // Minimum time between logs for the same reason
  // Per-frame consecutive detection counts (helps reduce single-frame noise)
  const prevFrameReasonRef = useRef<string | null>(null);
  const reasonConsecutiveRef = useRef<Record<string, number>>({});
  const REASON_CONSECUTIVE_FRAMES = 4; // require this many consecutive frames for quick detections
  // Longer cooldown for vertical up/down to avoid rapid toggles
  const REASON_LOG_COOLDOWN_MS_VERTICAL = 7000;
  const [cameraReady, setCameraReady] = useState(false);
  const [faceMeshReady, setFaceMeshReady] = useState(false);
  const cameraRef = useRef<any>(null);
  const faceMeshRef = useRef<any>(null);
  const [aiAutoStarted, setAiAutoStarted] = useState(false);
  const [aiCountdown, setAiCountdown] = useState<number | null>(null);
  const aiCountdownRef = useRef<number | null>(null);
  // Camera countdown and detection gating
  const [cameraCountdown, setCameraCountdown] = useState<number | null>(null);
  const cameraCountdownRef = useRef<number | null>(null);
  const detectionEnabledRef = useRef<boolean>(false);
  const [detectionEnabled, setDetectionEnabled] = useState<boolean>(false);
  // --- AI chat / WebSocket / recording state (integrated on same page) ---
  const wsRef = useRef<WebSocket | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [aiMessages, setAiMessages] = useState<Array<{ role: string; text: string }>>([]);
  const [questionText, setQuestionText] = useState<string | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const mediaRecorderRef2 = useRef<MediaRecorder | null>(null);
  const audioChunksRef2 = useRef<BlobPart[]>([]);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const lastTtsEndedAtRef = useRef<number | null>(null);
  const [aiStatus, setAiStatus] = useState<string>("");

  useEffect(() => {
    if (interviewStarted) {
      blinkWindowStartRef.current = Date.now();
      blinkTimesRef.current = [];
      // Set cooldown for grace period (no detection for 5 seconds)
      cooldownRef.current = Date.now() + GRACE_PERIOD_MS;
    } else {
      blinkWindowStartRef.current = null;
      blinkTimesRef.current = [];
    }
  }, [interviewStarted]);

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

  // Start AI countdown when interview starts
  useEffect(() => {
    if (!interviewStarted) {
      // cleanup any countdown
      if (aiCountdownRef.current) {
        clearInterval(aiCountdownRef.current);
        aiCountdownRef.current = null;
      }
      if (cameraCountdownRef.current) {
        clearInterval(cameraCountdownRef.current);
        cameraCountdownRef.current = null;
      }
      setAiCountdown(null);
      setAiAutoStarted(false);
      setCameraCountdown(null);
      setDetectionEnabled(false);
      detectionEnabledRef.current = false;
      return;
    }

    // begin 3s camera countdown (3,2,1) then enable detection and talking AI
    setAiAutoStarted(false);
    setAiCountdown(3);
    setCameraCountdown(3);
    setDetectionEnabled(false);
    detectionEnabledRef.current = false;

    // aiCountdown ticks (for UI)
    aiCountdownRef.current = window.setInterval(() => {
      setAiCountdown((c) => {
        const next = (c ?? 0) - 1;
        if (next <= 0) {
          if (aiCountdownRef.current) { clearInterval(aiCountdownRef.current); aiCountdownRef.current = null; }
          setAiCountdown(0);
        }
        return next;
      });
    }, 1000);

    // camera countdown controls when detection & AI start
    cameraCountdownRef.current = window.setInterval(() => {
      setCameraCountdown((c) => {
        const next = (c ?? 0) - 1;
        if (next <= 0) {
          if (cameraCountdownRef.current) { clearInterval(cameraCountdownRef.current); cameraCountdownRef.current = null; }
          setCameraCountdown(0);
          detectionEnabledRef.current = true;
          setDetectionEnabled(true);
          setAiAutoStarted(true);
        }
        return next;
      });
    }, 1000);
  }, [interviewStarted]);

  // Auto-connect WS when interview starts
  useEffect(() => {
    if (!interviewStarted || !aiAutoStarted) return;
    (async () => {
      try {
        if (!auth.currentUser) return;
        const idToken = await auth.currentUser.getIdToken(true);
        const params = new URLSearchParams({ idToken, interviewId: sessionId });
        const url = `${BACKEND_WS_BASE}/groqspeaks?${params.toString()}`;
        console.log("Connecting AI WS ->", url);
        const ws = new WebSocket(url);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.onopen = () => {
          console.log('AI WS open');
          setWsConnected(true);
        };

        ws.onmessage = (ev) => {
          try {
            if (typeof ev.data !== 'string' && ev.data instanceof ArrayBuffer) {
              const arr = new Uint8Array(ev.data as ArrayBuffer);
              const blob = new Blob([arr], { type: 'audio/wav' });
              playBlobAudio(blob);
              setAiMessages((m) => [...m, { role: 'server-audio', text: `Received audio (${arr.byteLength} bytes)` }]);
              return;
            }
            const payload = JSON.parse(ev.data as string);
            if (payload.text) {
              setQuestionText(payload.text);
              setAiMessages((m) => [...m, { role: 'ai', text: payload.text }]);
            }
            if (payload.audio_base64) playBase64Audio(payload.audio_base64);
            if (payload.type === 'transcript' && payload.transcript) {
              setAiMessages((m) => [...m, { role: 'user-transcript', text: payload.transcript }]);
            }
            if (payload.type === 'final_score') {
              setAiMessages((m) => [...m, { role: 'final_score', text: `Score: ${payload.score}` }]);
            }
          } catch (e) {
            console.warn('WS message parse error', e, ev);
          }
        };

        ws.onerror = (err) => {
          console.error('AI WS error', err);
        };

        ws.onclose = () => {
          setWsConnected(false);
        };
      } catch (e) {
        console.error('AI WS connect error', e);
      }
    })();

    return () => {
      try { wsRef.current?.close(); } catch (e) {}
      wsRef.current = null;
      setWsConnected(false);
    };
  }, [interviewStarted, aiAutoStarted]);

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
                        // --- YAWN DETECTION ---
                        // Use mouth landmarks: 13 (upper lip), 14 (lower lip), 78 (left mouth corner), 308 (right mouth corner)
                        let yawnDetected = false;
                        if (results.multiFaceLandmarks.length > 0) {
                          const landmarks = results.multiFaceLandmarks[0];
                          const upperLip = landmarks[13];
                          const lowerLip = landmarks[14];
                          const leftMouth = landmarks[78];
                          const rightMouth = landmarks[308];
                          const mouthOpenDist = Math.hypot(upperLip.x - lowerLip.x, upperLip.y - lowerLip.y);
                          const mouthWidth = Math.hypot(leftMouth.x - rightMouth.x, leftMouth.y - rightMouth.y);
                          // Yawn threshold: mouth open very wide compared to mouth width
                          if (mouthOpenDist / mouthWidth > 0.6) {
                            yawnDetected = true;
                          }
                        }
                        // Only log yawn if detected, not already logged recently, and cooldown is not active
                        if (
                          yawnDetected &&
                          lastReasonRef.current !== "Yawn detected" &&
                          Date.now() > cooldownRef.current
                        ) {
                          setSuspicious("Yawn detected");
                          lastReasonRef.current = "Yawn detected";
                          setActivityLog((prev) => [
                            { reason: "Yawn detected", timestamp: Date.now() },
                            ...prev
                          ]);
                          (async () => {
                            const sessionRef = getInterviewSessionDoc();
                            const eventsRef = getEventsCollectionRef();
                            if (sessionRef) {
                              const docSnap = await getDoc(sessionRef);
                              if (!docSnap.exists()) {
                                await setDoc(sessionRef, {
                                  sessionId: sessionDocId,
                                  startTime: Date.now()
                                });
                              }
                              if (eventsRef) {
                                await addDoc(eventsRef, {
                                  reason: "Yawn detected",
                                  timestamp: Date.now()
                                });
                              }
                            }
                          })();
                          cooldownRef.current = Date.now() + COOLDOWN_MS;
                        }
                // --- BLINK DETECTION ---
                // Use left eye (landmarks 33, 133, 159, 145) and right eye (263, 362, 386, 374)
                // EAR = (||p2-p6|| + ||p3-p5||) / (2 * ||p1-p4||)
                function getEAR(landmarks: any, eye: 'left' | 'right') {
                  if (eye === 'left') {
                    const p1 = landmarks[33], p2 = landmarks[159], p3 = landmarks[145], p4 = landmarks[133], p5 = landmarks[153], p6 = landmarks[154];
                    const vert1 = Math.hypot(p2.x - p6.x, p2.y - p6.y);
                    const vert2 = Math.hypot(p3.x - p5.x, p3.y - p5.y);
                    const horiz = Math.hypot(p1.x - p4.x, p1.y - p4.y);
                    return (vert1 + vert2) / (2.0 * horiz);
                  } else {
                    const p1 = landmarks[263], p2 = landmarks[386], p3 = landmarks[374], p4 = landmarks[362], p5 = landmarks[380], p6 = landmarks[381];
                    const vert1 = Math.hypot(p2.x - p6.x, p2.y - p6.y);
                    const vert2 = Math.hypot(p3.x - p5.x, p3.y - p5.y);
                    const horiz = Math.hypot(p1.x - p4.x, p1.y - p4.y);
                    return (vert1 + vert2) / (2.0 * horiz);
                  }
                }

        let blinkDetected = false;
        if (results.multiFaceLandmarks.length > 0) {
          const landmarks = results.multiFaceLandmarks[0];
          const leftEAR = getEAR(landmarks, 'left');
          const rightEAR = getEAR(landmarks, 'right');
          const eyesClosed = leftEAR < BLINK_EAR_THRESH && rightEAR < BLINK_EAR_THRESH;
          // Only print when a blink is detected
          if (!lastBlinkStateRef.current && eyesClosed) {
            blinkDetected = true;
            blinkTimesRef.current.push(Date.now());
            console.log('Blinked', { leftEAR, rightEAR, BLINK_EAR_THRESH });
          }
          lastBlinkStateRef.current = eyesClosed;
        }
        console.log('Blink detection:', { blinkCount: blinkTimesRef.current.length, noBinkDetected: noBinkDetectedRef.current, lastReason: lastReasonRef.current });
        
        // Remove old blinks (keep only those in last BLINK_NO_DETECT_MS window)
        blinkTimesRef.current = blinkTimesRef.current.filter(t => Date.now() - t < BLINK_NO_DETECT_MS);

        // Single check: If no blink detected in first BLINK_NO_DETECT_MS (default 20s)
        if (
          interviewStarted &&
          blinkWindowStartRef.current !== null &&
          Date.now() - blinkWindowStartRef.current > BLINK_NO_DETECT_MS
        ) {
          const interviewStart = blinkWindowStartRef.current;
          // Check if ANY blink occurred within the 20-second window (from start to 20s mark)
          const blinkInWindow = blinkTimesRef.current.some(t =>
            t >= interviewStart && t <= interviewStart + BLINK_NO_DETECT_MS
          );
          // Only trigger "no blink" warning if truly no blinks in the window
          if (!blinkInWindow) {
            if (
              lastReasonRef.current !== "No blink detected in first 20s" &&
              Date.now() > cooldownRef.current &&
              !userNotRealSentRef.current
            ) {
              lastReasonRef.current = "No blink detected in first 20s";
              setActivityLog((prev) => {
                // Only add if not already present
                if (prev.some(item => item.reason === "User might not be real (no blink detected in first 20s)")) {
                  return prev;
                }
                return [
                  { reason: "User might not be real (no blink detected in first 20s)", timestamp: Date.now() },
                  ...prev
                ];
              });
              noBinkDetectedRef.current = Date.now(); // Record when no-blink was detected
              (async () => {
                if (!user || !sessionDocId) return;
                const { doc, getDoc, setDoc, addDoc, collection } = await import("firebase/firestore");
                const sessionRef = doc(db, "users", user.uid, "sessions", sessionDocId);
                const eventsRef = collection(db, "users", user.uid, "sessions", sessionDocId, "events");
                const docSnap = await getDoc(sessionRef);
                if (!docSnap.exists()) {
                  await setDoc(sessionRef, {
                    sessionId: sessionDocId,
                    startTime: Date.now()
                  });
                }
                // Add event as a separate document
                if (eventsRef) {
                  await addDoc(eventsRef, {
                    reason: "User might not be real (no blink detected in first 20s)",
                    timestamp: Date.now()
                  });
                }
                userNotRealSentRef.current = true;
              })();
              cooldownRef.current = Date.now() + COOLDOWN_MS;
            }
          } else {
            // Blink WAS detected in the window - mark this as completed so we never show the warning
            if (!userNotRealSentRef.current) {
              userNotRealSentRef.current = true; // Prevent any no-blink warning
            }
          }
        } else if (
          lastReasonRef.current === "No blink detected in first 20s" &&
          (!interviewStarted || blinkWindowStartRef.current === null)
        ) {
          // If interview ends, clear suspicious message and reason
          setSuspicious("");
          lastReasonRef.current = "";
        }
        const ctx = canvasRef.current?.getContext("2d");
        if (!ctx || !videoRef.current) return;
        ctx.save();
        ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        // Mirror the canvas drawing to match the mirrored video
        ctx.translate(ctx.canvas.width, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(videoRef.current, 0, 0, ctx.canvas.width, ctx.canvas.height);
        ctx.restore();

        // Draw ideal face position circle (centered, semi-transparent)
        ctx.save();
        const centerX = ctx.canvas.width / 2;
        const centerY = ctx.canvas.height / 2;
        const radius = Math.min(ctx.canvas.width, ctx.canvas.height) * 0.32;
        ctx.globalAlpha = 0.7;
        ctx.beginPath();
        ctx.arc(centerX, centerY, radius, 0, 2 * Math.PI);
        ctx.strokeStyle = "#FFD3D5";
        ctx.lineWidth = 6;
        ctx.setLineDash([12, 10]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1.0;
        ctx.restore();

        let faceCount = results.multiFaceLandmarks.length;
        if (faceCount === 0) {
          if (
            Date.now() - lastFaceTime > 5000 &&
            lastReasonRef.current !== "No face detected" &&
            Date.now() > cooldownRef.current
          ) {
            setSuspicious("No face detected");
            lastReasonRef.current = "No face detected";
            setActivityLog((prev) => [
              { reason: "No face detected", timestamp: Date.now() },
              ...prev
            ]);
            (async () => {
              const sessionRef = getInterviewSessionDoc();
              const eventsRef = getEventsCollectionRef();
              if (sessionRef) {
                const docSnap = await getDoc(sessionRef);
                if (!docSnap.exists()) {
                  await setDoc(sessionRef, {
                    sessionId: sessionDocId,
                    startTime: Date.now()
                  });
                }
                if (eventsRef) {
                  await addDoc(eventsRef, {
                    reason: "No face detected",
                    timestamp: Date.now()
                  });
                }
              }
            })();
            cooldownRef.current = Date.now() + COOLDOWN_MS;
          }
        } else {
          setLastFaceTime(Date.now());
          if (lastReasonRef.current === "No face detected") {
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
            // Draw points on mouth landmarks (13, 14, 78, 308) - yellow (always visible)
            ctx.fillStyle = "#FFD600";
            [13, 14, 78, 308].forEach((i: number) => {
              const pt = landmarks[i];
              ctx.beginPath();
              ctx.arc(ctx.canvas.width - pt.x * ctx.canvas.width, pt.y * ctx.canvas.height, 3, 0, 2 * Math.PI);
              ctx.fill();
            });

          // Strict cooldown: skip detection if cooldown is active
          if (Date.now() < cooldownRef.current) return;

          // Improved gaze and head direction detection
          const nose = landmarks[1];
          const leftEye = landmarks[33];
          const rightEye = landmarks[263];
          const leftEyeOuter = landmarks[133];
            // Draw points on mouth landmarks (13, 14, 78, 308) - yellow
            ctx.fillStyle = "#FFD600";
            [13, 14, 78, 308].forEach((i: number) => {
              const pt = landmarks[i];
              ctx.beginPath();
              ctx.arc(ctx.canvas.width - pt.x * ctx.canvas.width, pt.y * ctx.canvas.height, 3, 0, 2 * Math.PI);
              ctx.fill();
            });
          const rightEyeOuter = landmarks[362];
          const midX = (leftEye.x + rightEye.x) / 2;
          const forehead = landmarks[10];
          const chin = landmarks[152];
          // Robust head-down detection using forehead/chin/nose vertical ratio
          let reason = "";
          const faceHeight = Math.max(1e-6, chin.y - forehead.y);
          const noseRel = (nose.y - forehead.y) / faceHeight; // 0..1 within face box
          const chinRel = (chin.y - nose.y) / faceHeight; // how far chin is below nose
          const HEAD_DOWN_THRESH = 0.62; // stricter threshold for head-down
          const HEAD_DOWN_CHIN_MIN = 0.12; // require chin to be noticeably below nose
          const DEBUG_DETECTION = false; // set true to enable console.debug values

          // Combined head-down score: prefer noseRel but require chin support
          const headPitchScore = noseRel; // simple score for now
          const headDownCandidate = headPitchScore > HEAD_DOWN_THRESH && chinRel > HEAD_DOWN_CHIN_MIN;

          if (DEBUG_DETECTION) console.debug('headDownCheck', { noseRel, chinRel, faceHeight, headPitchScore, headDownCandidate });

          // If head is clearly down, set reason immediately (instant detection)
          if (headDownCandidate) {
            reason = "Looking down (head)";
          }
            // Iris landmarks
            const leftIris = landmarks[468];
            const rightIris = landmarks[473];
            // More robust upward-gaze detection using iris offset from eye center
            // For left eye: upper = 159, lower = 145
            // For right eye: upper = 386, lower = 374
            let eyeUpReason = "";
            const leftUpper = landmarks[159];
            const leftLower = landmarks[145];
            const rightUpper = landmarks[386];
            const rightLower = landmarks[374];

            const leftEyeHeight = Math.abs(leftLower.y - leftUpper.y);
            const rightEyeHeight = Math.abs(rightLower.y - rightUpper.y);

            // Require eyes to be reasonably open to avoid mis-detecting blinks as "up"
            const EYE_OPEN_MIN = 0.008; // normalized units
            const eyesOpen = leftEyeHeight > EYE_OPEN_MIN && rightEyeHeight > EYE_OPEN_MIN;

            if (eyesOpen) {
              const leftCenterY = (leftUpper.y + leftLower.y) / 2;
              const rightCenterY = (rightUpper.y + rightLower.y) / 2;
              // positive when iris is above the eye center
              const leftOffset = (leftCenterY - leftIris.y) / (Math.max(leftEyeHeight, 1e-6) / 2);
              const rightOffset = (rightCenterY - rightIris.y) / (Math.max(rightEyeHeight, 1e-6) / 2);
              const avgOffset = (leftOffset + rightOffset) / 2;
              const OFFSET_UP_THRESH = 0.35; // tuned threshold: > means looking up

              if (avgOffset > OFFSET_UP_THRESH) {
                eyeUpReason = "Looking up (eyes)";
              }
            }

            // Vertical detection done: handle immediate eye-up and head-down results
            if (eyeUpReason === "Looking up (eyes)") {
              // immediate eye-up detected
              reason = eyeUpReason;
              verticalGazeLostRef.current = null;
              verticalGazeStartRef.current = null;
            }

            // If eyes are not indicating up and head-down hasn't triggered, allow vertical reset
            if (!reason) {
              if (verticalGazeStartRef.current && verticalGazeLostRef.current === null) {
                verticalGazeLostRef.current = Date.now();
              }
              if (verticalGazeLostRef.current && Date.now() - verticalGazeLostRef.current > 300) {
                verticalGazeStartRef.current = null;
                verticalGazeLostRef.current = null;
              }
            }

          // Eye gaze left/right (iris movement, only if head is straight)
          let eyeGazeReason = "";
          if (Math.abs(nose.x - midX) < 0.03) {
            const leftEyeWidth = Math.abs(landmarks[133].x - landmarks[33].x);
            const rightEyeWidth = Math.abs(landmarks[362].x - landmarks[263].x);
            const leftIrisPos = leftEyeWidth > 0 ? Math.abs(leftIris.x - landmarks[33].x) / leftEyeWidth : 0.5;
            const rightIrisPos = rightEyeWidth > 0 ? Math.abs(rightIris.x - landmarks[263].x) / rightEyeWidth : 0.5;
            if (leftIrisPos > 0.6) eyeGazeReason = "Looking left (eyes)";
            if (!eyeGazeReason && rightIrisPos > 0.6) eyeGazeReason = "Looking right (eyes)";
          }

          // Only log eye gaze if held for more than 2 seconds (debounced)
          if (eyeGazeReason === "Looking left (eyes)" || eyeGazeReason === "Looking right (eyes)") {
            if (
              horizontalGazeStartRef.current &&
              horizontalGazeStartRef.current.direction === eyeGazeReason
            ) {
              if (Date.now() - horizontalGazeStartRef.current.start > 2000) {
                reason = eyeGazeReason;
              } else {
                reason = "";
              }
            } else {
              horizontalGazeStartRef.current = { direction: eyeGazeReason, start: Date.now() };
              reason = "";
            }
          } else {
            horizontalGazeStartRef.current = null;
          }
          // Head turn left/right (nose position, only if eye detection did not trigger)
          if (!reason && nose.x < midX - 0.05) reason = "Head was turned right";
          else if (!reason && nose.x > midX + 0.05) reason = "Head was turned left";
          // Per-reason confirmation and per-reason cooldown to avoid spammy logs
          const now = Date.now();
          if (reason) {
            // increment consecutive count for this reason
            if (prevFrameReasonRef.current === reason) {
              reasonConsecutiveRef.current[reason] = (reasonConsecutiveRef.current[reason] || 0) + 1;
            } else {
              reasonConsecutiveRef.current[reason] = 1;
            }
            prevFrameReasonRef.current = reason;

            // mark first-seen time for this reason if not already
            if (!reasonFirstSeenRef.current[reason]) reasonFirstSeenRef.current[reason] = now;
            const seenFor = now - (reasonFirstSeenRef.current[reason] || now);
            const lastLogged = reasonLastLoggedRef.current[reason] || 0;

            // choose per-reason confirmation (allow near-instant for vertical if seen for consecutive frames)
            const isVerticalQuick = /Looking up|Looking down/.test(reason);
            const requiredConfirm = isVerticalQuick ? 0 : REASON_CONFIRM_MS;
            const consecutive = reasonConsecutiveRef.current[reason] || 0;
            const verticalCooldown = isVerticalQuick ? REASON_LOG_COOLDOWN_MS_VERTICAL : REASON_LOG_COOLDOWN_MS;

            // require the reason to be stable for requiredConfirm (time) OR consecutive frames, and respect per-reason cooldown
            const confirmByTime = seenFor >= requiredConfirm;
            const confirmByFrames = isVerticalQuick ? consecutive >= REASON_CONSECUTIVE_FRAMES : consecutive >= 1;
            if ((confirmByTime || confirmByFrames) && now - lastLogged >= verticalCooldown) {
              // log the confirmed reason
              setSuspicious(reason);
              lastReasonRef.current = reason;
              setActivityLog((prev) => [
                { reason, timestamp: now },
                ...prev
              ]);
              (async () => {
                const sessionRef = getInterviewSessionDoc();
                const eventsRef = getEventsCollectionRef();
                if (sessionRef) {
                  const docSnap = await getDoc(sessionRef);
                  if (!docSnap.exists()) {
                    await setDoc(sessionRef, {
                      sessionId: sessionDocId,
                      startTime: Date.now()
                    });
                  }
                  if (eventsRef) {
                    await addDoc(eventsRef, {
                      reason,
                      timestamp: Date.now()
                    });
                  }
                }
              })();
              // update last-logged time for this reason and global cooldown to avoid immediate other logs
              reasonLastLoggedRef.current[reason] = now;
              cooldownRef.current = now + COOLDOWN_MS;
              verticalGazeStartRef.current = null;
              horizontalGazeStartRef.current = null;
              // clear first-seen for this reason so it must re-accumulate next time
              reasonFirstSeenRef.current[reason] = 0;
            }

            // If a pending reason is present but not yet confirmed, keep UI quiet
            if (reason && lastReasonRef.current === reason && suspicious === "User might not be real (no blink detected in first 10s)") {
              setSuspicious(reason);
            }
          } else {
            // no reason detected: clear transient first-seen timers
            reasonFirstSeenRef.current = {};
            // reset consecutive counters when nothing detected
            prevFrameReasonRef.current = null;
            reasonConsecutiveRef.current = {};
            if (!reason && lastReasonRef.current && lastReasonRef.current !== "No face detected") {
              setSuspicious("");
              lastReasonRef.current = "";
            }
          }
        });

        if (faceCount > 1) {
          const now = Date.now();
          const lastLogged = reasonLastLoggedRef.current["Multiple faces detected"] || 0;
          if (now - lastLogged >= REASON_LOG_COOLDOWN_MS) {
            setSuspicious("Multiple faces detected");
            lastReasonRef.current = "Multiple faces detected";
            setActivityLog((prev) => [
              { reason: "Multiple faces detected", timestamp: now },
              ...prev
            ]);
            (async () => {
              const sessionRef = getInterviewSessionDoc();
              const eventsRef = getEventsCollectionRef();
              if (sessionRef) {
                const docSnap = await getDoc(sessionRef);
                if (!docSnap.exists()) {
                  await setDoc(sessionRef, {
                    sessionId: sessionDocId,
                    startTime: Date.now()
                  });
                }
                if (eventsRef) {
                  await addDoc(eventsRef, {
                    reason: "Multiple faces detected",
                    timestamp: now
                  });
                }
              }
            })();
            reasonLastLoggedRef.current["Multiple faces detected"] = now;
            cooldownRef.current = now + COOLDOWN_MS;
          }
        }
      });

      // @ts-ignore
      cameraRef.current = new window.Camera(videoRef.current, {
        onFrame: async () => {
          if (!detectionEnabledRef.current) return;
          try { await faceMeshRef.current.send({ image: videoRef.current! }); } catch (e) { /* ignore until enabled */ }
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

  // Audio playback helpers for AI responses
  function playBase64Audio(base64Data: string) {
    try {
      const audioBytes = Uint8Array.from(atob(base64Data), (c) => c.charCodeAt(0));
      const blob = new Blob([audioBytes], { type: "audio/wav" });
      playBlobAudio(blob);
    } catch (e) {
      console.error("playBase64Audio error", e);
    }
  }

  function playBlobAudio(blob: Blob) {
    try {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      setIsAudioPlaying(true);
      audio.onended = () => {
        setIsAudioPlaying(false);
        setAiStatus("AI finished speaking. Ready to record your answer.");
        lastTtsEndedAtRef.current = performance.now();
        URL.revokeObjectURL(url);
      };
      audio.play().catch((err) => {
        console.error('playBlobAudio error', err);
        setIsAudioPlaying(false);
        URL.revokeObjectURL(url);
      });
    } catch (e) {
      console.error(e);
    }
  }

  // Recording and send to WS
  async function toggleRecordingAnswer() {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      alert('AI WebSocket not connected yet.');
      return;
    }
    if (isAudioPlaying) {
      alert('AI is speaking. Wait before recording.');
      return;
    }
    if (!isRecording) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mr = new MediaRecorder(stream);
        mediaRecorderRef2.current = mr;
        audioChunksRef2.current = [];
        mr.ondataavailable = (e) => {
          if (e.data.size > 0) audioChunksRef2.current.push(e.data);
        };
        mr.onstop = async () => {
          const blob = new Blob(audioChunksRef2.current, { type: 'audio/webm' });
          try {
            // send empty metrics first
            ws.send(JSON.stringify({ type: 'metrics', interviewId: sessionId, questionIndex: 0, metrics: {} }));
            await new Promise((r) => setTimeout(r, 50));
          } catch (e) {}
          const ab = await blob.arrayBuffer();
          ws.send(ab);
          setAiMessages((m) => [...m, { role: 'user-audio', text: `Sent audio (${Math.round(ab.byteLength/1024)} KB)` }]);
        };
        mr.start();
        setIsRecording(true);
        setAiStatus('Recording... speak your answer then click again to stop.');
      } catch (e) {
        console.error('Mic error', e);
      }
    } else {
      mediaRecorderRef2.current?.stop();
      setIsRecording(false);
      setAiStatus('Answer sent.');
    }
  }

  // auto-scroll messages when aiMessages update
  useEffect(() => {
    try { messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }); } catch(e) {}
  }, [aiMessages]);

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
            <div className="w-full md:w-[260px] min-h-[180px] bg-[#232336] border-2 border-[#540863] rounded-xl shadow-lg p-3 flex flex-col gap-2 mb-6 md:mb-0">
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
                    maxWidth: '520px',
                    aspectRatio: '16/9',
                    minWidth: '200px',
                    minHeight: '120px',
                    position: 'relative',
                  }}
                >
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    width={520}
                    height={292}
                    className="absolute top-0 left-0 w-full h-full object-cover"
                    style={{ borderRadius: '0.75rem', zIndex: 1, background: '#232336', transform: 'scaleX(-1)' }}
                  />
                  <canvas
                    ref={canvasRef}
                    width={520}
                    height={292}
                    className="absolute top-0 left-0 w-full h-full"
                    style={{ zIndex: 2, borderRadius: '0.75rem', background: '#232336' }}
                  />
                  {cameraCountdown !== null && cameraCountdown > 0 && (
                    <div style={{ zIndex: 5 }} className="absolute inset-0 flex items-center justify-center pointer-events-none">
                      <div className="text-white text-6xl font-bold drop-shadow-lg bg-black/40 rounded-full w-28 h-28 flex items-center justify-center">{cameraCountdown}</div>
                    </div>
                  )}
                </div>
              </div>
            )}
            {/* AI chat + controls (integrated) */}
            {interviewStarted && (
              <div className="w-full max-w-3xl mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="md:col-span-1 bg-[#232336] p-3 rounded-lg border border-[#540863]">
                  <div className="font-semibold text-[#FFD3D5] mb-2">AI Status</div>
                  <div className="text-sm text-gray-300">WS: {wsConnected ? 'connected' : 'disconnected'}</div>
                  <div className="text-sm text-gray-300">Audio: {isAudioPlaying ? 'playing' : 'idle'}</div>
                  <div className="text-sm text-gray-300">Status: {aiStatus || '—'}</div>
                  {aiCountdown !== null && !aiAutoStarted && (
                    <div className="mt-2 text-sm text-yellow-300">Talking AI starts in: {aiCountdown}s</div>
                  )}
                  <div className="mt-3">
                    <button onClick={toggleRecordingAnswer} className="px-3 py-2 rounded bg-[#540863] text-[#FFD3D5]">{isRecording ? 'Stop & Send Answer' : 'Start Recording Answer'}</button>
                  </div>
                </div>
                <div className="md:col-span-2 bg-[#232336] p-3 rounded-lg border border-[#540863]">
                  <div className="font-semibold text-[#FFD3D5] mb-2">Question</div>
                  <div className="text-sm text-gray-300 mb-4">{questionText || 'Waiting for the AI to send the first question...'}</div>
                  <div className="overflow-y-auto" style={{ maxHeight: 200 }}>
                    {aiMessages.map((m, i) => (
                      <div key={i} className="mb-2">
                        <div className="text-xs text-gray-400">{m.role}</div>
                        <div className="p-2 rounded bg-[#35354a] text-sm">{m.text}</div>
                      </div>
                    ))}
                    <div ref={messagesEndRef} />
                  </div>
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
                  // cleanup AI WS and recording
                  try { wsRef.current?.close(); } catch(e) {}
                  try { mediaRecorderRef2.current?.stream?.getTracks().forEach(t => t.stop()); } catch(e) {}
                  // Mark session end in Firestore
                  if (user && sessionDocId) {
                    const sessionRef = doc(db, "users", user.uid, "sessions", sessionDocId);
                    await updateDoc(sessionRef, {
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
                  setSessionDocId(newSessionId); // Ensure sessionDocId is set immediately
                  setActivityLog([]);
                  // Start cooldown at interview start (3 seconds, no detection)
                  cooldownRef.current = Date.now() + 3000;
                  setInterviewStarted(true);
                  // Create new session in Firestore
                  if (user) {
                    const sessionRef = doc(db, "users", user.uid, "sessions", newSessionId);
                    await setDoc(sessionRef, {
                      sessionId: newSessionId,
                      startTime: Date.now()
                    });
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
