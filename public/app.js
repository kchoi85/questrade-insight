const AUTO_REFRESH_MS = 60_000;
const TRUMP_WATCH_MS = 60_000;
const BALANCE_ANIMATION_MS = 900;
const MONITOR_SYMBOLS_KEY = 'questrade.monitorSymbols.v1';
const PULSE_PINS_KEY = 'questrade.pulsePins.v1';
const PULSE_ORDER_KEY = 'questrade.pulseOrder.v1';
const DEFAULT_MONITOR_SYMBOLS = ['^VIX', '^GSPC', '^IXIC', 'QQQ', 'IWM'];
const TICKER_RANGES = [
  '1d',
  '3d',
  '1mo',
  '3mo',
  '6mo',
  'ytd',
  '1y',
  '3y',
  'max',
];
const TICKER_RANGE_LABELS = {
  '1d': '1D',
  '3d': '3D',
  '1mo': '1M',
  '3mo': '3M',
  '6mo': '6M',
  ytd: 'YTD',
  '1y': '1Y',
  '3y': '3Y',
  max: 'MAX',
};

const state = {
  portfolio: null,
  intelligence: null,
  trumpWatch: null,
  intelligenceError: null,
  trumpWatchError: null,
  activeAccountId: 'all',
  refreshInFlight: false,
  trumpWatchInFlight: false,
  lastRefreshAt: null,
  lastTrumpWatchAt: null,
  autoRefreshEnabled: true,
  autoRefreshTimer: null,
  trumpWatchTimer: null,
  balanceValues: {},
  pulseMode: 'holdings',
  tickerLookup: null,
  tickerLookupError: null,
  tickerLookupInFlight: false,
  tickerLookupSymbol: '',
  tickerLookupRange: '1d',
  monitorSymbols: readStoredMonitorSymbols(),
  pulsePinnedSymbols: readStoredPulsePins(),
  pulseOrder: readStoredPulseOrder(),
  draggedMonitorSymbol: null,
  draggedPulseSymbol: null,
};

const fmtCurrency = new Intl.NumberFormat('en-CA', {
  style: 'currency',
  currency: 'CAD',
  maximumFractionDigits: 2,
});

const fmtNumber = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 4,
});

const fmtPct = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const colors = [
  '#35c653',
  '#64b5ff',
  '#43d9c6',
  '#f2b84b',
  '#8d7cff',
  '#ff4f73',
];

document
  .getElementById('refreshButton')
  .addEventListener('click', () => loadPortfolio({ preserveUi: true }));
setupWorkspaceTabs();
setupMarketPulseControls();
setupMarketMonitorControls();
setupPulseHoverTooltip();

loadPortfolio();
loadTrumpWatch({ silent: true });
startAutoRefresh();
startTrumpWatch();

async function loadPortfolio(options = {}) {
  const { preserveUi = false, silent = false } = options;
  if (state.refreshInFlight) return;
  state.refreshInFlight = true;

  if (!silent) setLoading();

  try {
    const previousAccountId = state.activeAccountId;
    const response = await fetch(`/api/portfolio?t=${Date.now()}`, {
      cache: 'no-store',
    });
    const payload = await response.json();

    if (!response.ok) {
      throw Object.assign(
        new Error(payload.error || 'Unable to load Questrade data.'),
        {
          setup: payload.setup,
          status: response.status,
        },
      );
    }

    state.portfolio = payload;
    if (!silent) {
      state.intelligence = null;
      state.intelligenceError = null;
    }
    state.intelligenceError = null;
    state.lastRefreshAt = new Date();
    state.activeAccountId =
      preserveUi && accountExists(payload, previousAccountId)
        ? previousAccountId
        : 'all';
    renderAll();
    await loadIntelligence({ silent });
    loadTrumpWatch({ silent: true });
  } catch (error) {
    renderError(error);
  } finally {
    state.refreshInFlight = false;
    renderRefreshStatus();
  }
}

async function loadIntelligence(options = {}) {
  if (!state.portfolio) return;
  const { silent = false } = options;

  if (!silent) renderIntelligence();

  try {
    ensureMonitorSymbols();
    const symbols = [
      ...new Set(
        [
          ...state.portfolio.all.positions.map((position) => position.symbol),
          ...state.monitorSymbols,
          ...state.pulsePinnedSymbols,
        ].filter(Boolean),
      ),
    ].join(',');
    const response = await fetch(
      `/api/intelligence?symbols=${encodeURIComponent(symbols)}&t=${Date.now()}`,
      {
        cache: 'no-store',
      },
    );
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || 'Unable to load market intelligence.');
    }

    state.intelligence = payload;
    state.intelligenceError = null;
  } catch (error) {
    state.intelligence = null;
    state.intelligenceError =
      error.message || 'Market intelligence unavailable.';
  }

  renderIntelligence();
}

async function loadTrumpWatch(options = {}) {
  if (state.trumpWatchInFlight) return;
  const { silent = false } = options;
  state.trumpWatchInFlight = true;

  if (!silent) renderTrumpWatch();

  try {
    const symbols = [
      ...new Set(
        state.portfolio?.all?.positions?.map((position) => position.symbol) ||
          [],
      ),
    ].join(',');
    const response = await fetch(
      `/api/trump-watch?symbols=${encodeURIComponent(symbols)}&t=${Date.now()}`,
      {
        cache: 'no-store',
      },
    );
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || 'Unable to load Trump watch.');
    }

    state.trumpWatch = payload;
    state.trumpWatchError = null;
    state.lastTrumpWatchAt = new Date();
  } catch (error) {
    state.trumpWatch = null;
    state.trumpWatchError = error.message || 'Trump watch unavailable.';
  } finally {
    state.trumpWatchInFlight = false;
    if (state.portfolio) {
      renderIntelligence();
      renderDecisionRibbon();
    } else {
      renderTrumpWatch();
    }
  }
}

function startAutoRefresh() {
  state.autoRefreshTimer = window.setInterval(() => {
    if (shouldAutoRefresh()) {
      loadPortfolio({ preserveUi: true, silent: true });
    }
    renderRefreshStatus();
  }, AUTO_REFRESH_MS);

  window.addEventListener('focus', () => {
    renderRefreshStatus();
    if (state.portfolio && shouldAutoRefresh()) {
      loadPortfolio({ preserveUi: true, silent: true });
    }
  });

  window.addEventListener('blur', renderRefreshStatus);
  document.addEventListener('visibilitychange', () => {
    renderRefreshStatus();
    if (state.portfolio && shouldAutoRefresh()) {
      loadPortfolio({ preserveUi: true, silent: true });
    }
  });
}

function startTrumpWatch() {
  state.trumpWatchTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      loadTrumpWatch({ silent: true });
    }
  }, TRUMP_WATCH_MS);

  window.addEventListener('focus', () => {
    if (document.visibilityState === 'visible') {
      loadTrumpWatch({ silent: true });
    }
  });
}

function shouldAutoRefresh() {
  return (
    state.autoRefreshEnabled &&
    document.visibilityState === 'visible' &&
    document.hasFocus()
  );
}

function setupWorkspaceTabs() {
  const tabs = [...document.querySelectorAll('[data-tab]')];
  const panels = [...document.querySelectorAll('[data-tab-panel]')];

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => activateWorkspaceTab(tab.dataset.tab));
    tab.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key))
        return;
      event.preventDefault();

      const nextIndex =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? tabs.length - 1
            : event.key === 'ArrowRight'
              ? (index + 1) % tabs.length
              : (index - 1 + tabs.length) % tabs.length;

      tabs[nextIndex].focus();
      activateWorkspaceTab(tabs[nextIndex].dataset.tab);
    });
  });

  function activateWorkspaceTab(name) {
    tabs.forEach((tab) => {
      const active = tab.dataset.tab === name;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });

    panels.forEach((panel) => {
      const active = panel.dataset.tabPanel === name;
      panel.classList.toggle('active', active);
      panel.hidden = !active;
    });

    fitMetricValues();
  }
}

function activateWorkspaceTab(name) {
  const tabs = [...document.querySelectorAll('[data-tab]')];
  const panels = [...document.querySelectorAll('[data-tab-panel]')];

  tabs.forEach((tab) => {
    const active = tab.dataset.tab === name;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  });

  panels.forEach((panel) => {
    const active = panel.dataset.tabPanel === name;
    panel.classList.toggle('active', active);
    panel.hidden = !active;
  });

  fitMetricValues();
}

function setupMarketPulseControls() {
  const marketPulse = document.getElementById('marketPulse');
  marketPulse?.addEventListener('click', (event) => {
    const removePin = event.target.closest('[data-pulse-unpin]');
    if (removePin) {
      event.stopPropagation();
      removePulsePin(removePin.dataset.pulseUnpin || '');
      return;
    }

    const button = event.target.closest('[data-pulse-lookup-symbol]');
    if (!button) return;

    const symbol = sanitizeSymbolInput(button.dataset.pulseLookupSymbol || '');
    if (!symbol) return;

    state.pulseMode = 'lookup';
    state.tickerLookupSymbol = symbol;
    loadTickerLookup({ force: true });
  });

  document.querySelectorAll('[data-pulse-mode]').forEach((button) => {
    button.addEventListener('click', () => {
      state.pulseMode = button.dataset.pulseMode || 'holdings';
      renderMarketPulse();

      if (
        state.pulseMode === 'lookup' &&
        !state.tickerLookup &&
        !state.tickerLookupInFlight
      ) {
        state.tickerLookupSymbol =
          state.tickerLookupSymbol || defaultLookupSymbol();
        loadTickerLookup();
      }
    });
  });

  const input = document.getElementById('tickerLookupInput');
  const button = document.getElementById('tickerLookupButton');
  const pinInput = document.getElementById('pulsePinInput');
  const pinButton = document.getElementById('pulsePinButton');
  const pin = () => {
    const symbol = sanitizeSymbolInput(pinInput?.value || '');
    if (!symbol) return;
    addPulsePin(symbol);
    if (pinInput) pinInput.value = '';
  };

  pinButton?.addEventListener('click', pin);
  pinInput?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    pin();
  });

  const search = () => {
    const symbol = sanitizeSymbolInput(
      input?.value || state.tickerLookupSymbol || defaultLookupSymbol(),
    );
    if (!symbol) return;

    state.pulseMode = 'lookup';
    state.tickerLookupSymbol = symbol;
    loadTickerLookup({ force: true });
  };

  button?.addEventListener('click', search);
  input?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    search();
  });

  document.querySelectorAll('[data-ticker-range]').forEach((rangeButton) => {
    rangeButton.addEventListener('click', () => {
      const range = rangeButton.dataset.tickerRange || '1d';
      if (!TICKER_RANGES.includes(range)) return;

      state.pulseMode = 'lookup';
      state.tickerLookupRange = range;
      state.tickerLookupSymbol =
        state.tickerLookupSymbol || defaultLookupSymbol();
      loadTickerLookup({ force: true });
    });
  });
}

function setupMarketMonitorControls() {
  const input = document.getElementById('monitorSymbolInput');
  const button = document.getElementById('monitorAddButton');
  const refreshButton = document.getElementById('monitorRefreshButton');
  const add = () => {
    const symbol = sanitizeSymbolInput(input?.value || '');
    if (!symbol) return;

    addMonitorSymbol(symbol);
    if (input) input.value = '';
  };

  button?.addEventListener('click', add);
  refreshButton?.addEventListener('click', () => {
    loadPortfolio({ preserveUi: true });
  });
  input?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    add();
  });
}

function setupPulseHoverTooltip() {
  const tooltip = document.createElement('div');
  tooltip.className = 'pulse-hover-tooltip';
  tooltip.setAttribute('aria-hidden', 'true');
  document.body.appendChild(tooltip);

  const hide = () => {
    tooltip.classList.remove('show');
    resetPulseHoverCards();
    const panel = document.querySelector('[data-ticker-price-panel]');
    const valueTarget = document.querySelector('[data-ticker-hover-price]');
    const labelTarget = document.querySelector('[data-ticker-hover-label]');
    if (panel && valueTarget && labelTarget) {
      valueTarget.textContent =
        panel.dataset.defaultPrice || valueTarget.textContent;
      labelTarget.textContent =
        panel.dataset.defaultLabel || labelTarget.textContent;
    }
  };

  document.addEventListener('pointermove', (event) => {
    const zone = event.target?.closest?.('.chart-hover-zone');
    const fallbackPulseChart = !zone
      ? event.target?.closest?.('.pulse-chart')
      : null;
    const fallbackHover = fallbackPulseChart
      ? pulseHoverFromChart(fallbackPulseChart, event)
      : null;

    if (!zone && !fallbackHover) {
      hide();
      return;
    }

    const title = zone?.dataset.tooltip || fallbackHover?.title || '';
    const [time, price] = title.split(' · ');
    const changeText = zone?.dataset.hoverChange || fallbackHover?.change || '';
    tooltip.innerHTML = `
      <span>${escapeHtml(time || 'Price')}</span>
      <strong>${escapeHtml(price || title)}</strong>
      ${changeText ? `<em>${escapeHtml(changeText)}</em>` : ''}
    `;
    tooltip.style.left = `${Math.min(window.innerWidth - 108, event.clientX + 12)}px`;
    tooltip.style.top = `${Math.max(10, event.clientY - 42)}px`;
    tooltip.classList.add('show');

    const chart = zone?.closest?.('.ticker-chart');
    if (chart) {
      const valueTarget = document.querySelector('[data-ticker-hover-price]');
      const labelTarget = document.querySelector('[data-ticker-hover-label]');
      if (valueTarget)
        valueTarget.textContent = zone.dataset.hoverPrice || price || title;
      if (labelTarget)
        labelTarget.textContent =
          zone.dataset.hoverLabel || time || 'Hovered price';
    }

    const pulseChart = zone?.closest?.('.pulse-chart') || fallbackPulseChart;
    if (pulseChart) {
      const card = pulseChart.closest('.pulse-card');
      const priceTarget = card?.querySelector('[data-pulse-hover-price]');
      const changeTarget = card?.querySelector('[data-pulse-hover-change]');
      const priceLabel = card?.querySelector('[data-pulse-price-label]');
      const changeLabel = card?.querySelector('[data-pulse-change-label]');
      const hoverPrice =
        zone?.dataset.hoverPrice || fallbackHover?.price || price || title;
      const hoverChange =
        zone?.dataset.hoverChange || fallbackHover?.change || '';
      const hoverLabel =
        zone?.dataset.hoverLabel ||
        fallbackHover?.label ||
        time ||
        'Hovered Price';
      const hoverTone = zone?.dataset.hoverTone || fallbackHover?.tone || '';
      if (priceTarget) priceTarget.textContent = hoverPrice;
      if (changeTarget) {
        changeTarget.textContent = hoverChange || changeTarget.textContent;
        changeTarget.className = hoverTone;
      }
      if (priceLabel) priceLabel.textContent = hoverLabel;
      if (changeLabel) changeLabel.textContent = 'Hovered Move';
    }
  });

  document.addEventListener('pointerdown', hide);
  document.addEventListener('scroll', hide, true);
}

