import React from "react";
import AuthFlow, { type AuthFlowKind } from "../components/AuthFlow";

interface AuthPageProps {
  theme: "light" | "dark";
  onBackToLanding: () => void;
  initialFlow?: AuthFlowKind;
}

/**
 * Sign in / sign up / reset password / verify email. Navigation after success is handled by the
 * route guard (src/features/auth/Guard.tsx), which reacts to the Firebase session.
 */
export default function AuthPage({ theme, onBackToLanding, initialFlow }: AuthPageProps) {
  return <AuthFlow theme={theme} initialFlow={initialFlow} onBackToLanding={onBackToLanding} />;
}
