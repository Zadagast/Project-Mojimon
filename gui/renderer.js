(function () {
  // DOM Elements
  const btnStart = document.getElementById('btn-start');
  const btnStop = document.getElementById('btn-stop');
  const btnRestart = document.getElementById('btn-restart');
  const btnLaunchClient = document.getElementById('btn-launch-client');

  const serverStatusDot = document.getElementById('server-status-dot');
  const serverStatusText = document.getElementById('server-status-text');
  const serverPid = document.getElementById('server-pid');
  const serverUptime = document.getElementById('server-uptime');
  const clientStatusBadge = document.getElementById('client-status-badge');



  const terminalOutput = document.getElementById('terminal-output');
  const logSearch = document.getElementById('log-search');
  const btnAutoscroll = document.getElementById('btn-autoscroll');
  const btnCopyLogs = document.getElementById('btn-copy-logs');
  const btnClearLogs = document.getElementById('btn-clear-logs');

  // Guard for Browser Mode (opened directly in browser)
  if (typeof window.api === 'undefined') {
    const showBrowserWarning = () => {
      const warningEl = document.getElementById('browser-warning');
      if (warningEl) {
        warningEl.style.display = 'flex';
      }
      // Disable control buttons
      btnStart.disabled = true;
      btnStop.disabled = true;
      btnRestart.disabled = true;
      btnLaunchClient.disabled = true;
      logSearch.disabled = true;
      btnAutoscroll.disabled = true;
      btnCopyLogs.disabled = true;
      btnClearLogs.disabled = true;
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', showBrowserWarning);
    } else {
      showBrowserWarning();
    }
    
    console.warn('[Mojimon GUI] System API not detected. Control panel running in fallback browser mode.');
    return; // Exit script safely to prevent crashing on window.api references
  }

  // App State (only declared if running in Electron)
  let isAutoscroll = true;
  let logsArray = [];
  let uptimeInterval = null;
  let uptimeSeconds = 0;
  const MAX_LOGS = 1000;

  // Initialize state from Main Process
  async function init() {
    const state = await window.api.getInitialState();
    updateStatusUI(state);
    
    if (state.status === 'online') {
      startUptimeCounter(state.uptime);
    }
  }

  // ----------------------------------------------------
  // UI State Updates
  // ----------------------------------------------------
  function updateStatusUI(statusObj) {
    const { server, client, uptime, pid } = statusObj;
    
    // 1. Update Server Status
    serverStatusText.textContent = server.toUpperCase();
    serverStatusDot.className = `status-dot ${server}`;
    
    if (server === 'online') {
      btnStart.disabled = true;
      btnStop.disabled = false;
      btnRestart.disabled = false;
      serverPid.textContent = pid || '--';
      startUptimeCounter(uptime);
    } else if (server === 'starting') {
      btnStart.disabled = true;
      btnStop.disabled = false; // Allow stopping while starting
      btnRestart.disabled = true;
      serverPid.textContent = '...';
    } else {
      // offline
      btnStart.disabled = false;
      btnStop.disabled = true;
      btnRestart.disabled = true;
      serverPid.textContent = '--';
      stopUptimeCounter();
    }

    // 2. Update Client Status
    clientStatusBadge.textContent = client.charAt(0).toUpperCase() + client.slice(1);
    clientStatusBadge.className = `client-badge ${client}`;
  }

  // ----------------------------------------------------
  // Uptime Clock
  // ----------------------------------------------------
  function startUptimeCounter(initialSeconds) {
    if (uptimeInterval) clearInterval(uptimeInterval);
    uptimeSeconds = initialSeconds;
    updateUptimeUI();
    uptimeInterval = setInterval(() => {
      uptimeSeconds++;
      updateUptimeUI();
    }, 1000);
  }

  // ----------------------------------------------------
  // Helper: Strip ANSI Escapes & Print Logs
  // ----------------------------------------------------
  function stripAnsiEscapes(text) {
    return text.replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, '');
  }

  function appendLogLine(logObj) {
    const cleanText = stripAnsiEscapes(logObj.text);
    const lines = cleanText.split(/\r?\n/);
    
    for (const line of lines) {
      if (!line.trim() && lines.length > 1) continue;
      
      const formattedObj = {
        timestamp: logObj.timestamp || new Date().toLocaleTimeString(),
        text: line,
        isError: logObj.isError
      };

      logsArray.push(formattedObj);
      
      if (passesFilter(line)) {
        renderLogLine(formattedObj);
      }
    }

    if (isAutoscroll) {
      terminalOutput.scrollTop = terminalOutput.scrollHeight;
    }

    // Trim old logs if over the cap
    while (logsArray.length > MAX_LOGS) {
      logsArray.shift();
      if (terminalOutput.firstChild) {
        terminalOutput.removeChild(terminalOutput.firstChild);
      }
    }
  }

  function renderLogLine(logObj) {
    const lineDiv = document.createElement('div');
    lineDiv.className = 'log-line';
    
    if (logObj.isError || logObj.text.toLowerCase().includes('error') || logObj.text.toLowerCase().includes('failed')) {
      lineDiv.classList.add('error-line');
    } else if (logObj.text.startsWith('[System]')) {
      lineDiv.classList.add('system-line');
    } else if (logObj.text.startsWith('[Client Dev]') || logObj.text.startsWith('[Client Error]')) {
      lineDiv.classList.add('client-log-line');
    }

    const timeSpan = document.createElement('span');
    timeSpan.className = 'log-time';
    timeSpan.textContent = `[${logObj.timestamp}]`;
    
    const textSpan = document.createElement('span');
    textSpan.className = 'log-text';
    textSpan.textContent = logObj.text;

    lineDiv.appendChild(timeSpan);
    lineDiv.appendChild(textSpan);
    terminalOutput.appendChild(lineDiv);
  }

  function passesFilter(text) {
    const filterText = logSearch.value.toLowerCase().trim();
    if (!filterText) return true;
    return text.toLowerCase().includes(filterText);
  }

  function filterLogs() {
    terminalOutput.innerHTML = '';
    for (const log of logsArray) {
      if (passesFilter(log.text)) {
        renderLogLine(log);
      }
    }
    if (isAutoscroll) {
      terminalOutput.scrollTop = terminalOutput.scrollHeight;
    }
  }

  function stopUptimeCounter() {
    if (uptimeInterval) {
      clearInterval(uptimeInterval);
      uptimeInterval = null;
    }
    uptimeSeconds = 0;
    serverUptime.textContent = '00:00:00';
  }

  function updateUptimeUI() {
    const hrs = String(Math.floor(uptimeSeconds / 3600)).padStart(2, '0');
    const mins = String(Math.floor((uptimeSeconds % 3600) / 60)).padStart(2, '0');
    const secs = String(uptimeSeconds % 60).padStart(2, '0');
    serverUptime.textContent = `${hrs}:${mins}:${secs}`;
  }

  // ----------------------------------------------------
  // IPC Event Listeners
  // ----------------------------------------------------
  window.api.onLogReceived((logObj) => {
    appendLogLine(logObj);
  });

  window.api.onStatusChanged((statusObj) => {
    updateStatusUI(statusObj);
  });



  // ----------------------------------------------------
  // Action Button Listeners
  // ----------------------------------------------------
  btnStart.addEventListener('click', async () => {
    btnStart.disabled = true;
    const res = await window.api.startServer();
    if (!res.success) {
      appendLogLine({
        timestamp: new Date().toLocaleTimeString(),
        text: `[System Error] ${res.error}`,
        isError: true
      });
    }
  });

  btnStop.addEventListener('click', async () => {
    btnStop.disabled = true;
    await window.api.stopServer();
  });

  btnRestart.addEventListener('click', async () => {
    btnRestart.disabled = true;
    await window.api.restartServer();
  });

  btnLaunchClient.addEventListener('click', async () => {
    const res = await window.api.launchClient();
    if (!res.success) {
      appendLogLine({
        timestamp: new Date().toLocaleTimeString(),
        text: `[System Error] Client launch failed: ${res.error}`,
        isError: true
      });
    }
  });

  // Window Controls Click Listeners
  const btnMinimize = document.getElementById('btn-minimize');
  const btnClose = document.getElementById('btn-close');
  if (btnMinimize && btnClose) {
    btnMinimize.addEventListener('click', () => window.api.minimizeWindow());
    btnClose.addEventListener('click', () => window.api.closeWindow());
  }

  // ----------------------------------------------------
  // Console Utility Listeners
  // ----------------------------------------------------
  logSearch.addEventListener('input', () => {
    filterLogs();
  });

  btnAutoscroll.addEventListener('click', () => {
    isAutoscroll = !isAutoscroll;
    btnAutoscroll.classList.toggle('active', isAutoscroll);
    if (isAutoscroll) {
      terminalOutput.scrollTop = terminalOutput.scrollHeight;
    }
  });

  btnCopyLogs.addEventListener('click', () => {
    const fullLogText = logsArray.map(log => `[${log.timestamp}] ${log.text}`).join('\n');
    navigator.clipboard.writeText(fullLogText).then(() => {
      const originalText = btnCopyLogs.textContent;
      btnCopyLogs.textContent = 'Copied!';
      btnCopyLogs.classList.add('active');
      setTimeout(() => {
        btnCopyLogs.textContent = originalText;
        btnCopyLogs.classList.remove('active');
      }, 1500);
    }).catch(err => {
      console.error('Failed to copy logs', err);
    });
  });

  btnClearLogs.addEventListener('click', () => {
    logsArray = [];
    terminalOutput.innerHTML = '';
    appendLogLine({
      timestamp: new Date().toLocaleTimeString(),
      text: '[System] Console history cleared.'
    });
  });

  // Run normal init
  init();
})();