function pulseHoverFromChart(chart, event) {
  try {
    const payload = JSON.parse(chart.dataset.pulseChart || '{}');
    const points = Array.isArray(payload.points) ? payload.points : [];
    if (points.length < 2) return null;

    const bounds = chart.getBoundingClientRect();
    const progress = Math.max(
      0,
      Math.min(1, (event.clientX - bounds.left) / Math.max(bounds.width, 1)),
    );
    const point = points[Math.round(progress * (points.length - 1))];
    const value = Number(point?.v);
    if (!Number.isFinite(value)) return null;

    const timestamp = point?.t || '';
    const reference = Number(payload.reference) || Number(points[0]?.v) || 0;
    const change = reference ? value - reference : 0;
    const changePct = reference ? ratio(change, reference) : 0;

    return {
      title: formatChartTitle(timestamp, value, 'USD'),
      price: lookupMoney(value, 'USD'),
      change: reference
        ? `${signedMoney(change)} (${fmtPct.format(changePct)}%)`
        : 'No reference',
      label: timestamp ? formatHourLabel(timestamp) : 'Hovered Price',
      tone: signedClass(change),
    };
  } catch {
    return null;
  }
}

function resetPulseHoverCards() {
  document.querySelectorAll('[data-pulse-hover-price]').forEach((target) => {
    target.textContent = target.dataset.defaultPrice || target.textContent;
  });
  document.querySelectorAll('[data-pulse-hover-change]').forEach((target) => {
    target.textContent = target.dataset.defaultChange || target.textContent;
    target.className = target.dataset.defaultTone || '';
  });
  document.querySelectorAll('[data-pulse-price-label]').forEach((target) => {
    target.textContent = target.dataset.defaultLabel || 'Last Price';
  });
  document.querySelectorAll('[data-pulse-change-label]').forEach((target) => {
    target.textContent = target.dataset.defaultLabel || 'Day Move';
  });
}

async function loadTickerLookup(options = {}) {
  const { force = false } = options;
  const symbol = sanitizeSymbolInput(
    state.tickerLookupSymbol || defaultLookupSymbol(),
  );
  const range = TICKER_RANGES.includes(state.tickerLookupRange)
    ? state.tickerLookupRange
    : '1d';

  if (!symbol || state.tickerLookupInFlight) {
    renderMarketPulse();
    return;
  }

  if (
    !force &&
    state.tickerLookup?.symbol === symbol &&
    state.tickerLookup?.range === range
  ) {
    renderMarketPulse();
    return;
  }

  state.tickerLookupSymbol = symbol;
  state.tickerLookupRange = range;
  state.tickerLookupInFlight = true;
  state.tickerLookupError = null;
  renderMarketPulse();

  try {
    const response = await fetch(
      `/api/ticker?symbol=${encodeURIComponent(symbol)}&range=${encodeURIComponent(range)}&t=${Date.now()}`,
      { cache: 'no-store' },
    );
    const payload = await response.json();

    if (!response.ok) {
      const message =
        payload.error === 'API route not found'
          ? 'Ticker lookup needs the updated local server. Restart the dashboard so the new market data route is available.'
          : payload.error || `No market data returned for ${symbol}.`;
      throw new Error(message);
    }

    state.tickerLookup = payload;
    state.tickerLookupError = null;
  } catch (error) {
    state.tickerLookup = null;
    state.tickerLookupError =
      error.message || 'Ticker details could not be loaded.';
  } finally {
    state.tickerLookupInFlight = false;
    renderMarketPulse();
  }
}

function addMonitorSymbol(rawSymbol) {
  const symbol = sanitizeSymbolInput(rawSymbol);
  if (!symbol) return;

  ensureMonitorSymbols();
  if (!state.monitorSymbols.includes(symbol)) {
    state.monitorSymbols = [...state.monitorSymbols, symbol].slice(0, 24);
    saveMonitorSymbols();
  }

  renderMarketMonitor();
  if (state.portfolio) loadIntelligence({ silent: true });
}

function removeMonitorSymbol(symbol) {
  const cleanSymbol = sanitizeSymbolInput(symbol);
  state.monitorSymbols = state.monitorSymbols.filter(
    (item) => item !== cleanSymbol,
  );
  saveMonitorSymbols();
  renderMarketMonitor();
  if (state.portfolio) loadIntelligence({ silent: true });
}

function addPulsePin(rawSymbol) {
  const symbol = sanitizeSymbolInput(rawSymbol);
  if (!symbol || symbol.startsWith('^')) return;
  if (!state.pulsePinnedSymbols.includes(symbol)) {
    state.pulsePinnedSymbols = [...state.pulsePinnedSymbols, symbol].slice(
      0,
      12,
    );
    savePulsePins();
  }
  addMonitorSymbol(symbol);
  renderMarketPulse();
}

function removePulsePin(symbol) {
  const cleanSymbol = sanitizeSymbolInput(symbol);
  state.pulsePinnedSymbols = state.pulsePinnedSymbols.filter(
    (item) => item !== cleanSymbol,
  );
  savePulsePins();
  renderMarketPulse();
}

function reorderMonitorSymbol(fromSymbol, toSymbol) {
  const from = sanitizeSymbolInput(fromSymbol);
  const to = sanitizeSymbolInput(toSymbol);
  if (!from || !to || from === to) return;

  const symbols = [...state.monitorSymbols];
  const fromIndex = symbols.indexOf(from);
  const toIndex = symbols.indexOf(to);
  if (fromIndex < 0 || toIndex < 0) return;

  const [item] = symbols.splice(fromIndex, 1);
  symbols.splice(toIndex, 0, item);
  state.monitorSymbols = symbols;
  saveMonitorSymbols();
  renderMarketMonitor();
}

function wirePulseCardControls() {
  const target = document.getElementById('marketPulse');
  if (!target || state.pulseMode !== 'holdings') return;

  target.querySelectorAll('[data-pulse-symbol]').forEach((card) => {
    card.addEventListener('dragstart', (event) => {
      state.draggedPulseSymbol = card.dataset.pulseSymbol || '';
      card.classList.add('dragging');
      event.dataTransfer?.setData('text/plain', state.draggedPulseSymbol);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });

    card.addEventListener('dragend', () => {
      state.draggedPulseSymbol = null;
      card.classList.remove('dragging');
      target
        .querySelectorAll('.drag-over')
        .forEach((item) => item.classList.remove('drag-over'));
    });

    card.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (card.dataset.pulseSymbol !== state.draggedPulseSymbol) {
        card.classList.add('drag-over');
      }
    });

    card.addEventListener('dragleave', () => {
      card.classList.remove('drag-over');
    });

    card.addEventListener('drop', (event) => {
      event.preventDefault();
      card.classList.remove('drag-over');
      const from =
        event.dataTransfer?.getData('text/plain') ||
        state.draggedPulseSymbol ||
        '';
      reorderPulseSymbol(from, card.dataset.pulseSymbol || '');
    });
  });
}

function sortPulsePositions(positions) {
  const knownSymbols = positions.map((position) =>
    sanitizeSymbolInput(position.symbol),
  );
  const saved = state.pulseOrder.filter((symbol) =>
    knownSymbols.includes(symbol),
  );
  const newSymbols = knownSymbols.filter((symbol) => !saved.includes(symbol));
  const order = new Map(
    [...saved, ...newSymbols].map((symbol, index) => [symbol, index]),
  );
  return positions.slice().sort((a, b) => {
    const aOrder =
      order.get(sanitizeSymbolInput(a.symbol)) ?? Number.MAX_SAFE_INTEGER;
    const bOrder =
      order.get(sanitizeSymbolInput(b.symbol)) ?? Number.MAX_SAFE_INTEGER;
    return aOrder - bOrder;
  });
}

function reorderPulseSymbol(fromSymbol, toSymbol) {
  const from = sanitizeSymbolInput(fromSymbol);
  const to = sanitizeSymbolInput(toSymbol);
  if (!from || !to || from === to) return;

  const visibleSymbols = [
    ...document.querySelectorAll('[data-pulse-symbol]'),
  ].map((card) => sanitizeSymbolInput(card.dataset.pulseSymbol));
  const symbols = [
    ...state.pulseOrder.filter((symbol) => !visibleSymbols.includes(symbol)),
    ...visibleSymbols,
  ];
  const fromIndex = symbols.indexOf(from);
  const toIndex = symbols.indexOf(to);
  if (fromIndex < 0 || toIndex < 0) return;

  const [item] = symbols.splice(fromIndex, 1);
  symbols.splice(toIndex, 0, item);
  state.pulseOrder = [...new Set(symbols.filter(Boolean))];
  savePulseOrder();
  renderMarketPulse();
}

function setLoading() {
  setConnection('loading', 'Loading portfolio data');
  document.getElementById('heroMetrics').innerHTML = skeletonMetrics();
  document.getElementById('kpiGrid').innerHTML = skeletonMetrics();
  document.getElementById('aiBrief').innerHTML = emptyState(
    'Building the daily market brief.',
  );
  document.getElementById('marketRegime').innerHTML = emptyState(
    'Loading volatility and index signals.',
  );
  document.getElementById('newsGrid').innerHTML = emptyState(
    'Scanning portfolio headlines.',
  );
  document.getElementById('trumpWatchGrid').innerHTML = emptyState(
    'Checking Trump policy tape.',
  );
  document.getElementById('sentimentBoard').innerHTML = emptyState(
    'Reading Yahoo market tape.',
  );
  document.getElementById('marketMonitor').innerHTML = emptyState(
    'Loading market monitor.',
  );
}

function renderAll() {
  renderConnection();
  renderHero();
  renderTabs();
  renderDecisionRibbon();
  renderLaunchpad();
  renderIntelligence();
  renderTrumpWatch();
  renderKpis();
  renderCockpit();
  renderMarketPulse();
  renderBars();
  renderPositionTable();
  fitMetricValues();
  animateBalanceValues();
}

function renderConnection() {
  const portfolio = state.portfolio;
  const cache = portfolio.cache || {};
  setConnection(
    cache.status === 'stale' ? 'loading' : 'ready',
    cache.status === 'stale'
      ? 'Using cached portfolio'
      : 'Connected to Questrade',
  );
  renderRefreshStatus();
  const rows = [
    ['Updated', formatTimeOnly(portfolio.generatedAt)],
    ['Accounts', portfolio.all.accountCount],
    ['Positions', portfolio.all.positionCount],
  ];
  if (cache.status === 'stale') {
    rows.push(['Cache', relativeDate(cache.savedAt || portfolio.generatedAt)]);
    rows.push(['Reason', 'Questrade rate limit']);
  }
  document.getElementById('connectionSummary').innerHTML = rows
    .map(summaryRow)
    .join('');
}

function renderRefreshStatus() {
  const target = document.getElementById('topbarMeta');
  if (!target) return;

  const refreshButton = document.getElementById('refreshButton');
  refreshButton?.classList.toggle('refreshing', state.refreshInFlight);
  if (refreshButton) refreshButton.disabled = state.refreshInFlight;
  const monitorRefreshButton = document.getElementById('monitorRefreshButton');
  monitorRefreshButton?.classList.toggle('refreshing', state.refreshInFlight);
  if (monitorRefreshButton)
    monitorRefreshButton.disabled = state.refreshInFlight;

  const focusLabel = shouldAutoRefresh()
    ? 'auto-refresh active'
    : 'auto-refresh paused';
  const refreshLabel = state.refreshInFlight
    ? 'refreshing now'
    : state.portfolio?.cache?.status === 'stale'
      ? `cached snapshot · ${state.portfolio.cache.message || 'rate limit'}`
      : state.lastRefreshAt
        ? `Last refresh ${formatTimeOnly(state.lastRefreshAt)}`
        : state.portfolio?.generatedAt
          ? `Last refresh ${formatTimeOnly(state.portfolio.generatedAt)}`
          : 'waiting for first refresh';

  target.textContent = `${refreshLabel} · ${focusLabel} · every 30s`;
}

function renderIntelligence() {
  if (!state.portfolio) return;

  if (state.intelligenceError) {
    document.getElementById('briefingLabel').textContent =
      'Portfolio-only mode';
    document.getElementById('regimeLabel').textContent =
      'External data unavailable';
    document.getElementById('newsLabel').textContent = 'News unavailable';
    document.getElementById('sentimentLabel').textContent = 'Portfolio-only';
    document.getElementById('aiBrief').innerHTML = localBriefMarkup(
      buildPortfolioOnlyBrief(),
    );
    document.getElementById('marketRegime').innerHTML = emptyState(
      state.intelligenceError,
    );
    document.getElementById('newsGrid').innerHTML = emptyState(
      'Market news could not be loaded from this machine.',
    );
    document.getElementById('sentimentBoard').innerHTML =
      portfolioOnlySentimentMarkup();
    renderTrumpWatch();
    renderLaunchpad();
    renderMarketPulse();
    return;
  }

  if (!state.intelligence) {
    document.getElementById('briefingLabel').textContent =
      'Loading market context';
    document.getElementById('regimeLabel').textContent = 'VIX pending';
    document.getElementById('newsLabel').textContent = 'Scanning';
    document.getElementById('sentimentLabel').textContent =
      'Loading Yahoo tape';
    document.getElementById('aiBrief').innerHTML = emptyState(
      'Combining portfolio exposure with VIX, indices, and headlines.',
    );
    document.getElementById('marketRegime').innerHTML = emptyState(
      'Loading market data.',
    );
    document.getElementById('newsGrid').innerHTML =
      emptyState('Loading headlines.');
    document.getElementById('sentimentBoard').innerHTML = emptyState(
      'Loading VIX, index trend, and risk appetite.',
    );
    renderTrumpWatch();
    renderLaunchpad();
    return;
  }

  const brief = buildIntelligenceBrief();
  document.getElementById('briefingLabel').textContent =
    `Generated ${formatDateTime(state.intelligence.generatedAt)}`;
  document.getElementById('regimeLabel').textContent = brief.vibe;
  document.getElementById('newsLabel').textContent =
    `${state.intelligence.news.length} headlines`;
  document.getElementById('sentimentLabel').textContent = 'Fetched from Yahoo';
  document.getElementById('aiBrief').innerHTML = localBriefMarkup(brief);
  document.getElementById('marketRegime').innerHTML = regimeMarkup(brief);
  document.getElementById('newsGrid').innerHTML = newsMarkup(
    state.intelligence.news,
  );
  document.getElementById('sentimentBoard').innerHTML = sentimentMarkup(brief);
  renderTrumpWatch();
  renderLaunchpad();
  renderMarketPulse();
}

