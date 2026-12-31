import React from 'react';
import { GlobalHeader } from '../components/chrome/GlobalHeader';
import { GlobalFooter } from '../components/chrome/GlobalFooter';
import { CreditsSection } from '../components/chrome/CreditsSection';

export const CreditsPage: React.FC = () => {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <GlobalHeader variant="public" />

      <main className="flex flex-1 flex-col items-center py-14 sm:py-20">
        <CreditsSection headingLevel="h1" />
      </main>

      <GlobalFooter />
    </div>
  );
};
