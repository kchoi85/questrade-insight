import React from 'react';
import { AddIcon, RefreshIcon, SearchIcon } from '../components/common/icons.jsx';

const tickerRanges = ['1D', '3D', '1M', '3M', '6M', 'YTD', '1Y', '3Y', 'MAX'];
const tickerRangeValues = ['1d', '3d', '1mo', '3mo', '6mo', 'ytd', '1y', '3y', 'max'];

export function OverviewPage() {
  return (
    <section
      className="tab-panel active"
      id="tab-overview"
      role="tabpanel"
      aria-labelledby="tab-overview-button"
      data-tab-panel="overview"
    >
      <section className="grid kpi-grid" id="kpiGrid" />
      <MarketPulsePanel />
      <MarketMonitorPanel />
      <CockpitGrid />
    </section>
  );
}

function MarketPulsePanel() {
  return (
    <section className="panel section-panel">
      <div className="section-heading pulse-heading">
        <div>
          <h2>Market Pulse</h2>
          <div className="pulse-tabs" role="tablist" aria-label="Market pulse views">
            <button
              className="pulse-tab active"
              type="button"
              role="tab"
              aria-selected="true"
              data-pulse-mode="holdings"
            >
              Holdings
            </button>
            <button
              className="pulse-tab"
              type="button"
              role="tab"
              aria-selected="false"
              data-pulse-mode="lookup"
            >
              Ticker Lookup
            </button>
          </div>
        </div>
        <span id="marketPulseLabel" />
      </div>
      <div className="pulse-pin-tools" id="pulsePinTools">
        <input
          id="pulsePinInput"
          type="search"
          placeholder="Pin ticker"
          autoComplete="off"
          spellCheck="false"
          aria-label="Pin ticker to market pulse"
        />
        <button
          id="pulsePinButton"
          className="icon-button"
          type="button"
          aria-label="Pin ticker"
          title="Pin ticker"
        >
          <AddIcon />
        </button>
      </div>
      <TickerLookupControls />
      <div className="pulse-grid" id="marketPulse" />
    </section>
  );
}

function TickerLookupControls() {
  return (
    <div className="ticker-lookup-controls" id="tickerLookupControls" hidden>
      <div className="ticker-search">
        <input
          id="tickerLookupInput"
          type="search"
          placeholder="Search ticker"
          autoComplete="off"
          spellCheck="false"
          aria-label="Search ticker"
        />
        <button
          id="tickerLookupButton"
          className="icon-button"
          type="button"
          aria-label="Search ticker"
          title="Search ticker"
        >
          <SearchIcon />
        </button>
      </div>
      <div className="range-switcher" id="tickerRangeControls">
        {tickerRanges.map((label, index) => (
          <button
            key={label}
            type="button"
            className={index === 0 ? 'active' : ''}
            data-ticker-range={tickerRangeValues[index]}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

function MarketMonitorPanel() {
  return (
    <section className="panel section-panel monitor-panel">
      <div className="section-heading">
        <h2>Market Monitor</h2>
        <div className="monitor-heading-tools">
          <span id="monitorLabel">Live tape</span>
          <button
            id="monitorRefreshButton"
            className="icon-button"
            type="button"
            aria-label="Refetch latest market data"
            title="Refetch latest market data"
          >
            <RefreshIcon />
          </button>
          <div className="monitor-add">
            <input
              id="monitorSymbolInput"
              type="search"
              placeholder="Add ticker"
              autoComplete="off"
              spellCheck="false"
              aria-label="Add ticker to monitor"
            />
            <button
              id="monitorAddButton"
              className="icon-button"
              type="button"
              aria-label="Add ticker"
              title="Add ticker"
            >
              <AddIcon />
            </button>
          </div>
        </div>
      </div>
      <div className="monitor-grid" id="marketMonitor" />
    </section>
  );
}

function CockpitGrid() {
  return (
    <section className="cockpit-grid">
      <div className="panel section-panel allocation-panel">
        <div className="section-heading">
          <h2>Allocation Cockpit</h2>
          <span id="allocationCockpitLabel" />
        </div>
        <div className="donut-layout">
          <div className="donut-wrap" id="allocationDonut" />
          <div className="insight-list" id="allocationInsights" />
        </div>
      </div>

      <div className="panel section-panel">
        <div className="section-heading">
          <h2>Risk Console</h2>
          <span id="riskConsoleLabel" />
        </div>
        <div className="risk-console" id="riskConsole" />
      </div>
    </section>
  );
}