function renderTrumpWatch() {
  const label = document.getElementById('trumpWatchLabel');
  const target = document.getElementById('trumpWatchGrid');
  if (!label || !target) return;

  if (state.trumpWatchError) {
    label.textContent = 'Source unavailable';
    target.innerHTML = emptyState(state.trumpWatchError);
    return;
  }

  if (!state.trumpWatch) {
    label.textContent = state.trumpWatchInFlight
      ? 'Checking sources'
      : 'Monitoring policy tape';
    target.innerHTML = emptyState(
      'Trump posts and policy headlines appear here as soon as the monitor has a signal.',
    );
    return;
  }

  const items = state.trumpWatch.items || [];
  const summary = state.trumpWatch.summary || {
    label: 'Quiet',
    tone: 'green',
    text: 'No high-signal Trump policy item is on the tape.',
    detail: 'Keep normal market and portfolio alerts in focus.',
  };

  label.textContent = `${formatTimeOnly(state.trumpWatch.generatedAt)} · ${items.length} signal${items.length === 1 ? '' : 's'}`;
  target.innerHTML = `
    <div class="trump-watch-hero ${summary.tone}">
      <div>
        <span>${escapeHtml(summary.label)}</span>
        <strong>${escapeHtml(summary.text)}</strong>
        <p>${escapeHtml(summary.detail)}</p>
      </div>
      <div class="trump-watch-poll">
        <span>Poll</span>
        <strong>${state.trumpWatch.pollingSeconds || Math.round(TRUMP_WATCH_MS / 1000)}s</strong>
      </div>
    </div>
    <div class="trump-watch-list">
      ${
        items.length
          ? items.slice(0, 6).map(trumpWatchItem).join('')
          : emptyState('No market-moving Trump policy signal right now.')
      }
    </div>
  `;
}

function renderHero() {
  const { all } = state.portfolio;
  const cashRatio = ratio(all.cash, all.totalEquity);
  const investedRatio = ratio(all.marketValue, all.totalEquity);
  const pnl = portfolioPnlSummary(all, all.positions);

  document.getElementById('heroNarrative').textContent =
    state.portfolio.cache?.status === 'stale'
      ? state.portfolio.cache.message ||
        'Questrade rate limit reached, so this view is using the last successful portfolio snapshot.'
      : all.accountCount === 0
        ? 'The Questrade connection worked, but no accounts were returned for this token.'
        : `Cash is ${fmtPct.format(cashRatio)}% of equity and invested exposure is ${fmtPct.format(investedRatio)}%.`;

  document.getElementById('mainHeader').innerHTML = animatedCurrency(
    'all.totalEquity',
    all.totalEquity,
  );

  document.getElementById('heroMetrics').innerHTML = [
    [
      "Today's P&L",
      signedMoney(pnl.today),
      `${signedPct(pnl.todayPct)} of equity`,
      signedClass(pnl.today),
    ],
    [
      'Total P&L',
      signedMoneyOrDash(pnl.total),
      `${signedPctOrDash(pnl.totalPct)} simple return`,
      signedClass(pnl.total),
    ],
    [
      'Open P&L',
      signedMoney(pnl.open),
      'Position-level sum',
      signedClass(pnl.open),
    ],
    [
      'Cash Available',
      animatedCurrency('all.cash', all.cash),
      `${fmtPct.format(cashRatio)}% of equity`,
    ],
  ]
    .map(metric)
    .join('');
}

function renderDecisionRibbon() {
  if (!state.portfolio) return;

  const account = currentAccount();
  const positions = currentPositions()
    .slice()
    .sort((a, b) => b.currentMarketValue - a.currentMarketValue);
  const pnl = portfolioPnlSummary(account, positions);
  const cashPct = ratio(account.cash, account.totalEquity);
  const top = positions[0];
  const topWeight = top
    ? ratio(top.currentMarketValue, account.totalEquity)
    : 0;
  const marketTone = state.intelligence
    ? buildIntelligenceBrief().tone
    : 'Loading';
  const accountAdvice =
    state.activeAccountId === 'all'
      ? buildAggregateAdvice()
      : buildAccountAdvice(account);
  const watch = top
    ? `${top.symbol} (${fmtPct.format(topWeight)}% of equity)`
    : 'No open position';
  const avoid =
    cashPct < 8
      ? 'Do not add blind because cash is too thin to average down casually.'
      : 'Do not chase; let levels come to you before adding risk.';
  const marketRead = state.intelligence
    ? `Market mood is ${marketTone.toLowerCase()} from VIX, index tape, and portfolio tone.`
    : 'Market mood is still loading from external context.';

  document.getElementById('decisionRibbon').innerHTML = `
    <article class="decision-summary ${accountAdvice.tone}">
      <span>Account Summary</span>
      <p>
        <strong>${escapeHtml(accountAdvice.action)}.</strong>
        ${escapeHtml(accountAdvice.rationale)}
        ${escapeHtml(avoid)}
        Watch ${escapeHtml(watch)}${top ? `; its open P&L contribution is ${escapeHtml(signedMoney(top.openPnl))}.` : '.'}
        ${escapeHtml(marketRead)}
        Today's P&L is <strong class="${signedClass(pnl.today)}">${escapeHtml(signedMoney(pnl.today))}</strong>
        (${escapeHtml(signedPct(pnl.todayPct))}); open P&L is
        <strong class="${signedClass(pnl.open)}">${escapeHtml(signedMoney(pnl.open))}</strong>, and total P&L is
        <strong class="${signedClass(pnl.total)}">${escapeHtml(signedMoneyOrDash(pnl.total))}</strong>
        (${escapeHtml(signedPctOrDash(pnl.totalPct))} simple return).
      </p>
    </article>
  `;
}

function renderLaunchpad() {
  renderMarketMonitor();
}

function renderMarketMonitor() {
  const target = document.getElementById('marketMonitor');
  if (!target) return;

  ensureMonitorSymbols();
  const market = state.intelligence?.market || [];
  const positions = state.portfolio?.all?.positions || [];
  const rows = state.monitorSymbols.map((symbol) => {
    const marketItem = market.find((item) => item.symbol === symbol);
    if (marketItem) {
      return {
        ...marketItem,
        type: positions.some((position) => position.symbol === symbol)
          ? 'Holding'
          : marketItem.type,
      };
    }

    const position = positions.find((item) => item.symbol === symbol);
    if (position) {
      return {
        symbol: position.symbol,
        label: position.symbol,
        type: 'Holding',
        price: quoteSnapshot(position).last,
        change: position.openPnl,
        changePct: ratio(
          position.openPnl,
          Math.max(position.currentMarketValue - position.openPnl, 1),
        ),
        closes: [],
      };
    }

    return {
      symbol,
      label: symbol,
      type: symbol.startsWith('^') ? 'Index' : 'Ticker',
      price: 0,
      change: 0,
      changePct: 0,
      closes: [],
      timestamps: [],
    };
  });

  const label = document.getElementById('monitorLabel');
  if (label) {
    const freshness =
      state.lastRefreshAt ||
      state.intelligence?.generatedAt ||
      state.portfolio?.generatedAt;
    label.textContent = rows.length
      ? `${rows.length} tracked · latest ${formatTimeOnly(freshness)}`
      : 'Add rows';
  }

  const refreshButton = document.getElementById('monitorRefreshButton');
  refreshButton?.classList.toggle('refreshing', state.refreshInFlight);
  if (refreshButton) refreshButton.disabled = state.refreshInFlight;

  target.innerHTML = rows.length
    ? rows.map(monitorRow).join('')
    : emptyState('Add tickers to build a custom monitor.');
  wireMonitorRowControls();
}

function monitorRow(item) {
  const change = Number(item.change) || 0;
  const changePct = Number(item.changePct) || 0;
  const tone = signedClass(change || changePct) || 'blue';
  const spark = sparkline(
    item.closes || [],
    change >= 0 ? 'green' : 'red',
    item.timestamps || [],
  );
  const kind =
    item.type ||
    (item.symbol?.startsWith('^')
      ? 'Index'
      : item.symbol?.length <= 4
        ? 'Ticker'
        : 'Signal');
  const signal =
    Math.abs(changePct) >= 4
      ? 'High velocity'
      : Math.abs(changePct) >= 1.5
        ? 'Active'
        : 'Watching';
  const price = item.symbol?.startsWith('^')
    ? fmtNumber.format(item.price || 0)
    : moneyUsd(item.price || 0);
  const symbol = escapeHtml(item.symbol || '');

  return `
    <article class="monitor-row ${tone}" draggable="true" data-monitor-symbol="${symbol}">
      <button class="monitor-grip" type="button" aria-label="Drag ${symbol}" title="Drag row">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 5h.01" />
          <path d="M9 12h.01" />
          <path d="M9 19h.01" />
          <path d="M15 5h.01" />
          <path d="M15 12h.01" />
          <path d="M15 19h.01" />
        </svg>
      </button>
      <div class="monitor-identity">
        <span class="monitor-badge">${escapeHtml(
          String(item.symbol || '--')
            .replace(/^\^/, '')
            .slice(0, 3),
        )}</span>
        <div>
          <strong>${escapeHtml(item.label || item.symbol)}</strong>
          <span>${escapeHtml(item.symbol)} · ${escapeHtml(kind)}</span>
        </div>
      </div>
      <div class="monitor-price"><span>Last</span><strong>${escapeHtml(price)}</strong></div>
      <div class="monitor-change"><span>Move</span><strong class="${tone}">${signedPct(changePct)}</strong></div>
      <div class="monitor-spark">${spark}</div>
      <div class="monitor-signal ${tone}">${escapeHtml(signal)}</div>
      <button class="monitor-remove" type="button" data-monitor-remove="${symbol}" aria-label="Remove ${symbol}" title="Remove row">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      </button>
    </article>
  `;
}

function wireMonitorRowControls() {
  const target = document.getElementById('marketMonitor');
  if (!target) return;

  target.querySelectorAll('[data-monitor-remove]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      removeMonitorSymbol(button.dataset.monitorRemove || '');
    });
  });

  target.querySelectorAll('[data-monitor-symbol]').forEach((row) => {
    row.addEventListener('dragstart', (event) => {
      state.draggedMonitorSymbol = row.dataset.monitorSymbol || '';
      row.classList.add('dragging');
      event.dataTransfer?.setData('text/plain', state.draggedMonitorSymbol);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });

    row.addEventListener('dragend', () => {
      state.draggedMonitorSymbol = null;
      row.classList.remove('dragging');
      target
        .querySelectorAll('.drag-over')
        .forEach((item) => item.classList.remove('drag-over'));
    });

    row.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (row.dataset.monitorSymbol !== state.draggedMonitorSymbol) {
        row.classList.add('drag-over');
      }
    });

    row.addEventListener('dragleave', () => {
      row.classList.remove('drag-over');
    });

    row.addEventListener('drop', (event) => {
      event.preventDefault();
      row.classList.remove('drag-over');
      const from =
        event.dataTransfer?.getData('text/plain') ||
        state.draggedMonitorSymbol ||
        '';
      reorderMonitorSymbol(from, row.dataset.monitorSymbol || '');
    });
  });
}

