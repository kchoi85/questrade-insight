import React from 'react';
import { useDashboardController } from '../../hooks/useDashboardController.js';
import { OverviewPage } from '../../pages/OverviewPage.jsx';
import { IntelligencePage } from '../../pages/IntelligencePage.jsx';
import { PortfolioPage } from '../../pages/PortfolioPage.jsx';
import { RefreshIcon } from '../common/icons.jsx';

export function DashboardShell() {
  useDashboardController();

  return (
    <main>
      <Topbar />
      <Hero />
      <section className="workspace">
        <WorkspaceSwitchboard />
        <OverviewPage />
        <IntelligencePage />
        <PortfolioPage />
      </section>
      <section className="panel note-panel">
        <strong>Private by design:</strong> token redemption and Questrade API
        calls happen on the local server. This page only receives normalized
        account, balance, and position data.
      </section>
    </main>
  );
}

function Topbar() {
  return (
    <nav className="topbar">
      <div>
        <span className="brand-mark" />
        <strong>Questrade Intelligence</strong>
      </div>
      <div className="topbar-actions">
        <div className="topbar-meta" id="topbarMeta">
          Local portfolio system
        </div>
        <div className="connection-hover">
          <button
            className="info-button"
            type="button"
            aria-label="Data connection details"
            aria-describedby="connectionPopover"
            title="Data connection"
          >
            i
          </button>
          <aside className="side-summary connection-popover" id="connectionPopover">
            <div>
              <h2>Data Connection</h2>
              <div className="status-line">
                <span className="status-dot" id="statusDot" />
                <strong id="statusLabel">Checking setup</strong>
              </div>
            </div>
            <div className="summary-list" id="connectionSummary" />
          </aside>
        </div>
      </div>
    </nav>
  );
}

function Hero() {
  return (
    <header>
      <section className="panel hero">
        <button
          className="hero-refresh"
          id="refreshButton"
          type="button"
          aria-label="Refresh data"
          title="Refresh data"
        >
          <RefreshIcon />
        </button>
        <div className="hero-copy">
          <div className="eyebrow">Institutional Portfolio Intelligence</div>
          <h1 id="mainHeader" />
          <p id="heroNarrative">
            Connect your Questrade token to turn this from a static snapshot
            into a living portfolio view.
          </p>
        </div>
        <div className="hero-metrics" id="heroMetrics" />
      </section>
    </header>
  );
}

function WorkspaceSwitchboard() {
  return (
    <div className="workspace-switchboard">
      <div className="switch-group">
        <span>Account</span>
        <div className="toolbar" id="accountTabs" />
      </div>
      <div className="switch-group">
        <span>View</span>
        <nav className="workspace-tablist" role="tablist" aria-label="Report sections">
          <button
            className="workspace-tab active"
            type="button"
            role="tab"
            aria-selected="true"
            aria-controls="tab-overview"
            id="tab-overview-button"
            data-tab="overview"
          >
            Overview
          </button>
          <button
            className="workspace-tab"
            type="button"
            role="tab"
            aria-selected="false"
            aria-controls="tab-intelligence"
            id="tab-intelligence-button"
            data-tab="intelligence"
          >
            Intelligence
          </button>
          <button
            className="workspace-tab"
            type="button"
            role="tab"
            aria-selected="false"
            aria-controls="tab-portfolio"
            id="tab-portfolio-button"
            data-tab="portfolio"
          >
            Portfolio
          </button>
        </nav>
      </div>
    </div>
  );
}
