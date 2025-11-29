"use client";
import { GoogleAuthProvider, signInWithPopup } from "firebase/auth";
import { auth } from "@/lib/firebase";

export default function GoogleSignInButton() {
  const handleGoogleSignIn = async () => {
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
      window.location.href = "/";
    } catch (err: any) {
      alert("Google sign-in failed: " + err.message);
    }
  };

  return (
    <button
      onClick={handleGoogleSignIn}
      className="w-full bg-red-500 text-white p-2 rounded mt-2 flex items-center justify-center gap-2"
    >
      <svg width="20" height="20" viewBox="0 0 48 48"><g><path fill="#4285F4" d="M24 9.5c3.54 0 6.72 1.22 9.22 3.22l6.9-6.9C35.64 2.34 30.13 0 24 0 14.61 0 6.36 5.64 2.44 14.02l8.06 6.27C12.6 13.36 17.87 9.5 24 9.5z"/><path fill="#34A853" d="M46.1 24.5c0-1.54-.14-3.02-.39-4.45H24v8.41h12.45c-.54 2.92-2.18 5.39-4.65 7.06l7.23 5.62C42.98 37.36 46.1 31.46 46.1 24.5z"/><path fill="#FBBC05" d="M10.5 28.29c-1.13-3.36-1.13-6.93 0-10.29l-8.06-6.27C.82 15.36 0 19.55 0 24c0 4.45.82 8.64 2.44 12.27l8.06-6.27z"/><path fill="#EA4335" d="M24 46c6.13 0 11.64-2.34 15.9-6.41l-7.23-5.62c-2.01 1.35-4.59 2.13-8.67 2.13-6.13 0-11.4-3.86-13.5-9.29l-8.06 6.27C6.36 42.36 14.61 48 24 48z"/></g></svg>
      Sign in with Google
    </button>
  );
}