function sparkline(values, tone, timestamps = []) {
  const pointsData = values
    .map((value, index) => ({
      value: Number(value),
      timestamp: timestamps[index],
    }))
    .filter((point) => Number.isFinite(point.value));

  if (pointsData.length < 2) {
    return '<span class="spark-placeholder"></span>';
  }

  const nums = pointsData.map((point) => point.value);
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const range = max - min || 1;
  const coords = pointsData.map((point, index) => {
    const x =
      pointsData.length === 1 ? 0 : (index / (pointsData.length - 1)) * 90;
    const y = 30 - (((point.value - min) / range) * 26 + 2);
    return { ...point, x, y };
  });
  const points = coords
    .map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`)
    .join(' ');
  const hoverPoints = coords
    .map((point) => {
      const title = formatChartTitle(point.timestamp, point.value, 'USD');
      return `
        <circle class="chart-hover-point" cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="4">
          <title>${escapeHtml(title)}</title>
        </circle>
      `;
    })
    .join(' ');

  return `
    <svg viewBox="0 0 90 32" class="hover-chart" aria-label="Hourly price action sparkline">
      <polyline class="${tone}" points="${points}"></polyline>
      ${hoverPoints}
    </svg>
  `;
}

function buildAggregateAdvice() {
  const accounts = state.portfolio.accounts || [];
  const advice = accounts.map(buildAccountAdvice);
  const urgent = advice.find(
    (item) =>
      item.action === 'Rebalance / Trim Risk' ||
      item.action === 'Do Not Add Yet',
  );
  if (urgent) return urgent;

  const constructive = advice.find(
    (item) => item.action === 'Selective Add' || item.action === 'Hold Winners',
  );
  if (constructive) {
    return {
      ...constructive,
      rationale: `Best portfolio-wide posture comes from ${constructive.account.type || constructive.account.number}: ${constructive.rationale}`,
    };
  }

  return {
    action: 'Hold / Monitor',
    tone: 'blue',
    rationale:
      'No account is screaming for action; manage alerts and let the tape confirm.',
  };
}

function buildPortfolioOnlyBrief() {
  const portfolio = state.portfolio;
  const positions = portfolio.all.positions
    .slice()
    .sort((a, b) => b.currentMarketValue - a.currentMarketValue);
  const openPnl = positions.reduce(
    (sum, position) => sum + position.openPnl,
    0,
  );
  const pnlPct = ratio(openPnl, portfolio.all.totalEquity);
  const cashPct = ratio(portfolio.all.cash, portfolio.all.totalEquity);
  const trumpRisk = topTrumpRisk();

  return {
    vibe: 'Portfolio-only readout',
    tone: openPnl >= 0 ? 'Constructive' : 'Defensive',
    vix: null,
    headline: `${positions.length} concentrated holdings with ${signedMoney(openPnl)} open P&L today.`,
    whatToDo: [
      cashPct < 10
        ? 'Prioritize liquidity before adding risk.'
        : 'Cash buffer is meaningful; plan entries rather than chasing moves.',
      positions[0]
        ? `Watch ${positions[0].symbol}, because it is the largest driver of account equity.`
        : 'No open positions to size.',
      trumpRisk
        ? `Trump watch is ${trumpRisk.priority.toLowerCase()}: ${trumpRisk.title}`
        : 'No high-signal Trump policy item is on the tape.',
      'Set price alerts around today’s high/low and decide actions before the market gets noisy.',
    ],
    howTodayWent: [
      `Portfolio open P&L is ${signedMoney(openPnl)}, or ${fmtPct.format(pnlPct)}% of equity.`,
      `Cash is ${fmtPct.format(cashPct)}% of equity.`,
      positions[0]
        ? `Largest exposure is ${positions[0].symbol} at ${fmtPct.format(ratio(positions[0].currentMarketValue, portfolio.all.totalEquity))}% of equity.`
        : 'No largest exposure available.',
    ],
    signals: [],
  };
}

function buildIntelligenceBrief() {
  const portfolio = state.portfolio;
  const intel = state.intelligence;
  const positions = portfolio.all.positions
    .slice()
    .sort((a, b) => b.currentMarketValue - a.currentMarketValue);
  const openPnl = positions.reduce(
    (sum, position) => sum + position.openPnl,
    0,
  );
  const pnlPct = ratio(openPnl, portfolio.all.totalEquity);
  const cashPct = ratio(portfolio.all.cash, portfolio.all.totalEquity);
  const vix = marketBySymbol('^VIX');
  const spx = marketBySymbol('^GSPC');
  const nasdaq = marketBySymbol('^IXIC');
  const qqq = marketBySymbol('QQQ');
  const top = positions[0];
  const trumpRisk = topTrumpRisk();
  const extended = positions
    .map((position) => ({ position, quote: quoteSnapshot(position) }))
    .filter((item) => item.quote.hasExtended)
    .sort(
      (a, b) => Math.abs(b.quote.extendedPct) - Math.abs(a.quote.extendedPct),
    );
  const strongest = positions.slice().sort((a, b) => b.openPnl - a.openPnl)[0];
  const weakest = positions.slice().sort((a, b) => a.openPnl - b.openPnl)[0];
  const vixRegime = describeVix(vix?.price);
  const indexTone = describeIndexTone([spx, nasdaq, qqq].filter(Boolean));
  const portfolioTone = openPnl >= 0 ? 'portfolio bid' : 'portfolio pressure';
  const vibe = `${vixRegime.label} volatility, ${indexTone.label.toLowerCase()} tape`;
  const tone = scoreTone(
    vixRegime.score + indexTone.score + (openPnl >= 0 ? 1 : -1),
  );

  return {
    vibe,
    tone,
    vix,
    spx,
    nasdaq,
    qqq,
    headline: `${tone}: ${vibe}; your book is showing ${portfolioTone} with ${signedMoney(openPnl)} open P&L.`,
    whatToDo: [
      vixRegime.score < 0
        ? 'Treat new risk as expensive today: trim impulsive entries, define exits first, and avoid averaging down without a level.'
        : 'Risk conditions are workable: use planned entries and keep cash available for better prices.',
      cashPct < 10
        ? 'Cash is tight, so the first decision is whether any position deserves to fund another idea.'
        : 'Cash is available; separate patient bids from momentum trades.',
      top
        ? `Keep ${top.symbol} on the main monitor; it is the largest equity driver at ${fmtPct.format(ratio(top.currentMarketValue, portfolio.all.totalEquity))}% of account equity.`
        : 'No position is large enough to dominate the day.',
      trumpRisk
        ? `Trump watch is ${trumpRisk.priority.toLowerCase()}: ${trumpRisk.title}`
        : 'No high-signal Trump policy item is on the tape.',
      extended[0]
        ? `Check ${extended[0].position.symbol} before the open; extended-hours move is ${signedMoney(extended[0].quote.extendedMove)} (${fmtPct.format(extended[0].quote.extendedPct)}%).`
        : 'No meaningful extended-hours dislocation is showing from Questrade quotes.',
    ],
    howTodayWent: [
      `Portfolio open P&L is ${signedMoney(openPnl)}, or ${fmtPct.format(pnlPct)}% of equity.`,
      strongest
        ? `Best contributor: ${strongest.symbol} at ${signedMoney(strongest.openPnl)}.`
        : 'No positive contributor available.',
      weakest
        ? `Largest drag: ${weakest.symbol} at ${signedMoney(weakest.openPnl)}.`
        : 'No negative contributor available.',
      vix
        ? `VIX is ${fmtNumber.format(vix.price)} (${signedPct(vix.changePct)}), which reads as ${vixRegime.label.toLowerCase()} volatility.`
        : 'VIX data is unavailable.',
    ],
    signals: [
      vix
        ? [
            'VIX',
            fmtNumber.format(vix.price),
            signedPct(vix.changePct),
            vixRegime.className,
          ]
        : null,
      spx
        ? [
            'S&P 500',
            fmtNumber.format(spx.price),
            signedPct(spx.changePct),
            signedClass(spx.change),
          ]
        : null,
      nasdaq
        ? [
            'Nasdaq',
            fmtNumber.format(nasdaq.price),
            signedPct(nasdaq.changePct),
            signedClass(nasdaq.change),
          ]
        : null,
      qqq
        ? [
            'QQQ',
            moneyUsd(qqq.price),
            signedPct(qqq.changePct),
            signedClass(qqq.change),
          ]
        : null,
      trumpRisk
        ? [
            'Trump Watch',
            trumpRisk.priority,
            relativeDate(trumpRisk.pubDate),
            trumpRisk.tone,
          ]
        : ['Trump Watch', 'Quiet', 'No high-signal item', 'green'],
    ].filter(Boolean),
    sources: intel.sources || [],
  };
}

function localBriefMarkup(brief) {
  return `
    <div class="brief-headline">
      <div class="brief-status-bar ${brief.tone === 'Defensive' ? 'red-bg' : brief.tone === 'Balanced' ? 'amber-bg' : 'blue-bg'}"></div>
      <p>${escapeHtml(brief.headline)}</p>
    </div>
    <div class="brief-columns">
      <div>
        <h3>What To Do Today</h3>
        <ul class="action-list">
          ${brief.whatToDo.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}
        </ul>
      </div>
      <div>
        <h3>How Today Went</h3>
        <ul class="action-list">
          ${brief.howTodayWent.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}
        </ul>
      </div>
    </div>
    <div class="brief-disclaimer">Decision support only, not financial advice. Use this to structure risk, not outsource judgment.</div>
  `;
}

function regimeMarkup(brief) {
  if (!brief.signals?.length)
    return emptyState('Market regime signals are unavailable.');

  return `
    <div class="vibe-card">
      <span>Vibe</span>
      <strong>${escapeHtml(brief.vibe)}</strong>
      <p>${escapeHtml(brief.tone)} posture for today’s decision set.</p>
    </div>
    <div class="signal-grid">
      ${brief.signals
        .map(
          ([label, value, change, tone]) => `
            <div class="signal-tile">
              <span>${escapeHtml(label)}</span>
              <strong>${escapeHtml(value)}</strong>
              <em class="${tone}">${escapeHtml(change)}</em>
            </div>
          `,
        )
        .join('')}
    </div>
  `;
}

function newsMarkup(news) {
  if (!news?.length)
    return emptyState('No fresh portfolio headlines were returned.');

  return news
    .slice(0, 6)
    .map(
      (item) => `
        <a class="news-card" href="${escapeHtml(item.link)}" target="_blank" rel="noreferrer">
          <span>${escapeHtml(relativeDate(item.pubDate))}</span>
          <strong>${escapeHtml(item.title)}</strong>
          <p>${escapeHtml(item.description || 'Open headline')}</p>
        </a>
      `,
    )
    .join('');
}

function trumpWatchItem(item) {
  const href = item.link || '#';
  const tags = item.reasons?.length ? item.reasons : [item.source];

  return `
    <a class="trump-watch-item ${item.tone}" href="${escapeHtml(href)}" target="_blank" rel="noreferrer">
      <div class="trump-watch-meta">
        <span>${escapeHtml(item.type === 'tweet' ? 'Tweet' : item.type === 'post' ? 'Post' : 'News')}</span>
        <strong>${escapeHtml(item.priority)}</strong>
        <em>${escapeHtml(relativeDate(item.pubDate))}</em>
      </div>
      <div>
        <strong>${escapeHtml(item.title)}</strong>
        <p>${escapeHtml(item.description || item.source || 'Open source')}</p>
        <div class="trump-watch-tags">
          ${tags
            .slice(0, 3)
            .map((tag) => `<span>${escapeHtml(tag)}</span>`)
            .join('')}
        </div>
      </div>
    </a>
  `;
}

function topTrumpRisk() {
  return (state.trumpWatch?.items || [])[0] || null;
}

function sentimentMarkup(brief) {
  const vix = brief.vix;
  const markets = [brief.spx, brief.nasdaq, brief.qqq].filter(Boolean);
  const averageIndexMove = markets.length
    ? markets.reduce((sum, item) => sum + item.changePct, 0) / markets.length
    : 0;
  const vixValue = vix?.price || 0;
  const vixScore = vixValue
    ? Math.max(0, Math.min(100, 100 - (vixValue - 10) * 4))
    : 50;
  const indexScore = Math.max(0, Math.min(100, 50 + averageIndexMove * 18));
  const riskScore = Math.round(vixScore * 0.55 + indexScore * 0.45);
  const label =
    riskScore >= 67
      ? 'Risk-On'
      : riskScore <= 38
        ? 'Risk-Off'
        : 'Mixed / Selective';
  const tone = riskScore >= 67 ? 'green' : riskScore <= 38 ? 'red' : 'amber';
  const trumpRisk = topTrumpRisk();

  return `
    <div class="sentiment-hero">
      <div>
        <span>Composite Sentiment</span>
        <strong class="${tone}">${label}</strong>
        <p>Blend of Yahoo VIX, S&P 500, Nasdaq, and QQQ tape. Higher means the market is giving growth risk more permission.</p>
      </div>
      <div class="sentiment-score">
        <svg viewBox="0 0 120 120" role="img" aria-label="Market sentiment score">
          <circle cx="60" cy="60" r="48"></circle>
          <circle cx="60" cy="60" r="48" style="stroke-dasharray: ${riskScore * 3.015} 301.5;"></circle>
          <text x="60" y="66">${riskScore}</text>
        </svg>
      </div>
    </div>
    <div class="sentiment-strip">
      ${sentimentTile('VIX Stress', vix ? fmtNumber.format(vix.price) : 'n/a', vix ? signedPct(vix.changePct) : 'No data', brief.vix ? signedClass(-brief.vix.change) : '')}
      ${sentimentTile('Index Breadth', signedPct(averageIndexMove), `${markets.length} proxies`, signedClass(averageIndexMove))}
      ${sentimentTile('Portfolio Vibe', brief.tone, brief.vibe, tone)}
      ${sentimentTile('Trump Watch', trumpRisk?.priority || 'Quiet', trumpRisk ? relativeDate(trumpRisk.pubDate) : 'No signal', trumpRisk?.tone || 'green')}
    </div>
  `;
}

function portfolioOnlySentimentMarkup() {
  const positions = state.portfolio?.all?.positions || [];
  const openPnl = positions.reduce(
    (sum, position) => sum + position.openPnl,
    0,
  );
  const cashPct = ratio(
    state.portfolio?.all?.cash || 0,
    state.portfolio?.all?.totalEquity || 0,
  );
  const tone = openPnl >= 0 ? 'green' : 'red';
  const trumpRisk = topTrumpRisk();

  return `
    <div class="sentiment-hero">
      <div>
        <span>Portfolio Sentiment</span>
        <strong class="${tone}">${openPnl >= 0 ? 'Constructive' : 'Under Pressure'}</strong>
        <p>External market data is unavailable, so this read uses only your current P&L, cash, and exposure.</p>
      </div>
    </div>
    <div class="sentiment-strip">
      ${sentimentTile('Open P&L', signedMoney(openPnl), 'Portfolio only', tone)}
      ${sentimentTile('Cash Buffer', `${fmtPct.format(cashPct)}%`, 'Of total equity', cashPct > 20 ? 'green' : cashPct > 8 ? 'amber' : 'red')}
      ${sentimentTile('Positions', String(positions.length), 'Open holdings', '')}
      ${sentimentTile('Trump Watch', trumpRisk?.priority || 'Quiet', trumpRisk ? relativeDate(trumpRisk.pubDate) : 'No signal', trumpRisk?.tone || 'green')}
    </div>
  `;
}

function sentimentTile(label, value, sub, tone = '') {
  return `
    <div class="sentiment-tile">
      <span>${escapeHtml(label)}</span>
      <strong class="${tone}">${escapeHtml(value)}</strong>
      <em>${escapeHtml(sub)}</em>
    </div>
  `;
}

function buildAccountAdvice(account) {
  const positions = (account.positions || [])
    .slice()
    .sort((a, b) => b.currentMarketValue - a.currentMarketValue);
  const totalEquity = account.totalEquity || 0;
  const totalMarket = positions.reduce(
    (sum, position) => sum + Math.max(position.currentMarketValue, 0),
    0,
  );
  const openPnl = positions.reduce(
    (sum, position) => sum + position.openPnl,
    0,
  );
  const cashPct = ratio(account.cash, totalEquity);
  const investedPct = ratio(account.marketValue, totalEquity);
  const top = positions[0];
  const topWeight = top ? ratio(top.currentMarketValue, totalEquity) : 0;
  const hhi = positions.reduce((sum, position) => {
    const weight = ratio(position.currentMarketValue, totalMarket) / 100;
    return sum + weight * weight;
  }, 0);
  const concentration = Math.min(100, hhi * 100);
  const biggestExtended = positions
    .map((position) => ({ position, quote: quoteSnapshot(position) }))
    .filter((item) => item.quote.hasExtended)
    .sort(
      (a, b) => Math.abs(b.quote.extendedPct) - Math.abs(a.quote.extendedPct),
    )[0];
  const marketTone = state.intelligence ? buildIntelligenceBrief().tone : null;

  let action = 'Hold / Monitor';
  let tone = 'blue';
  let rationale =
    'Positioning is acceptable, but decisions should be made from levels rather than emotion.';

  if (positions.length === 0) {
    action = 'Keep Cash Ready';
    tone = 'blue';
    rationale =
      'No open holdings in this account; use it as dry powder or wait for a cleaner setup.';
  } else if (topWeight > 65 || concentration > 70) {
    action = 'Rebalance / Trim Risk';
    tone = 'red';
    rationale = `${top?.symbol || 'Top holding'} dominates the account; reduce single-name dependency before adding more.`;
  } else if (cashPct < 5 && openPnl < 0) {
    action = 'Do Not Add Yet';
    tone = 'red';
    rationale =
      'Cash is thin while the account is under pressure; adding would increase fragility.';
  } else if (cashPct > 25 && marketTone === 'Constructive' && openPnl >= 0) {
    action = 'Selective Add';
    tone = 'green';
    rationale =
      'Cash buffer and market tape are supportive; add only at pre-defined levels, not at random strength.';
  } else if (cashPct > 25 && marketTone === 'Defensive') {
    action = 'Wait For Better Prices';
    tone = 'amber';
    rationale =
      'Cash is useful here; keep bids lower while volatility and tape are less friendly.';
  } else if (openPnl > 0 && topWeight < 50) {
    action = 'Hold Winners';
    tone = 'green';
    rationale =
      'Account is working and not extremely top-heavy; avoid over-trading unless levels break.';
  } else if (openPnl < 0) {
    action = 'Review Stops';
    tone = 'amber';
    rationale =
      'Losses are manageable only if exit levels are explicit; avoid averaging down without a thesis refresh.';
  }

  return {
    account,
    action,
    tone,
    rationale,
    positions,
    top,
    cashPct,
    investedPct,
    openPnl,
    topWeight,
    concentration,
    biggestExtended,
  };
}

function renderTabs() {
  const portfolio = state.portfolio;
  const tabs = [
    { id: 'all', label: 'All Accounts' },
    ...portfolio.accounts.map((account) => ({
      id: account.id,
      label: account.type || account.number,
    })),
  ];

  document.getElementById('accountTabs').innerHTML = tabs
    .map(
      (tab) =>
        `<button class="${state.activeAccountId === tab.id ? 'active' : ''}" data-account="${escapeHtml(tab.id)}">${escapeHtml(tab.label)}</button>`,
    )
    .join('');

  document.querySelectorAll('[data-account]').forEach((button) => {
    button.addEventListener('click', () => {
      state.activeAccountId = button.dataset.account;
      renderTabs();
      renderDecisionRibbon();
      renderLaunchpad();
      renderKpis();
      renderCockpit();
      renderMarketPulse();
      renderBars();
      renderPositionTable();
      fitMetricValues();
      animateBalanceValues();
    });
  });
}

function renderKpis() {
  const account = currentAccount();
  const totalEquity = state.portfolio.all.totalEquity;
  const accountWeight = ratio(account.totalEquity, totalEquity);
  const openPnl = currentPositions().reduce(
    (sum, position) => sum + position.openPnl,
    0,
  );

  const kpis = [
    [
      'Selected Equity',
      animatedCurrency(
        accountBalanceKey(account, 'totalEquity'),
        account.totalEquity,
      ),
      state.activeAccountId === 'all'
        ? 'Consolidated view'
        : `${fmtPct.format(accountWeight)}% of total`,
    ],
    [
      'Buying Power',
      animatedCurrency(
        accountBalanceKey(account, 'buyingPower'),
        account.buyingPower || 0,
      ),
      'Questrade balance field',
    ],
    [
      'Open P&L',
      signedMoney(openPnl),
      'Position-level sum',
      signedClass(openPnl),
    ],
    [
      'Maintenance Excess',
      animatedCurrency(
        accountBalanceKey(account, 'maintenanceExcess'),
        account.maintenanceExcess || 0,
      ),
      'Questrade balance field',
    ],
  ];

  document.getElementById('kpiGrid').innerHTML = kpis.map(metric).join('');
}

function renderCockpit() {
  const account = currentAccount();
  const positions = currentPositions()
    .slice()
    .sort((a, b) => b.currentMarketValue - a.currentMarketValue);
  const totalMarket = positions.reduce(
    (sum, position) => sum + Math.max(position.currentMarketValue, 0),
    0,
  );
  const openPnl = positions.reduce(
    (sum, position) => sum + position.openPnl,
    0,
  );
  const topWeight = positions.length
    ? ratio(positions[0].currentMarketValue, account.totalEquity)
    : 0;
  const hhi = positions.reduce((sum, position) => {
    const weight = ratio(position.currentMarketValue, totalMarket) / 100;
    return sum + weight * weight;
  }, 0);
  const concentrationScore = Math.min(100, hhi * 100);
  const liquidityScore = Math.min(
    100,
    ratio(account.cash, account.totalEquity),
  );
  const realTimeScore = positions.length
    ? ratio(
        positions.filter(
          (position) => position.isRealTime || position.quote?.delay === 0,
        ).length,
        positions.length,
      )
    : 0;

  document.getElementById('allocationCockpitLabel').textContent =
    state.activeAccountId === 'all' ? 'All accounts' : account.number;
  document.getElementById('riskConsoleLabel').textContent = positions.length
    ? `${positions.length} holding${positions.length === 1 ? '' : 's'}`
    : 'No holdings';

  document.getElementById('allocationDonut').innerHTML = positions.length
    ? donutChart(positions.slice(0, 6), totalMarket, account.totalEquity)
    : emptyState('Allocation chart appears after positions load.');

  document.getElementById('allocationInsights').innerHTML =
    allocationInsightMarkup({
      account,
      positions,
      totalMarket,
      topWeight,
      liquidityScore,
      openPnl,
    });

  document.getElementById('riskConsole').innerHTML = riskConsoleMarkup({
    positions,
    concentrationScore,
    liquidityScore,
    realTimeScore,
  });
}

function renderMarketPulse() {
  renderMarketPulseControls();

  if (state.pulseMode === 'lookup') {
    renderTickerLookup();
    return;
  }

  const positionCards = currentPositions()
    .slice()
    .filter((position) => position.quote)
    .sort((a, b) => b.currentMarketValue - a.currentMarketValue)
    .slice(0, 6);
  const holdingSymbols = new Set(
    positionCards.map((position) => position.symbol),
  );
  const pinnedCards = state.pulsePinnedSymbols
    .filter((symbol) => !holdingSymbols.has(symbol))
    .map(pinnedPulsePosition)
    .filter(Boolean);
  const positions = sortPulsePositions([
    ...positionCards,
    ...pinnedCards,
  ]).slice(0, 8);

  document.getElementById('marketPulseLabel').textContent =
    positions.length > 0 ? 'Questrade quote API' : 'Awaiting quote data';

  const target = document.getElementById('marketPulse');
  target.className = 'pulse-grid';
  target.innerHTML =
    positions.length > 0
      ? positions
          .map((position) =>
            pulseCard(position, { pinned: Boolean(position.isPinned) }),
          )
          .join('')
      : emptyState(
          'When Questrade returns quote data, this becomes a live range and day-change panel.',
        );
  wirePulseCardControls();
}

function renderMarketPulseControls() {
  document.querySelectorAll('[data-pulse-mode]').forEach((button) => {
    const active = button.dataset.pulseMode === state.pulseMode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });

  const controls = document.getElementById('tickerLookupControls');
  if (controls) controls.hidden = state.pulseMode !== 'lookup';
  const pinTools = document.getElementById('pulsePinTools');
  if (pinTools) pinTools.hidden = state.pulseMode !== 'holdings';

  const input = document.getElementById('tickerLookupInput');
  if (input && document.activeElement !== input) {
    input.value = state.tickerLookupSymbol || defaultLookupSymbol();
  }

  document.querySelectorAll('[data-ticker-range]').forEach((button) => {
    const active = button.dataset.tickerRange === state.tickerLookupRange;
    button.classList.toggle('active', active);
  });
}

function renderTickerLookup() {
  const target = document.getElementById('marketPulse');
  if (!target) return;

  target.className = 'ticker-lookup-panel';

  const symbol = state.tickerLookupSymbol || defaultLookupSymbol();
  if (!symbol) {
    document.getElementById('marketPulseLabel').textContent =
      'Search any ticker';
    target.innerHTML = emptyState(
      'Search a ticker to load price action and key statistics.',
    );
    return;
  }

  if (state.tickerLookupInFlight && !state.tickerLookup) {
    document.getElementById('marketPulseLabel').textContent =
      `Loading ${symbol} · ${rangeLabel(state.tickerLookupRange)}`;
    target.innerHTML = emptyState('Loading ticker details and chart history.');
    return;
  }

  if (state.tickerLookupError) {
    document.getElementById('marketPulseLabel').textContent =
      `Lookup failed · ${symbol}`;
    target.innerHTML = emptyState(state.tickerLookupError);
    return;
  }

  const payload = state.tickerLookup;
  if (!payload) {
    document.getElementById('marketPulseLabel').textContent =
      'Search any ticker';
    target.innerHTML = emptyState(
      'Search a ticker to load price action and key statistics.',
    );
    return;
  }

  const quote = payload.quote || {};
  const history = payload.history || [];
  const currentPrice =
    quote.regularMarketPrice === null || quote.regularMarketPrice === undefined
      ? NaN
      : Number(quote.regularMarketPrice);
  const liveChange = Number(quote.regularMarketChange) || 0;
  const liveChangePct = Number(quote.regularMarketChangePercent) || 0;
  const rangeMove = historyPerformance(history);
  const change = rangeMove.available ? rangeMove.change : liveChange;
  const changePct = rangeMove.available ? rangeMove.changePct : liveChangePct;
  const tone = signedClass(change) || 'blue';
  const priceText = Number.isFinite(currentPrice)
    ? lookupMoney(currentPrice, quote.currency)
    : '--';

  document.getElementById('marketPulseLabel').textContent =
    `${payload.symbol} · ${rangeLabel(payload.range)} · ${history.length} points`;

  target.innerHTML = `
    <section class="ticker-hero-card ${tone}">
      <div class="ticker-hero-top">
        <div>
          <span>${escapeHtml(quote.exchange || 'Yahoo Finance')}</span>
          <strong>${escapeHtml(quote.shortName || payload.symbol)}</strong>
          <em>${escapeHtml(payload.symbol)}${quote.marketState ? ` · ${escapeHtml(quote.marketState)}` : ''}</em>
        </div>
        <div class="ticker-price ${tone}" data-ticker-price-panel data-default-label="Current Price" data-default-price="${escapeHtml(priceText)}">
          <span data-ticker-hover-label>Current Price</span>
          <strong data-ticker-hover-price>${escapeHtml(priceText)}</strong>
          <em>${rangeLabel(payload.range)} move: ${signedMoneyUsd(change, quote.currency)} (${signedPct(changePct)})</em>
        </div>
      </div>
      <div class="ticker-chart">
        ${tickerHistoryChart(history, tone, quote.currency, payload.range)}
      </div>
    </section>
    <section class="ticker-stats-grid">
      ${(quote.stats || []).map(tickerStat).join('')}
    </section>
  `;
}

function renderBars() {
  const positions = currentPositions()
    .slice()
    .sort((a, b) => b.currentMarketValue - a.currentMarketValue);
  const positionTotal = positions.reduce(
    (sum, position) => sum + Math.max(position.currentMarketValue, 0),
    0,
  );

  document.getElementById('positionAllocationLabel').textContent =
    state.activeAccountId === 'all'
      ? 'Consolidated positions'
      : currentAccount().number;

  document.getElementById('positionBars').innerHTML =
    positions.length > 0
      ? positions
          .map((position, index) =>
            barRow({
              label: position.symbol,
              value: `${money(position.currentMarketValue)} · ${fmtPct.format(ratio(position.currentMarketValue, positionTotal))}%`,
              width: ratio(position.currentMarketValue, positionTotal),
              color: colors[index % colors.length],
            }),
          )
          .join('')
      : emptyState('No open positions returned for the selected account.');

  const accounts = state.portfolio.accounts
    .slice()
    .sort((a, b) => b.totalEquity - a.totalEquity);
  document.getElementById('accountAllocationLabel').textContent =
    'By total equity';
  document.getElementById('accountBars').innerHTML =
    accounts.length > 0
      ? accounts
          .map((account, index) =>
            barRow({
              label: account.type || account.number,
              value: `${money(account.totalEquity)} · ${fmtPct.format(ratio(account.totalEquity, state.portfolio.all.totalEquity))}%`,
              width: ratio(
                account.totalEquity,
                state.portfolio.all.totalEquity,
              ),
              color: colors[index % colors.length],
            }),
          )
          .join('')
      : emptyState('No accounts returned.');
}

function renderPositionTable() {
  const positions = currentPositions()
    .slice()
    .sort((a, b) => b.currentMarketValue - a.currentMarketValue);
  const total = positions.reduce(
    (sum, position) => sum + Math.max(position.currentMarketValue, 0),
    0,
  );

  document.getElementById('positionTableLabel').textContent =
    positions.length === 0
      ? 'No positions'
      : `${positions.length} row${positions.length === 1 ? '' : 's'}`;

  document.getElementById('positionTable').innerHTML =
    positions.length > 0
      ? positions
          .map((position) => {
            const quote = quoteSnapshot(position);

            return `
              <tr>
                <td><strong>${escapeHtml(position.symbol)}</strong></td>
                <td class="num">${fmtNumber.format(position.quantity)}</td>
                <td class="num">${money(quote.last)}</td>
                <td class="num">${quote.rth ? money(quote.rth) : '<span class="muted">n/a</span>'}</td>
                <td class="num ${signedClass(quote.extendedMove)}">${quote.hasExtended ? `${signedMoney(quote.extendedMove)}<div class="table-sub">${fmtPct.format(quote.extendedPct)}%</div>` : '<span class="muted">n/a</span>'}</td>
                <td class="num">${money(position.currentMarketValue)}</td>
                <td class="num ${signedClass(position.openPnl)}">${signedMoney(position.openPnl)}</td>
                <td class="num">${fmtPct.format(ratio(position.currentMarketValue, total))}%</td>
                <td>${quote.feedLabel}</td>
              </tr>
            `;
          })
          .join('')
      : `<tr><td colspan="9">${emptyState('No open positions returned for the selected account.')}</td></tr>`;
}

function renderError(error) {
  state.portfolio = null;
  const setup = error.setup || {};
  const message = error.message || 'Unable to load Questrade data.';

  setConnection(
    'error',
    setup.tokenConfigured ? 'Connection needs attention' : 'Token needed',
  );
  document.getElementById('connectionSummary').innerHTML = [
    ['Environment', titleCase(setup.environment || 'live')],
    ['Token in .env', setup.tokenConfigured ? 'Found' : 'Missing'],
    ['Cached token', setup.cachedSession ? 'Found' : 'No'],
    [
      'Next step',
      setup.tokenConfigured
        ? 'Refresh or replace token'
        : 'Paste token into .env',
    ],
  ]
    .map(summaryRow)
    .join('');

  document.getElementById('heroNarrative').textContent = message;
  document.getElementById('topbarMeta').textContent =
    'Connection attention needed';
  document.getElementById('heroMetrics').innerHTML = [
    [
      'Setup',
      setup.tokenConfigured ? 'Token found' : 'Token missing',
      '.env controls the connection',
    ],
    ['Mode', titleCase(setup.environment || 'live'), 'QUESTRADE_ENV'],
    [
      'Cache',
      setup.cachedSession ? 'Present' : 'Empty',
      '.cache is local only',
    ],
    ['Status', 'Not connected', 'No account data shown', 'red'],
  ]
    .map(metric)
    .join('');

  document.getElementById('accountTabs').innerHTML = '';
  document.getElementById('decisionRibbon').innerHTML = '';
  document.getElementById('briefingLabel').textContent = 'Offline';
  document.getElementById('regimeLabel').textContent = 'Offline';
  document.getElementById('newsLabel').textContent = 'Offline';
  document.getElementById('trumpWatchLabel').textContent = 'Offline';
  document.getElementById('sentimentLabel').textContent = 'Offline';
  document.getElementById('aiBrief').innerHTML = emptyState(
    'Connect Questrade first; then the AI brief can combine your book with market context.',
  );
  document.getElementById('marketRegime').innerHTML = emptyState(
    'VIX and index context load after portfolio data is available.',
  );
  document.getElementById('newsGrid').innerHTML = emptyState(
    'Headlines load after the portfolio symbols are known.',
  );
  document.getElementById('trumpWatchGrid').innerHTML = emptyState(
    'Policy watch keeps checking after the page is open.',
  );
  document.getElementById('sentimentBoard').innerHTML = emptyState(
    'Market sentiment loads after portfolio data is available.',
  );
  document.getElementById('marketMonitor').innerHTML = emptyState(
    'Market monitor loads after portfolio data is available.',
  );
  document.getElementById('kpiGrid').innerHTML = '';
  document.getElementById('allocationCockpitLabel').textContent = 'Setup';
  document.getElementById('allocationDonut').innerHTML = emptyState(
    'Paste your token to unlock allocation charts.',
  );
  document.getElementById('allocationInsights').innerHTML = '';
  document.getElementById('riskConsoleLabel').textContent = 'Setup';
  document.getElementById('riskConsole').innerHTML = emptyState(
    'Risk metrics need live account and position data.',
  );
  document.getElementById('marketPulseLabel').textContent = 'Setup';
  document.getElementById('marketPulse').innerHTML = emptyState(
    'Quote cards appear after Questrade data loads.',
  );
  document.getElementById('positionBars').innerHTML = emptyState(
    'Add your Questrade refresh token to .env, then use Refresh Data.',
  );
  document.getElementById('accountBars').innerHTML = emptyState(
    'Account allocation appears after the first successful API call.',
  );
  document.getElementById('positionTable').innerHTML =
    `<tr><td colspan="9">${emptyState(message)}</td></tr>`;
  fitMetricValues();
}

function currentAccount() {
  if (state.activeAccountId === 'all') return state.portfolio.all;
  return (
    state.portfolio.accounts.find(
      (account) => account.id === state.activeAccountId,
    ) || state.portfolio.all
  );
}

function currentPositions() {
  if (state.activeAccountId === 'all') return state.portfolio.all.positions;
  return currentAccount().positions || [];
}

function portfolioPnlSummary(account, positions) {
  const open = positions.reduce((sum, position) => sum + position.openPnl, 0);
  const closed = positions.reduce(
    (sum, position) => sum + (Number(position.closedPnl) || 0),
    0,
  );
  const today = positions.reduce((sum, position) => {
    const quote = quoteSnapshot(position);
    const reference = quote.previousClose || quote.rth || 0;
    if (!reference || !quote.last) return sum;
    return sum + (quote.last - reference) * (Number(position.quantity) || 0);
  }, 0);
  const costBasis = positions.reduce((sum, position) => {
    const basis =
      Number(position.totalCost) ||
      Number(position.currentMarketValue) - Number(position.openPnl);
    return sum + Math.abs(Number.isFinite(basis) ? basis : 0);
  }, 0);
  const accountTotalPnl =
    account.totalPnl === null || account.totalPnl === undefined
      ? NaN
      : Number(account.totalPnl);
  const accountNetDeposits =
    account.netDeposits === null || account.netDeposits === undefined
      ? NaN
      : Number(account.netDeposits);
  const accountReturn =
    account.simpleRateOfReturn === null ||
    account.simpleRateOfReturn === undefined
      ? NaN
      : Number(account.simpleRateOfReturn);
  const resolvedTotal = Number.isFinite(accountTotalPnl)
    ? accountTotalPnl
    : Number.isFinite(accountNetDeposits)
      ? account.totalEquity - accountNetDeposits
      : NaN;
  const resolvedTotalPct = Number.isFinite(accountReturn)
    ? accountReturn
    : Number.isFinite(resolvedTotal) && Number.isFinite(accountNetDeposits)
      ? ratio(resolvedTotal, accountNetDeposits)
      : NaN;

  return {
    today,
    todayPct: ratio(today, account.totalEquity),
    open,
    closed,
    total: resolvedTotal,
    totalPct: resolvedTotalPct,
  };
}

function accountExists(portfolio, accountId) {
  return (
    accountId === 'all' ||
    portfolio.accounts.some((account) => account.id === accountId)
  );
}

function setConnection(kind, label) {
  const dot = document.getElementById('statusDot');
  dot.className = `status-dot ${kind === 'ready' ? 'ready' : kind === 'error' ? 'error' : ''}`;
  document.getElementById('statusLabel').textContent = label;
}

function metric([label, value, sub, tone = '']) {
  return `
    <div class="metric">
      <div class="label">${escapeHtml(label)}</div>
      <div class="value ${tone}" data-fit-value>${value}</div>
      <div class="sub">${escapeHtml(sub || '')}</div>
    </div>
  `;
}

function insightCard([label, value, sub, tone = '']) {
  return `
    <div class="insight-card">
      <div>
        <span>${escapeHtml(label)}</span>
        <div class="${tone}"><strong>${value}</strong></div>
      </div>
      <span>${escapeHtml(sub)}</span>
    </div>
  `;
}

function allocationInsightMarkup({
  account,
  positions,
  totalMarket,
  topWeight,
  liquidityScore,
  openPnl,
}) {
  const topPositions = positions.slice(0, 4);
  const pnlPct = ratio(openPnl, account.totalEquity);
  const topTone =
    topWeight < 12
      ? 'Diversified'
      : topWeight < 25
        ? 'Focused'
        : 'Concentrated';

  return `
    <div class="allocation-hero-strip">
      <div>
        <span>Exposure State</span>
        <strong>${escapeHtml(topTone)}</strong>
      </div>
      <div>
        <span>Invested</span>
        <strong>${fmtPct.format(ratio(totalMarket, account.totalEquity))}%</strong>
      </div>
    </div>
    ${[
      [
        'Largest Holding',
        positions[0]?.symbol || 'None',
        positions[0] ? `${fmtPct.format(topWeight)}% of equity` : 'No exposure',
      ],
      [
        'Cash Reserve',
        animatedCurrency(accountBalanceKey(account, 'cash'), account.cash),
        `${fmtPct.format(liquidityScore)}% of equity`,
      ],
      [
        'Open P&L Heat',
        signedMoney(openPnl),
        `${fmtPct.format(pnlPct)}% of equity`,
        signedClass(openPnl),
      ],
    ]
      .map(insightCard)
      .join('')}
    <div class="allocation-stack">
      ${topPositions
        .map((position, index) => {
          const weight = ratio(position.currentMarketValue, totalMarket);
          return `
            <div class="allocation-stack-row">
              <span>${escapeHtml(position.symbol)}</span>
              <div class="allocation-stack-track">
                <div style="width: ${Math.max(1, Math.min(100, weight))}%; background: ${colors[index % colors.length]};"></div>
              </div>
              <strong>${fmtPct.format(weight)}%</strong>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function riskCard(label, score, sub) {
  const safeScore = Math.max(0, Math.min(100, score));
  return `
    <div class="risk-card">
      <div class="risk-topline">
        <span>${escapeHtml(label)}</span>
        <strong>${fmtPct.format(safeScore)}%</strong>
      </div>
      <div class="risk-meter">
        <div class="risk-meter-fill" style="width: ${safeScore}%;"></div>
      </div>
      <span>${escapeHtml(sub)}</span>
    </div>
  `;
}

function riskConsoleMarkup({
  positions,
  concentrationScore,
  liquidityScore,
  realTimeScore,
}) {
  const realtimeCount = positions.filter(
    (position) => position.isRealTime || position.quote?.delay === 0,
  ).length;
  const risks = [
    {
      label: 'Concentration',
      value: concentrationScore,
      status:
        concentrationScore < 35
          ? 'Balanced'
          : concentrationScore < 65
            ? 'Focused'
            : 'Very focused',
      tone:
        concentrationScore < 35
          ? 'green'
          : concentrationScore < 65
            ? 'amber'
            : 'red',
    },
    {
      label: 'Liquidity',
      value: liquidityScore,
      status:
        liquidityScore > 25
          ? 'Flexible'
          : liquidityScore > 8
            ? 'Thin buffer'
            : 'Tight',
      tone:
        liquidityScore > 25 ? 'green' : liquidityScore > 8 ? 'amber' : 'red',
    },
    {
      label: 'Realtime Coverage',
      value: realTimeScore,
      status: `${realtimeCount}/${positions.length || 0} positions`,
      tone: realTimeScore > 80 ? 'green' : realTimeScore > 50 ? 'amber' : 'red',
    },
  ];

  return `
    <div class="risk-console-summary">
      <span>Risk Posture</span>
      <strong>${escapeHtml(risks.find((risk) => risk.tone === 'red')?.status || 'Controlled')}</strong>
    </div>
    ${risks
      .map(
        (risk) => `
          <div class="risk-card modern ${risk.tone}">
            <div class="risk-topline">
              <span>${escapeHtml(risk.label)}</span>
              <strong>${fmtPct.format(Math.max(0, Math.min(100, risk.value)))}%</strong>
            </div>
            <div class="risk-meter">
              <div class="risk-meter-fill" style="width: ${Math.max(0, Math.min(100, risk.value))}%;"></div>
            </div>
            <div class="risk-card-footer">
              <em>${escapeHtml(risk.status)}</em>
              <span>${risk.tone === 'green' ? 'Healthy' : risk.tone === 'amber' ? 'Watch' : 'Actively monitor'}</span>
            </div>
          </div>
        `,
      )
      .join('')}
  `;
}

function pinnedPulsePosition(symbol) {
  const market = marketBySymbol(symbol);
  if (!market) return null;
  const closes = (market.closes || []).filter((value) =>
    Number.isFinite(Number(value)),
  );
  const last = Number(market.price) || closes.at(-1) || 0;
  const low = closes.length ? Math.min(...closes) : last;
  const high = closes.length ? Math.max(...closes) : last;
  return {
    symbol,
    currentMarketValue: 0,
    currentPrice: last,
    openPnl: 0,
    totalCost: 0,
    quantity: 0,
    isRealTime: true,
    isPinned: true,
    quote: {
      lastTradePrice: last,
      previousClose: Number(market.previousClose) || last,
      lowPrice: low,
      highPrice: high,
      delay: 0,
    },
  };
}

function pulseCard(position, options = {}) {
  const quote = quoteSnapshot(position);
  const price = quote.last;
  const dayReference = quote.rth || quote.previousClose || 0;
  const low = quote.low || Math.min(price, dayReference || price);
  const high = quote.high || Math.max(price, dayReference || price);
  const marker = Math.max(
    0,
    Math.min(100, high > low ? ratio(price - low, high - low) : 50),
  );
  const change = dayReference ? price - dayReference : 0;
  const changePct = dayReference ? ratio(change, dayReference) : 0;
  const tone = signedClass(change || quote.extendedMove || position.openPnl);
  const dayMoveText = dayReference
    ? `${signedMoney(change)} (${fmtPct.format(changePct)}%)`
    : 'Awaiting ref';
  const extendedMoveText = quote.hasExtended
    ? signedMoney(quote.extendedMove)
    : 'n/a';
  const extendedMeta = quote.hasExtended
    ? `${fmtPct.format(quote.extendedPct)}%`
    : 'No print';
  const market = marketBySymbol(position.symbol);
  const trendValues =
    market?.closes?.length >= 2
      ? market.closes
      : [dayReference, low, price, high].filter((value) =>
          Number.isFinite(Number(value)),
        );
  const exposurePct = ratio(
    position.currentMarketValue,
    currentAccount().totalEquity,
  );
  const rangePct = price ? ratio(high - low, price) : 0;

  return `
    <article class="pulse-card ${tone || 'blue'}" draggable="true" data-pulse-symbol="${escapeHtml(position.symbol)}">
      <div class="pulse-topline">
        <div class="pulse-identity">
          <button class="pulse-grip" type="button" aria-label="Drag ${escapeHtml(position.symbol)}" title="Drag card">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M9 5h.01" />
              <path d="M9 12h.01" />
              <path d="M9 19h.01" />
              <path d="M15 5h.01" />
              <path d="M15 12h.01" />
              <path d="M15 19h.01" />
            </svg>
          </button>
          <div>
            <button type="button" class="pulse-symbol-button" data-pulse-lookup-symbol="${escapeHtml(position.symbol)}">${escapeHtml(position.symbol)}</button>
          </div>
        </div>
        <div class="pulse-card-actions">
          <div class="pulse-feed">${quote.feedLabel}</div>
          ${
            options.pinned
              ? `<button class="pulse-unpin" type="button" data-pulse-unpin="${escapeHtml(position.symbol)}" aria-label="Unpin ${escapeHtml(position.symbol)}" title="Unpin ticker">×</button>`
              : ''
          }
        </div>
      </div>

      <div class="pulse-price-strip">
        <div>
          <span data-pulse-price-label data-default-label="Last Price">Last Price</span>
          <strong data-pulse-hover-price data-default-price="${escapeHtml(money(price))}">${money(price)}</strong>
        </div>
        <div>
          <span data-pulse-change-label data-default-label="Day Move">Day Move</span>
          <strong class="${signedClass(change)}" data-pulse-hover-change data-default-change="${escapeHtml(dayMoveText)}" data-default-tone="${signedClass(change)}">${escapeHtml(dayMoveText)}</strong>
        </div>
      </div>

      <div class="pulse-chart" data-pulse-chart="${escapeHtml(pulseChartPayload(trendValues, market?.timestamps || [], dayReference))}">
        ${pulseSparkline(trendValues, tone || 'blue', market?.timestamps || [], { reference: dayReference })}
      </div>

      <div class="pulse-range">
        <div class="range-track">
          <div class="range-fill" style="width: ${marker}%;"></div>
          <div class="range-marker" style="left: calc(${marker}% - 4px);"></div>
        </div>
        <div class="pulse-foot">
          <span>Low ${money(low)}</span>
          <span>High ${money(high)}</span>
        </div>
      </div>

      <div class="pulse-stats">
        <div>
          <span>Exposure</span>
          <strong>${money(position.currentMarketValue)}</strong>
          <em>${fmtPct.format(exposurePct)}%</em>
        </div>
        <div>
          <span>Open P&L</span>
          <strong class="${signedClass(position.openPnl)}">${signedMoney(position.openPnl)}</strong>
          <em>${fmtPct.format(ratio(position.openPnl, currentAccount().totalEquity))}%</em>
        </div>
        <div>
          <span>Extended</span>
          <strong class="${signedClass(quote.extendedMove)}">${escapeHtml(extendedMeta)}</strong>
          <em class="rth-percent ${signedClass(quote.extendedMove)}">${escapeHtml(extendedMoveText)}</em>
        </div>
      </div>
    </article>
  `;
}

function pulseSparkline(values, tone, timestamps = [], options = {}) {
  const pointsData = values
    .map((value, index) => ({
      value: Number(value),
      timestamp: timestamps[index],
    }))
    .filter((point) => Number.isFinite(point.value));

  if (pointsData.length < 2) {
    return '<span class="pulse-chart-empty"></span>';
  }

  const nums = pointsData.map((point) => point.value);
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const range = max - min || 1;
  const width = 620;
  const chartTop = 6;
  const chartBottom = 154;
  const axisY = 172;
  const labelY = 192;
  const chartHeight = chartBottom - chartTop;
  const reference =
    Number(options.reference) ||
    pointsData[0]?.value ||
    pointsData.at(-1)?.value ||
    0;
  const points = pointsData.map((point, index) => {
    const x =
      pointsData.length === 1 ? 0 : (index / (pointsData.length - 1)) * width;
    const y = chartBottom - ((point.value - min) / range) * chartHeight;
    return { ...point, x, y };
  });
  const line = points
    .map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`)
    .join(' ');
  const area = [
    `0,${chartBottom}`,
    ...points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`),
    `${width},${chartBottom}`,
  ].join(' ');
  const sessionBands = pulseSessionBands(points, width, chartBottom);
  const axisTicks = pulseAxisTicks(points, width, axisY, labelY);
  const nowX = points.at(-1)?.x ?? width;
  const hoverGroups = points
    .map((point, index) => {
      const previousX = index === 0 ? 0 : (points[index - 1].x + point.x) / 2;
      const nextX =
        index === points.length - 1
          ? width
          : (point.x + points[index + 1].x) / 2;
      const title = formatChartTitle(point.timestamp, point.value, 'USD');
      const timeLabel = point.timestamp
        ? formatHourLabel(point.timestamp)
        : 'Price';
      const priceLabel = lookupMoney(point.value, 'USD');
      const hoverMove = reference ? point.value - reference : 0;
      const hoverMovePct = reference ? ratio(hoverMove, reference) : 0;
      const hoverChange = reference
        ? `${signedMoney(hoverMove)} (${fmtPct.format(hoverMovePct)}%)`
        : 'No reference';
      const hoverTone = signedClass(hoverMove);
      return `
        <g class="chart-hover-group">
          <rect class="chart-hover-zone" x="${previousX.toFixed(1)}" y="0" width="${Math.max(1, nextX - previousX).toFixed(1)}" height="${axisY}" fill="#ffffff" fill-opacity="0.001" pointer-events="all" data-tooltip="${escapeHtml(title)}" data-hover-price="${escapeHtml(priceLabel)}" data-hover-change="${escapeHtml(hoverChange)}" data-hover-label="${escapeHtml(timeLabel)}" data-hover-tone="${escapeHtml(hoverTone)}">
            <title>${escapeHtml(title)}</title>
          </rect>
          <circle class="chart-hover-dot" cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="3.2"></circle>
        </g>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${width} 202" class="hover-chart pulse-session-chart" aria-label="Intraday price action with session markers">
      ${sessionBands}
      <line class="pulse-axis-line" x1="0" x2="${width}" y1="${axisY}" y2="${axisY}"></line>
      <polygon class="${tone}" points="${area}"></polygon>
      <polyline class="${tone}" points="${line}"></polyline>
      <polyline class="chart-hit-line" points="${line}">
        <title>${escapeHtml(`${formatChartTitle(points.at(-1)?.timestamp, points.at(-1)?.value, 'USD')} now`)}</title>
      </polyline>
      <line class="pulse-now-line" x1="${nowX.toFixed(1)}" x2="${nowX.toFixed(1)}" y1="2" y2="${axisY + 4}"></line>
      ${hoverGroups}
      ${axisTicks}
      <text class="pulse-now-label" x="${Math.max(width - 58, nowX - 34).toFixed(1)}" y="196">Now</text>
    </svg>
  `;
}

function pulseChartPayload(values, timestamps = [], reference = 0) {
  const points = values
    .map((value, index) => ({
      v: Number(value),
      t: timestamps[index] || '',
    }))
    .filter((point) => Number.isFinite(point.v));

  return JSON.stringify({
    reference: Number(reference) || 0,
    points,
  });
}

function tickerHistoryChart(history, tone, currency = 'USD', rangeKey = '1d') {
  const data = (history || [])
    .map((point) => ({
      value: Number(point.price),
      timestamp: point.time,
      volume: Number(point.volume) || 0,
    }))
    .filter((point) => point.timestamp && Number.isFinite(point.value));

  if (data.length < 2) {
    return '<div class="ticker-chart-empty">No chart history returned for this range.</div>';
  }

  const width = 680;
  const height = 260;
  const plot = { left: 58, right: 18, top: 18, bottom: 38 };
  const plotWidth = width - plot.left - plot.right;
  const plotHeight = height - plot.top - plot.bottom;
  const min = Math.min(...data.map((point) => point.value));
  const max = Math.max(...data.map((point) => point.value));
  const range = max - min || 1;
  const coords = data.map((point, index) => {
    const x =
      plot.left +
      (data.length === 1 ? 0 : (index / (data.length - 1)) * plotWidth);
    const y =
      plot.top + plotHeight - ((point.value - min) / range) * plotHeight;
    return { ...point, x, y };
  });
  const line = coords
    .map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`)
    .join(' ');
  const area = [
    `${plot.left},${height - plot.bottom}`,
    ...coords.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`),
    `${width - plot.right},${height - plot.bottom}`,
  ].join(' ');
  const yTicks = tickerYAxisTicks(min, max, currency, plot, width, height);
  const xTicks = tickerXAxisTicks(coords, rangeKey, plot, height);
  const hoverGroups = coords
    .map((point, index) => {
      const title = formatChartTitle(point.timestamp, point.value, currency);
      const previousX =
        index === 0 ? plot.left : (coords[index - 1].x + point.x) / 2;
      const nextX =
        index === coords.length - 1
          ? width - plot.right
          : (point.x + coords[index + 1].x) / 2;
      const price = lookupMoney(point.value, currency);
      return `
        <g class="chart-hover-group">
          <rect class="chart-hover-zone ticker-chart-hover-zone" x="${previousX.toFixed(1)}" y="${plot.top}" width="${Math.max(1, nextX - previousX).toFixed(1)}" height="${plotHeight}" fill="#ffffff" fill-opacity="0.001" pointer-events="all" data-tooltip="${escapeHtml(title)}" data-hover-price="${escapeHtml(price)}" data-hover-label="${escapeHtml(formatChartTitleLabel(point.timestamp, rangeKey))}">
            <title>${escapeHtml(title)}</title>
          </rect>
          <circle class="chart-hover-dot" cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="3.4"></circle>
        </g>
      `;
    })
    .join('');

  return `
    <svg class="hover-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Ticker price action for selected range">
      <line class="ticker-axis-line" x1="${plot.left}" x2="${plot.left}" y1="${plot.top}" y2="${height - plot.bottom}"></line>
      <line class="ticker-axis-line" x1="${plot.left}" x2="${width - plot.right}" y1="${height - plot.bottom}" y2="${height - plot.bottom}"></line>
      ${yTicks}
      <polygon class="${tone}" points="${area}"></polygon>
      <polyline class="${tone}" points="${line}"></polyline>
      ${xTicks}
      ${hoverGroups}
    </svg>
  `;
}

function tickerYAxisTicks(min, max, currency, plot, width, height) {
  const ticks = [max, min + (max - min) / 2, min];
  return ticks
    .map((tick, index, ticks) => {
      const y =
        plot.top +
        (index / Math.max(1, ticks.length - 1)) *
          (height - plot.top - plot.bottom);
      return `
        <line class="ticker-grid-line" x1="${plot.left}" x2="${width - plot.right}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"></line>
        <text class="ticker-y-axis-label" x="${(plot.left - 9).toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="end">${escapeHtml(lookupMoney(tick, currency))}</text>
      `;
    })
    .join('');
}

function tickerXAxisTicks(coords, rangeKey, plot, height) {
  if (coords.length < 2) return '';

  const indexes = [
    0,
    Math.floor((coords.length - 1) * 0.25),
    Math.floor((coords.length - 1) * 0.5),
    Math.floor((coords.length - 1) * 0.75),
    coords.length - 1,
  ];
  const seen = new Set();

  return indexes
    .map((index) => coords[index])
    .filter(Boolean)
    .filter((point) => {
      const key = `${point.x.toFixed(1)}-${formatTickerAxisLabel(point.timestamp, rangeKey)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((point, index, ticks) => {
      const anchor =
        index === 0 ? 'start' : index === ticks.length - 1 ? 'end' : 'middle';
      return `
        <line class="ticker-axis-tick" x1="${point.x.toFixed(1)}" x2="${point.x.toFixed(1)}" y1="${height - plot.bottom}" y2="${height - plot.bottom + 6}"></line>
        <text class="ticker-x-axis-label" x="${point.x.toFixed(1)}" y="${height - 13}" text-anchor="${anchor}">${escapeHtml(formatTickerAxisLabel(point.timestamp, rangeKey))}</text>
      `;
    })
    .join('');
}

function formatTickerAxisLabel(timestamp, rangeKey) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';

  if (rangeKey === '1d' || rangeKey === '3d') {
    return new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
    }).format(date);
  }

  if (rangeKey === '3y' || rangeKey === 'max') {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      year: '2-digit',
    }).format(date);
  }

  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
  }).format(date);
}

