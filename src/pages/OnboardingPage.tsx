import React from "react";
import OnboardingFlow from "../components/OnboardingFlow";

interface OnboardingPageProps {
  theme: "light" | "dark";
  /** Called with the path to open once onboarding is saved. */
  onComplete: (to: string) => void;
}

export default function OnboardingPage({ theme, onComplete }: OnboardingPageProps) {
  return <OnboardingFlow theme={theme} onComplete={onComplete} />;
}
