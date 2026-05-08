import React from 'react';

export function PortfolioPage() {
  return (
    <section
      className="tab-panel"
      id="tab-portfolio"
      role="tabpanel"
      aria-labelledby="tab-portfolio-button"
      data-tab-panel="portfolio"
      hidden
    >
      <section className="content-grid">
        <AllocationPanel
          title="Position Allocation"
          labelId="positionAllocationLabel"
          bodyId="positionBars"
        />
        <AllocationPanel
          title="Account Allocation"
          labelId="accountAllocationLabel"
          bodyId="accountBars"
        />
      </section>
      <PositionExposurePanel />
    </section>
  );
}

function AllocationPanel({ title, labelId, bodyId }) {
  return (
    <div className="panel section-panel">
      <div className="section-heading">
        <h2>{title}</h2>
        <span id={labelId} />
      </div>
      <div className="bar-list" id={bodyId} />
    </div>
  );
}

function PositionExposurePanel() {
  return (
    <section className="panel section-panel">
      <div className="section-heading">
        <h2>Position Exposure</h2>
        <span id="positionTableLabel" />
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Symbol</th>
              <th className="num">Quantity</th>
              <th className="num">Last</th>
              <th className="num">RTH Last</th>
              <th className="num">Extended Move</th>
              <th className="num">Market Value</th>
              <th className="num">Open P&amp;L</th>
              <th className="num">Weight</th>
              <th>Feed</th>
            </tr>
          </thead>
          <tbody id="positionTable" />
        </table>
      </div>
    </section>
  );
}
