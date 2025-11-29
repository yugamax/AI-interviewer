"use client";
import { useState } from "react";
import { signInWithEmailAndPassword } from "firebase/auth";
import { auth } from "@/lib/firebase";
import GoogleSignInButton from "./GoogleSignInButton";

export default function LoginPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-[#540863] via-[#92487A] to-[#E49BA6]">
      <div className="bg-[#FFD3D5] p-10 rounded-2xl shadow-2xl w-full max-w-md flex flex-col items-center border-2 border-white">
        <h2 className="text-3xl font-extrabold mb-6" style={{ color: '#540863', letterSpacing: '1px' }}>Login</h2>
        <GoogleSignInButton />
      </div>
    </div>
  );
}