function formatChartTitleLabel(timestamp, rangeKey) {
  if (!timestamp) return 'Hovered Price';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return 'Hovered Price';

  if (rangeKey === '1d' || rangeKey === '3d') {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(date);
  }

  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

function tickerStat([label, value]) {
  return `
    <div class="ticker-stat">
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(value || '--')}</strong>
    </div>
  `;
}

function pulseSessionBands(points, width, chartBottom) {
  if (!points.some((point) => point.timestamp)) return '';

  const runs = [];
  for (const point of points) {
    const session = marketSession(point.timestamp);
    const last = runs.at(-1);
    if (last && last.session === session) {
      last.end = point.x;
      continue;
    }
    runs.push({ session, start: point.x, end: point.x });
  }

  return runs
    .filter((run) => run.session !== 'Other')
    .map((run) => {
      const start = Math.max(0, run.start - 1);
      const end = Math.min(width, run.end + 1);
      const labelX = start + Math.max(18, (end - start) / 2);
      return `
        <rect class="session-band ${sessionClass(run.session)}" x="${start.toFixed(1)}" y="0" width="${Math.max(2, end - start).toFixed(1)}" height="${chartBottom}"></rect>
        <text class="session-label" x="${Math.min(width - 18, labelX).toFixed(1)}" y="9">${escapeHtml(run.session)}</text>
      `;
    })
    .join('');
}

function pulseAxisTicks(points, width, axisY = 70, labelY = 84) {
  const stamped = points.filter((point) => point.timestamp);
  if (stamped.length < 2) return '';

  const targets = [
    stamped[0],
    stamped[Math.floor(stamped.length / 2)],
    stamped[Math.floor((stamped.length - 1) * 0.76)],
  ].filter(Boolean);
  return targets
    .map((point, index) => {
      const x = Math.max(6, Math.min(width - 22, point.x));
      const anchor = index === 0 ? 'start' : 'middle';
      return `
        <line class="pulse-axis-tick" x1="${point.x.toFixed(1)}" x2="${point.x.toFixed(1)}" y1="${axisY - 4}" y2="${axisY + 4}"></line>
        <text class="pulse-axis-label" x="${x.toFixed(1)}" y="${labelY}" text-anchor="${anchor}">${escapeHtml(formatHourLabel(point.timestamp))}</text>
      `;
    })
    .join('');
}

function marketSession(timestamp) {
  const minutes = easternMinutes(timestamp);
  if (minutes === null) return 'Other';
  if (minutes >= 4 * 60 && minutes < 9 * 60 + 30) return 'Pre';
  if (minutes >= 9 * 60 + 30 && minutes < 16 * 60) return 'RTH';
  if (minutes >= 16 * 60 && minutes <= 20 * 60) return 'Post';
  return 'Other';
}

function sessionClass(session) {
  return session === 'Pre'
    ? 'pre'
    : session === 'RTH'
      ? 'rth'
      : session === 'Post'
        ? 'post'
        : '';
}

function easternMinutes(timestamp) {
  if (!timestamp) return null;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value);
  return Number.isFinite(hour) && Number.isFinite(minute)
    ? hour * 60 + minute
    : null;
}

