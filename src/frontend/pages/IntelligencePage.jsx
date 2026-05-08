import React from 'react';

export function IntelligencePage() {
  return (
    <section
      className="tab-panel"
      id="tab-intelligence"
      role="tabpanel"
      aria-labelledby="tab-intelligence-button"
      data-tab-panel="intelligence"
      hidden
    >
      <section className="command-ribbon" id="decisionRibbon" />
      <BriefingGrid />
      <TrumpWatchPanel />
      <SentimentPanel />
      <NewsPanel />
    </section>
  );
}

function BriefingGrid() {
  return (
    <section className="briefing-grid">
      <div className="panel briefing-panel">
        <div className="section-heading">
          <h2>AI Market Brief</h2>
          <span id="briefingLabel">Building readout</span>
        </div>
        <div className="briefing-body" id="aiBrief" />
      </div>

      <div className="panel regime-panel">
        <div className="section-heading">
          <h2>VIX, Sentiment &amp; Vibe</h2>
          <span id="regimeLabel">Market regime</span>
        </div>
        <div className="regime-stack" id="marketRegime" />
      </div>
    </section>
  );
}

function TrumpWatchPanel() {
  return (
    <section className="panel section-panel trump-panel">
      <div className="section-heading">
        <h2>Trump Risk Watch</h2>
        <span id="trumpWatchLabel">Policy tape</span>
      </div>
      <div className="trump-watch-grid" id="trumpWatchGrid" />
    </section>
  );
}

function SentimentPanel() {
  return (
    <section className="panel section-panel sentiment-panel">
      <div className="section-heading">
        <h2>Market Sentiment Tape</h2>
        <span id="sentimentLabel">Yahoo market context</span>
      </div>
      <div className="sentiment-board" id="sentimentBoard" />
    </section>
  );
}

function NewsPanel() {
  return (
    <section className="panel section-panel news-panel">
      <div className="section-heading">
        <h2>News Flow</h2>
        <span id="newsLabel">Portfolio headlines</span>
      </div>
      <div className="news-grid" id="newsGrid" />
    </section>
  );
}
