import React, { lazy } from "react";
import { Route, Routes } from "react-router-dom";
import MarketingLayout from "../../components/marketing/MarketingLayout";

/**
 * Public marketing site. Mounted at "/*" by App.tsx (lazily). Every page is its own chunk.
 * Must not import firebase or app-only modules: this is the public bundle.
 */
const HomePage = lazy(() => import("./HomePage"));
const ProductPage = lazy(() => import("./ProductPage"));
const EnterprisePage = lazy(() => import("./EnterprisePage"));
const SecurityPage = lazy(() => import("./SecurityPage"));
const PricingPage = lazy(() => import("./PricingPage"));
const DemoPage = lazy(() => import("./DemoPage"));
const ContactPage = lazy(() => import("./ContactPage"));
const StatusPage = lazy(() => import("./StatusPage"));
const PrivacyPage = lazy(() => import("./legal/PrivacyPage"));
const TermsPage = lazy(() => import("./legal/TermsPage"));
const NotFoundPage = lazy(() => import("./NotFoundPage"));
const SwitchIndexPage = lazy(() => import("./switch/SwitchIndexPage"));
const SwitchMemPage = lazy(() => import("./switch/SwitchMemPage"));
const SwitchEvernotePage = lazy(() => import("./switch/SwitchEvernotePage"));
const SwitchNotionPage = lazy(() => import("./switch/SwitchNotionPage"));
const SwitchAppleNotesPage = lazy(() => import("./switch/SwitchAppleNotesPage"));
const SwitchObsidianPage = lazy(() => import("./switch/SwitchObsidianPage"));

export default function MarketingRouter({
  theme,
  onSetTheme,
}: {
  theme: "light" | "dark";
  onSetTheme: (t: "light" | "dark" | "system") => void;
}) {
  return (
    <Routes>
      <Route element={<MarketingLayout theme={theme} onSetTheme={onSetTheme} />}>
        <Route index element={<HomePage />} />
        <Route path="product" element={<ProductPage />} />
        <Route path="enterprise" element={<EnterprisePage />} />
        <Route path="security" element={<SecurityPage />} />
        <Route path="pricing" element={<PricingPage />} />
        <Route path="demo" element={<DemoPage />} />
        <Route path="contact" element={<ContactPage />} />
        <Route path="status" element={<StatusPage />} />
        <Route path="privacy" element={<PrivacyPage />} />
        <Route path="terms" element={<TermsPage />} />
        <Route path="switch" element={<SwitchIndexPage />} />
        <Route path="switch/mem" element={<SwitchMemPage />} />
        <Route path="switch/evernote" element={<SwitchEvernotePage />} />
        <Route path="switch/notion" element={<SwitchNotionPage />} />
        <Route path="switch/apple-notes" element={<SwitchAppleNotesPage />} />
        <Route path="switch/obsidian" element={<SwitchObsidianPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