function formatHourLabel(timestamp) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

function historyPerformance(history = []) {
  const points = history
    .map((point) => Number(point.price))
    .filter(Number.isFinite);
  if (points.length < 2) {
    return { available: false, change: 0, changePct: 0 };
  }

  const first = points[0];
  const last = points.at(-1);
  const change = last - first;
  return {
    available: true,
    change,
    changePct: first ? ratio(change, first) : 0,
  };
}

function quoteSnapshot(position) {
  const quote = position.quote || {};
  const last = quote.lastTradePrice || position.currentPrice || 0;
  const rth = quote.lastTradePriceTrHrs || quote.previousClose || 0;
  const extendedMove = rth ? last - rth : 0;
  const extendedPct = rth ? ratio(extendedMove, rth) : 0;
  const delay = Number(quote.delay);
  const hasExtended = Boolean(
    quote.lastTradePrice && rth && Math.abs(extendedMove) > 0.000001,
  );
  const feedLabel = quote.symbol
    ? `<span class="pill">${delay === 0 || position.isRealTime ? 'Realtime' : `${delay || 15}m delay`}</span>`
    : position.isRealTime
      ? '<span class="pill">Realtime</span>'
      : '<span class="pill">Delayed</span>';

  return {
    last,
    rth,
    low: quote.lowPrice || 0,
    high: quote.highPrice || 0,
    previousClose: quote.previousClose || 0,
    extendedMove,
    extendedPct,
    hasExtended,
    feedLabel,
  };
}

