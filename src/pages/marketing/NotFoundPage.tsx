import React from "react";
import { Container, LinkButton } from "../../components/marketing/primitives";
import { usePageMeta } from "../../components/marketing/usePageMeta";

export default function NotFoundPage() {
  usePageMeta({ title: "Page not found", description: "This page does not exist.", path: window.location.pathname, noindex: true });
  return (
    <Container className="flex min-h-[60vh] flex-col items-start justify-center gap-4 py-20">
      <p className="font-mono text-[13px] text-fg-subtle">404</p>
      <h1 className="text-[28px] font-semibold tracking-tight text-fg">This page does not exist</h1>
      <p className="max-w-md text-[15px] text-fg-muted">The link may be out of date. Try the home page or the product overview.</p>
      <div className="flex flex-wrap gap-3">
        <LinkButton to="/" variant="primary">Go home</LinkButton>
        <LinkButton to="/product">Product overview</LinkButton>
      </div>
    </Container>
  );
}
