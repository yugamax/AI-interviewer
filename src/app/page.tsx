"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { db } from "@/lib/firebase";
import { collection, addDoc, doc, setDoc, getDoc, updateDoc } from "firebase/firestore";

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
  // Helper to get user events collection
  // Helper to get interview session document reference
  const getInterviewSessionDoc = () => {
    if (!user || !sessionDocId) return null;
    return doc(db, "users", user.uid, "interview_session", sessionDocId);
  };
  // Cooldown for suspicious detection
  const cooldownRef = useRef<number>(0);
  const COOLDOWN_MS = 2000; // 2 seconds
  const BLINK_NO_DETECT_MS = 20000; // Non-blinking time limit (20 seconds)
  const [user, setUser] = useState<User | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [interviewStarted, setInterviewStarted] = useState(false);
  // Reset userNotRealSentRef when interview restarts
  useEffect(() => {
    if (!interviewStarted) userNotRealSentRef.current = false;
  }, [interviewStarted]);
  const [suspicious, setSuspicious] = useState<string>("");
  const [lastFaceTime, setLastFaceTime] = useState(Date.now());
  const lastReasonRef = useRef<string>("");
  const [cameraReady, setCameraReady] = useState(false);
  const [faceMeshReady, setFaceMeshReady] = useState(false);
  const cameraRef = useRef<any>(null);
  const faceMeshRef = useRef<any>(null);
  const lastScreenshotSentRef = useRef<number>(0);

  useEffect(() => {
    if (interviewStarted) {
      blinkWindowStartRef.current = Date.now();
      blinkTimesRef.current = [];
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
                            if (sessionRef) {
                              const docSnap = await getDoc(sessionRef);
                              if (!docSnap.exists()) {
                                await setDoc(sessionRef, {
                                  sessionId: sessionDocId,
                                  startTime: Date.now(),
                                  events: [
                                    { reason: "Yawn detected", timestamp: Date.now() }
                                  ]
                                });
                              } else {
                                const data = docSnap.data();
                                const events = Array.isArray(data.events) ? data.events : [];
                                await updateDoc(sessionRef, {
                                  events: [
                                    ...events,
                                    { reason: "Yawn detected", timestamp: Date.now() }
                                  ]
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

        // Only run blink detection for first 10 seconds
        if (
          interviewStarted &&
          blinkWindowStartRef.current !== null &&
          Date.now() - blinkWindowStartRef.current <= 10000
        ) {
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
              console.log('Blinked');
            }
            lastBlinkStateRef.current = eyesClosed;
          }
          // Remove old blinks
          blinkTimesRef.current = blinkTimesRef.current.filter(t => Date.now() - t < 10000);
        }
        // Detect if no blink from start of interview for 10 seconds
        // Only log if NO blink occurred in first 10 seconds
        if (
          interviewStarted &&
          blinkWindowStartRef.current !== null &&
          Date.now() - blinkWindowStartRef.current > BLINK_NO_DETECT_MS
        ) {
          // Only log if NO blink occurred in first 10 seconds
          const interviewStart = blinkWindowStartRef.current;
          const blinkInFirst10s = blinkTimesRef.current.some(t =>
            t >= interviewStart && t <= interviewStart + 10000
          );
          if (!blinkInFirst10s) {
            if (
              lastReasonRef.current !== "No blink detected in first 10s" &&
              Date.now() > cooldownRef.current &&
              !userNotRealSentRef.current
            ) {
              lastReasonRef.current = "No blink detected in first 10s";
              setActivityLog((prev) => {
                // Only add if not already present
                if (prev.some(item => item.reason === "User might not be real (no blink detected in first 10s)")) {
                  return prev;
                }
                return [
                  { reason: "User might not be real (no blink detected in first 10s)", timestamp: Date.now() },
                  ...prev
                ];
              });
              (async () => {
                if (!user || !sessionDocId) return;
                const { doc, getDoc, setDoc, updateDoc } = await import("firebase/firestore");
                const sessionRef = doc(db, "users", user.uid, "interview_session", sessionDocId);
                const docSnap = await getDoc(sessionRef);
                if (!docSnap.exists()) {
                  await setDoc(sessionRef, {
                    sessionId: sessionDocId,
                    startTime: Date.now(),
                    events: [
                      { reason: "User might not be real (no blink detected in first 10s)", timestamp: Date.now() }
                    ]
                  });
                } else {
                  const data = docSnap.data();
                  const events = Array.isArray(data.events) ? data.events : [];
                  // Only add if not already present in Firestore
                  if (!events.some((e: any) => e.reason === "User might not be real (no blink detected in first 10s)")) {
                    await updateDoc(sessionRef, {
                      events: [
                        ...events,
                        { reason: "User might not be real (no blink detected in first 10s)", timestamp: Date.now() }
                      ]
                    });
                  }
                }
                userNotRealSentRef.current = true;
              })();
              cooldownRef.current = Date.now() + COOLDOWN_MS;
            }
          }
        } else if (
          lastReasonRef.current === "No blink detected in first 10s" &&
          (!interviewStarted || blinkWindowStartRef.current === null)
        ) {
          // If interview ends, clear suspicious message and reason
          setSuspicious("");
          lastReasonRef.current = "";
        }
        // If user blinks after 10s and suspicious message is still set, clear it
        if (
          interviewStarted &&
          blinkWindowStartRef.current &&
          Date.now() - blinkWindowStartRef.current > BLINK_NO_DETECT_MS &&
          blinkTimesRef.current.length > 0 &&
          lastReasonRef.current === "No blink detected in first 10s"
        ) {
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
        ctx.globalAlpha = 0.22;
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
              const sessionRef = getInterviewSessionDoc();
              if (sessionRef) {
                const docSnap = await getDoc(sessionRef);
                if (!docSnap.exists()) {
                  await setDoc(sessionRef, {
                    sessionId: sessionDocId,
                    startTime: Date.now(),
                    events: [
                      { reason: "No face detected for 5 seconds", timestamp: Date.now() }
                    ]
                  });
                } else {
                  const data = docSnap.data();
                  const events = Array.isArray(data.events) ? data.events : [];
                  await updateDoc(sessionRef, {
                    events: [
                      ...events,
                      { reason: "No face detected for 5 seconds", timestamp: Date.now() }
                    ]
                  });
                }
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
          // Simplest down detection: compare nose.y to fixed range
          let reason = "";
          if (nose.y > 0.65) reason = "Looking down";
          // Iris landmarks
          const leftIris = landmarks[468];
          const rightIris = landmarks[473];
            // Iris upward gaze detection
            // Compare iris y to upper/lower eyelid landmarks
            // For left eye: upper = 159, lower = 145
            // For right eye: upper = 386, lower = 374
            let eyeUpReason = "";
            const gazeSensitivity = 0.75; // Change this value to adjust all thresholds
            const leftEyeUpper = landmarks[159];
            const leftEyeLower = landmarks[145];
            const rightEyeUpper = landmarks[386];
            const rightEyeLower = landmarks[374];
            const leftUpDist = Math.abs(leftIris.y - leftEyeUpper.y);
            const leftDownDist = Math.abs(leftIris.y - leftEyeLower.y);
            const rightUpDist = Math.abs(rightIris.y - rightEyeUpper.y);
            const rightDownDist = Math.abs(rightIris.y - rightEyeLower.y);
            // All thresholds derived from gazeSensitivity
            const multiplier = gazeSensitivity;
            const maxDist = gazeSensitivity * 0.06;
            const minDiff = (1 - gazeSensitivity) * 0.02;
            if (leftUpDist < leftDownDist * multiplier && (leftDownDist - leftUpDist) > minDiff && leftUpDist < maxDist) {
              eyeUpReason = "Looking up (eyes)";
              console.log('looked up');
            } else if (rightUpDist < rightDownDist * multiplier && (rightDownDist - rightUpDist) > minDiff && rightUpDist < maxDist) {
              eyeUpReason = "Looking up (eyes)";
              console.log('looked up');
            }
            // Only log eye up if held for more than 2 seconds
            if (eyeUpReason === "Looking up (eyes)") {
              verticalGazeLostRef.current = null;
              if (
                verticalGazeStartRef.current &&
                verticalGazeStartRef.current.direction === eyeUpReason
              ) {
                const heldTime = Date.now() - verticalGazeStartRef.current.start;
                console.log(`Upward gaze held: ${heldTime}ms | leftUpDist: ${leftUpDist.toFixed(4)} | rightUpDist: ${rightUpDist.toFixed(4)}`);
                if (heldTime > 1000) {
                  reason = eyeUpReason;
                } else {
                  reason = "";
                }
              } else {
                verticalGazeStartRef.current = { direction: eyeUpReason, start: Date.now() };
                reason = "";
              }
            } else {
              // If gaze lost, start lost timer
              if (verticalGazeStartRef.current && verticalGazeLostRef.current === null) {
                verticalGazeLostRef.current = Date.now();
              }
              // If lost for more than 300ms, reset
              if (verticalGazeLostRef.current && Date.now() - verticalGazeLostRef.current > 300) {
                verticalGazeStartRef.current = null;
                verticalGazeLostRef.current = null;
              }
            }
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
              horizontalGazeStartRef.current &&
              horizontalGazeStartRef.current.direction === eyeGazeReason
            ) {
              // Already tracking this gaze
              if (Date.now() - horizontalGazeStartRef.current.start > 2000) {
                reason = eyeGazeReason;
              } else {
                reason = "";
              }
            } else {
              // Start tracking new gaze
              horizontalGazeStartRef.current = { direction: eyeGazeReason, start: Date.now() };
              reason = "";
            }
          } else {
            // Not looking left/right, reset timer
            horizontalGazeStartRef.current = null;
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
              const sessionRef = getInterviewSessionDoc();
              if (sessionRef) {
                const docSnap = await getDoc(sessionRef);
                if (!docSnap.exists()) {
                  await setDoc(sessionRef, {
                    sessionId: sessionDocId,
                    startTime: Date.now(),
                    events: [
                      { reason, timestamp: Date.now() }
                    ]
                  });
                } else {
                  const data = docSnap.data();
                  const events = Array.isArray(data.events) ? data.events : [];
                  await updateDoc(sessionRef, {
                    events: [
                      ...events,
                      { reason, timestamp: Date.now() }
                    ]
                  });
                }
              }
            })();
            cooldownRef.current = Date.now() + COOLDOWN_MS;
            verticalGazeStartRef.current = null;
            horizontalGazeStartRef.current = null;
          }
          // If a new suspicious event is detected, clear the blink warning immediately
          if (
            reason &&
            lastReasonRef.current === reason &&
            suspicious === "User might not be real (no blink detected in first 10s)"
          ) {
            setSuspicious(reason);
          }
          else if (!reason && lastReasonRef.current && lastReasonRef.current !== "No face detected for 5 seconds") {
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
              const sessionRef = getInterviewSessionDoc();
              if (sessionRef) {
                const docSnap = await getDoc(sessionRef);
                if (!docSnap.exists()) {
                  await setDoc(sessionRef, {
                    sessionId: sessionDocId,
                    startTime: Date.now(),
                    events: [
                      { reason: "Multiple faces detected", screenshot, timestamp: Date.now() }
                    ]
                  });
                } else {
                  const data = docSnap.data();
                  const events = Array.isArray(data.events) ? data.events : [];
                  await updateDoc(sessionRef, {
                    events: [
                      ...events,
                      { reason: "Multiple faces detected", screenshot, timestamp: Date.now() }
                    ]
                  });
                }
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
                    const sessionRef = doc(db, "users", user.uid, "interview_session", sessionDocId);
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
                    const sessionRef = doc(db, "users", user.uid, "interview_session", newSessionId);
                    await setDoc(sessionRef, {
                      sessionId: newSessionId,
                      startTime: Date.now(),
                      events: []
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