function donutChart(positions, totalMarket, totalEquity) {
  const radius = 92;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  const slices = positions
    .map((position, index) => {
      const share = totalMarket
        ? Math.max(position.currentMarketValue, 0) / totalMarket
        : 0;
      const dash = Math.max(0, share * circumference - 2);
      const slice = `
        <circle
          cx="120"
          cy="120"
          r="${radius}"
          fill="none"
          stroke="${colors[index % colors.length]}"
          stroke-width="28"
          stroke-dasharray="${dash} ${circumference - dash}"
          stroke-dashoffset="${-offset}"
          transform="rotate(-90 120 120)"
        >
          <title>${escapeHtml(position.symbol)} ${fmtPct.format(share * 100)}%</title>
        </circle>
      `;
      offset += share * circumference;
      return slice;
    })
    .join('');
  const invested = ratio(totalMarket, totalEquity);

  return `
    <svg class="donut" viewBox="0 0 240 240" role="img" aria-label="Portfolio allocation donut">
      <circle cx="120" cy="120" r="${radius}" fill="none" stroke="#252d38" stroke-width="28"></circle>
      ${slices}
      <text x="120" y="112" class="donut-center-label">Invested</text>
      <text x="120" y="141" class="donut-center-value">${fmtPct.format(invested)}%</text>
    </svg>
  `;
}

function barRow({ label, value, width, color }) {
  const safeWidth = Math.max(0, Math.min(100, width));

  return `
    <div class="bar-row">
      <div class="bar-meta">
        <strong>${escapeHtml(label)}</strong>
        <span>${escapeHtml(value)}</span>
      </div>
      <div class="bar-track">
        <div class="bar-fill" style="width: ${safeWidth}%; background: ${color};"></div>
      </div>
    </div>
  `;
}

function summaryRow([label, value]) {
  return `
    <div class="summary-row">
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(String(value ?? ''))}</strong>
    </div>
  `;
}

function skeletonMetrics() {
  return [
    ['Loading', '…', 'Contacting local server'],
    ['Accounts', '…', 'Waiting for Questrade'],
    ['Positions', '…', 'Waiting for Questrade'],
    ['Status', '…', 'Checking token'],
  ]
    .map(metric)
    .join('');
}

function emptyState(message) {
  return `<div class="empty-state">${escapeHtml(message)}</div>`;
}

function fitMetricValues() {
  requestAnimationFrame(() => {
    document.querySelectorAll('[data-fit-value]').forEach((element) => {
      element.style.fontSize = '';
      let size = Number.parseFloat(getComputedStyle(element).fontSize);
      while (element.scrollWidth > element.clientWidth && size > 16) {
        size -= 1;
        element.style.fontSize = `${size}px`;
      }
    });
  });
}

function readStoredMonitorSymbols() {
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(MONITOR_SYMBOLS_KEY) || '[]',
    );
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map(sanitizeSymbolInput).filter(Boolean))];
  } catch {
    return [];
  }
}

function saveMonitorSymbols() {
  try {
    window.localStorage.setItem(
      MONITOR_SYMBOLS_KEY,
      JSON.stringify(state.monitorSymbols),
    );
  } catch {
    // Local storage is optional; the monitor still works for this session.
  }
}

function readStoredPulsePins() {
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(PULSE_PINS_KEY) || '[]',
    );
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map(sanitizeSymbolInput).filter(Boolean))];
  } catch {
    return [];
  }
}

function savePulsePins() {
  try {
    window.localStorage.setItem(
      PULSE_PINS_KEY,
      JSON.stringify(state.pulsePinnedSymbols),
    );
  } catch {
    // Pinning is optional; the dashboard still works for this session.
  }
}

function readStoredPulseOrder() {
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(PULSE_ORDER_KEY) || '[]',
    );
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map(sanitizeSymbolInput).filter(Boolean))];
  } catch {
    return [];
  }
}

function savePulseOrder() {
  try {
    window.localStorage.setItem(
      PULSE_ORDER_KEY,
      JSON.stringify(state.pulseOrder),
    );
  } catch {
    // Ordering is optional; quote cards still render in portfolio order.
  }
}

function ensureMonitorSymbols() {
  const cleaned = [
    ...new Set(
      (state.monitorSymbols || []).map(sanitizeSymbolInput).filter(Boolean),
    ),
  ];

  if (cleaned.length) {
    state.monitorSymbols = cleaned;
    return;
  }

  const holdings =
    state.portfolio?.all?.positions
      ?.map((position) => sanitizeSymbolInput(position.symbol))
      .filter(Boolean) || [];

  state.monitorSymbols = [
    ...new Set([...DEFAULT_MONITOR_SYMBOLS, ...holdings]),
  ].slice(0, 12);
  saveMonitorSymbols();
}

function sanitizeSymbolInput(value) {
  const symbol = String(value || '')
    .trim()
    .toUpperCase();
  return /^[A-Z0-9.^-]{1,16}$/.test(symbol) ? symbol : '';
}

function defaultLookupSymbol() {
  return (
    state.portfolio?.all?.positions?.[0]?.symbol ||
    state.monitorSymbols.find((symbol) => !symbol.startsWith('^')) ||
    'SPY'
  );
}

function rangeLabel(range) {
  return TICKER_RANGE_LABELS[range] || String(range || '').toUpperCase();
}

function formatChartTitle(timestamp, value, currency = 'USD') {
  const price = lookupMoney(value, currency);
  if (!timestamp) return price;

  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return price;

  const time = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
  return `${time} · ${price}`;
}

function marketBySymbol(symbol) {
  return state.intelligence?.market?.find((item) => item.symbol === symbol);
}

function describeVix(value) {
  if (!Number.isFinite(Number(value)) || value === 0) {
    return { label: 'Unknown', score: 0, className: '' };
  }
  if (value < 15) return { label: 'Calm', score: 2, className: 'green' };
  if (value < 20) return { label: 'Normal', score: 1, className: 'green' };
  if (value < 30) return { label: 'Elevated', score: -1, className: 'amber' };
  return { label: 'Stressed', score: -2, className: 'red' };
}

function describeIndexTone(items) {
  if (!items.length) return { label: 'No index read', score: 0 };
  const average =
    items.reduce((sum, item) => sum + item.changePct, 0) / items.length;
  if (average > 0.8) return { label: 'Risk-on', score: 2 };
  if (average > 0.15) return { label: 'Constructive', score: 1 };
  if (average < -0.8) return { label: 'Risk-off', score: -2 };
  if (average < -0.15) return { label: 'Soft', score: -1 };
  return { label: 'Mixed', score: 0 };
}

function scoreTone(score) {
  if (score >= 3) return 'Constructive';
  if (score <= -2) return 'Defensive';
  return 'Balanced';
}

function signedPct(value) {
  const number = Number(value) || 0;
  return `${number >= 0 ? '+' : ''}${fmtPct.format(number)}%`;
}

function moneyUsd(value) {
  return lookupMoney(value, 'USD');
}

function lookupMoney(value, currency = 'USD') {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency || 'USD',
    maximumFractionDigits: 2,
  }).format(Number.isFinite(Number(value)) ? Number(value) : 0);
}

function signedMoneyUsd(value, currency = 'USD') {
  const number = Number(value) || 0;
  return `${number >= 0 ? '+' : ''}${lookupMoney(number, currency)}`;
}

function relativeDate(value) {
  if (!value) return 'Fresh';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Fresh';
  const minutes = Math.max(
    0,
    Math.round((Date.now() - date.getTime()) / 60000),
  );
  if (minutes < 60) return `${minutes || 1}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Intl.DateTimeFormat('en-CA', {
    month: 'short',
    day: 'numeric',
  }).format(date);
}

function animatedCurrency(key, value, format = 'cad') {
  const number = Number.isFinite(Number(value)) ? Number(value) : 0;
  return `<span class="balance-ticker" data-balance-key="${escapeHtml(key)}" data-balance-value="${number}" data-balance-format="${escapeHtml(format)}">${escapeHtml(formatBalanceValue(number, format))}</span>`;
}

function accountBalanceKey(account, field) {
  return `${account?.id || 'all'}.${field}`;
}

function animateBalanceValues() {
  const elements = [...document.querySelectorAll('[data-balance-key]')];
  if (!elements.length) return;

  const nextValues = { ...state.balanceValues };
  const reduceMotion = window.matchMedia(
    '(prefers-reduced-motion: reduce)',
  ).matches;

  for (const element of elements) {
    const key = element.dataset.balanceKey;
    const next = Number(element.dataset.balanceValue);
    const previous = state.balanceValues[key];
    const format = element.dataset.balanceFormat || 'cad';

    if (!Number.isFinite(next)) continue;

    if (
      Number.isFinite(previous) &&
      Math.abs(previous - next) >= 0.01 &&
      !reduceMotion
    ) {
      rollBalanceValue(element, previous, next, format);
    } else {
      element.textContent = formatBalanceValue(next, format);
    }

    nextValues[key] = next;
  }

  state.balanceValues = nextValues;
}

function rollBalanceValue(element, from, to, format) {
  const startedAt = performance.now();
  const direction = to >= from ? 'up' : 'down';

  element.classList.remove('balance-ticker-up', 'balance-ticker-down');
  element.classList.add(
    'balance-ticker-rolling',
    `balance-ticker-${direction}`,
  );

  const step = (now) => {
    const progress = Math.min(1, (now - startedAt) / BALANCE_ANIMATION_MS);
    const eased = 1 - Math.pow(1 - progress, 3);
    element.textContent = formatBalanceValue(
      from + (to - from) * eased,
      format,
    );

    if (progress < 1) {
      requestAnimationFrame(step);
      return;
    }

    element.textContent = formatBalanceValue(to, format);
    element.classList.remove('balance-ticker-rolling');
  };

  requestAnimationFrame(step);
}

function formatBalanceValue(value, format) {
  if (format === 'signedCad') return signedMoney(value);
  return money(value);
}

function ratio(value, total) {
  return total ? (value / total) * 100 : 0;
}

function money(value) {
  return fmtCurrency.format(Number.isFinite(Number(value)) ? Number(value) : 0);
}

function signedMoney(value) {
  const number = Number(value) || 0;
  return `${number >= 0 ? '+' : ''}${money(number)}`;
}

function signedMoneyOrDash(value) {
  return Number.isFinite(Number(value)) ? signedMoney(value) : 'Unavailable';
}

function signedPctOrDash(value) {
  return Number.isFinite(Number(value)) ? signedPct(value) : '--';
}

function signedClass(value) {
  const number = Number(value) || 0;
  if (number > 0) return 'green';
  if (number < 0) return 'red';
  return '';
}

function formatDateTime(value) {
  if (!value) return 'Unknown';
  return new Intl.DateTimeFormat('en-CA', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function formatTimeOnly(value) {
  if (!value) return 'unknown';
  return new Intl.DateTimeFormat('en-CA', {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(value));
}

function titleCase(value) {
  return String(value).slice(0, 1).toUpperCase() + String(value).slice(1);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}
