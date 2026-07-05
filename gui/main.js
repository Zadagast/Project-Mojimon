const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const { spawn, exec } = require('child_process');
const net = require('net');

const fs = require('fs');

let mainWindow;
let serverProcess = null;
let clientProcess = null;
let serverStatus = 'offline'; // 'offline' | 'starting' | 'online'
let clientStatus = 'offline'; // 'offline' | 'starting' | 'online'

let serverStartTime = null;

// Paths resolving recursively to find project root (supporting packaged .exe/.app modes)
function findProjectRoot() {
  let currentDir = app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, '..');
  
  for (let i = 0; i < 5; i++) {
    const serverExists = fs.existsSync(path.join(currentDir, 'server'));
    const clientExists = fs.existsSync(path.join(currentDir, 'client'));
    if (serverExists && clientExists) {
      return currentDir;
    }
    const parent = path.dirname(currentDir);
    if (parent === currentDir) break;
    currentDir = parent;
  }
  
  // Fallback
  return app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, '..');
}

const projectRoot = findProjectRoot();
const serverDir = path.join(projectRoot, 'server');
const clientDir = path.join(projectRoot, 'client');

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 720,
    minWidth: 800,
    minHeight: 600,
    titleBarStyle: 'hidden',
    backgroundColor: '#0B0D19',
    show: false, // Hide window initially to prevent blank flashing
    icon: path.join(__dirname, 'icon.png'), // placeholder/default
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  
  // Remove default menu
  mainWindow.setMenu(null);

  // Show window only when content is ready to be painted
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    cleanup();
  });
}

// Clean up child processes on exit
function cleanup() {
  killProcessGroup(serverProcess);
  killProcessGroup(clientProcess);
  serverProcess = null;
  clientProcess = null;
}

app.on('ready', createWindow);

app.on('window-all-closed', () => {
  cleanup();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow();
  }
});

// IPC Event Handlers
ipcMain.on('window:minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.on('window:close', () => {
  if (mainWindow) mainWindow.close();
});

ipcMain.handle('server:get-state', () => {
  return {
    status: serverStatus,
    clientStatus: clientStatus,
    port: 2567,
    clientPort: 5173,
    uptime: serverStartTime ? Math.floor((Date.now() - serverStartTime) / 1000) : 0,
    platform: process.platform
  };
});

async function startServer() {
  if (serverStatus !== 'offline') return { success: false, error: 'Server is already running or starting.' };
  
  logToUI('[System] Checking port 2567 compatibility...');
  try {
    await killProcessOnPort(2567);
  } catch (err) {
    logToUI(`[System] Warning during port cleanup: ${err.message}`);
  }

  logToUI('[System] Launching server process...');
  setServerStatus('starting');

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  
  // Detach process on Unix to create a process group
  const spawnOptions = {
    cwd: serverDir,
    detached: process.platform !== 'win32',
    shell: true
  };

  try {
    serverProcess = spawn(npmCmd, ['run', 'dev'], spawnOptions);
  } catch (err) {
    logToUI(`[System Error] Failed to launch server process: ${err.message}`, true);
    setServerStatus('offline');
    return { success: false, error: err.message };
  }

  // Handle asynchronous spawn failures (e.g. npm not found / ENOENT), which are
  // emitted as 'error' events rather than thrown synchronously above.
  serverProcess.on('error', (err) => {
    logToUI(`[System Error] Server process error: ${err.message}`, true);
    serverProcess = null;
    setServerStatus('offline');
    serverStartTime = null;
  });

  // Handle stdout
  serverProcess.stdout.on('data', (data) => {
    logToUI(data.toString());
  });

  // Handle stderr
  serverProcess.stderr.on('data', (data) => {
    logToUI(`[Server Error] ${data.toString()}`, true);
  });

  // Handle close
  serverProcess.on('close', (code) => {
    logToUI(`[System] Server process exited with code ${code}`);
    serverProcess = null;
    setServerStatus('offline');
    serverStartTime = null;
  });

  // Wait for the port to open
  startPortMonitoring(2567);

  return { success: true };
}

ipcMain.handle('server:start', () => startServer());

ipcMain.handle('server:stop', async () => {
  if (serverStatus === 'offline') return { success: false, error: 'Server is already offline.' };
  
  logToUI('[System] Initiating server shutdown sequence...');
  killProcessGroup(serverProcess);
  serverProcess = null;
  setServerStatus('offline');
  serverStartTime = null;
  
  if (clientProcess) {
    logToUI('[System] Stopping client dev server...');
    killProcessGroup(clientProcess);
    clientProcess = null;
    setClientStatus('offline');
  }
  
  return { success: true };
});

ipcMain.handle('server:restart', async () => {
  logToUI('[System] Restarting server...');
  if (serverStatus !== 'offline') {
    killProcessGroup(serverProcess);
    serverProcess = null;
    setServerStatus('offline');
    serverStartTime = null;
    
    if (clientProcess) {
      logToUI('[System] Stopping client dev server...');
      killProcessGroup(clientProcess);
      clientProcess = null;
      setClientStatus('offline');
    }
    // Wait briefly for ports to clear
    await new Promise(r => setTimeout(r, 1000));
  }
  return startServer();
});

async function launchClientProcess(openBrowser = true) {
  const clientUrl = 'http://localhost:5173';
  logToUI('[System] Checking if client application is running...');

  const isClientRunning = await checkPortOpen(5173);
  if (isClientRunning) {
    if (openBrowser) {
      logToUI(`[System] Client already running. Opening URL in default browser: ${clientUrl}`);
      shell.openExternal(clientUrl);
    } else {
      logToUI(`[System] Client already running on port 5173.`);
    }
    setClientStatus('online');
    return { success: true };
  }

  logToUI('[System] Client dev server is not active. Launching client dev server...');
  setClientStatus('starting');

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const spawnOptions = {
    cwd: clientDir,
    detached: process.platform !== 'win32',
    shell: true
  };

  try {
    clientProcess = spawn(npmCmd, ['run', 'dev'], spawnOptions);
  } catch (err) {
    logToUI(`[System Error] Failed to launch client: ${err.message}`, true);
    setClientStatus('offline');
    return { success: false, error: err.message };
  }

  // Handle asynchronous spawn failures (emitted as 'error' events, not thrown).
  clientProcess.on('error', (err) => {
    logToUI(`[System Error] Client process error: ${err.message}`, true);
    clientProcess = null;
    setClientStatus('offline');
  });

  clientProcess.stdout.on('data', (data) => {
    // We can redirect client logs to the terminal or ignore. Let's print a subset or log gently
    const logStr = data.toString();
    if (logStr.includes('Local:') || logStr.includes('ready in')) {
      logToUI(`[Client Dev] ${logStr.trim()}`);
    }
  });

  clientProcess.stderr.on('data', (data) => {
    logToUI(`[Client Error] ${data.toString()}`, true);
  });

  clientProcess.on('close', (code) => {
    logToUI(`[System] Client process exited with code ${code}`);
    clientProcess = null;
    setClientStatus('offline');
  });

  // Wait for port 5173 to open, then launch browser if requested
  let attempts = 0;
  const interval = setInterval(async () => {
    attempts++;
    const open = await checkPortOpen(5173);
    if (open) {
      clearInterval(interval);
      if (openBrowser) {
        logToUI(`[System] Client dev server online. Launching: ${clientUrl}`);
        shell.openExternal(clientUrl);
      } else {
        logToUI(`[System] Client dev server online on port 5173.`);
      }
      setClientStatus('online');
    } else if (attempts > 20) { // 10 seconds timeout
      clearInterval(interval);
      logToUI('[System Error] Client launch timed out (10s). Please check logs.', true);
      setClientStatus('offline');
    }
  }, 500);

  return { success: true };
}

ipcMain.handle('client:launch', async () => {
  return launchClientProcess(true);
});

// Helper: Stream logs to UI
function logToUI(message, isError = false) {
  if (mainWindow) {
    mainWindow.webContents.send('server:log', {
      timestamp: new Date().toLocaleTimeString(),
      text: message,
      isError
    });
  }
}

// Helper: Update server status
function setServerStatus(status) {
  serverStatus = status;
  if (mainWindow) {
    mainWindow.webContents.send('server:status', {
      server: serverStatus,
      client: clientStatus,
      uptime: serverStartTime ? Math.floor((Date.now() - serverStartTime) / 1000) : 0,
      pid: serverProcess ? serverProcess.pid : null
    });
  }
}

function setClientStatus(status) {
  clientStatus = status;
  if (mainWindow) {
    mainWindow.webContents.send('server:status', {
      server: serverStatus,
      client: clientStatus,
      uptime: serverStartTime ? Math.floor((Date.now() - serverStartTime) / 1000) : 0,
      pid: serverProcess ? serverProcess.pid : null
    });
  }
}

// Helper: Check if network port is open
function checkPortOpen(port, host = '127.0.0.1', timeout = 500) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const onError = () => {
      socket.destroy();
      resolve(false);
    };
    socket.setTimeout(timeout);
    socket.once('error', onError);
    socket.once('timeout', onError);
    socket.connect(port, host, () => {
      socket.end();
      resolve(true);
    });
  });
}

// Helper: Poll port until it opens
function startPortMonitoring(port) {
  let attempts = 0;
  const interval = setInterval(async () => {
    attempts++;
    const open = await checkPortOpen(port);
    if (open) {
      clearInterval(interval);
      logToUI(`[System] Server is listening on port ${port}. Online!`);
      serverStartTime = Date.now();
      setServerStatus('online');
      
      // Auto-launch Vite client once server is listening, but don't open browser window
      launchClientProcess(false);
    } else if (attempts > 30) { // 15 seconds max
      clearInterval(interval);
      logToUI('[System Warning] Port monitoring timed out. The server process is running but port is not responding.', true);
      // Fallback: set online anyway since process is running
      serverStartTime = Date.now();
      setServerStatus('online');
      
      // Auto-launch Vite client even if port check timed out, but don't open browser window
      launchClientProcess(false);
    }
  }, 500);
}



// Helper: Kill process tree
function killProcessGroup(child) {
  if (!child) return;
  const pid = child.pid;
  logToUI(`[System] Terminating process group for PID ${pid}...`);
  if (process.platform === 'win32') {
    exec(`taskkill /F /T /PID ${pid}`, (err) => {
      if (err) {
        logToUI(`[System Warning] taskkill encountered an issue: ${err.message}`);
      }
    });
  } else {
    try {
      // Kill the whole process group (-pid)
      process.kill(-pid, 'SIGKILL');
    } catch (err) {
      // Fallback
      try {
        child.kill('SIGKILL');
      } catch (innerErr) {
        logToUI(`[System Warning] POSIX kill failed: ${innerErr.message}`);
      }
    }
  }
}

// Helper: Port check & clean
function killProcessOnPort(port) {
  return new Promise((resolve, reject) => {
    if (process.platform === 'win32') {
      exec(`netstat -ano | findstr :${port}`, (err, stdout) => {
        if (err || !stdout) return resolve(); // Port is free
        const lines = stdout.trim().split('\n');
        const pids = new Set();
        for (const line of lines) {
          const parts = line.trim().split(/\s+/);
          // netstat columns: Proto, Local Addr, Foreign Addr, State, PID
          // Sometimes State is missing for UDP, but for TCP it's 5 columns.
          if (parts.length >= 5) {
            const pid = parts[parts.length - 1];
            if (pid && pid !== '0') pids.add(pid);
          }
        }
        if (pids.size === 0) return resolve();
        
        logToUI(`[System] Found port conflict. Port ${port} is occupied by PID(s): ${Array.from(pids).join(', ')}. Resolving conflict...`);
        let killedCount = 0;
        const pidArray = Array.from(pids);
        for (const pid of pidArray) {
          exec(`taskkill /F /PID ${pid}`, (killErr) => {
            if (!killErr) {
              logToUI(`[System] Successfully terminated conflicting PID ${pid}.`);
            }
            killedCount++;
            if (killedCount === pidArray.length) {
              // Wait 1s for port to release
              setTimeout(resolve, 1000);
            }
          });
        }
      });
    } else {
      // macOS/Linux
      exec(`lsof -i :${port} -t`, (err, stdout) => {
        if (err || !stdout) return resolve(); // Port is free
        const pids = stdout.trim().split('\n').filter(Boolean);
        if (pids.length === 0) return resolve();
        
        logToUI(`[System] Found port conflict. Port ${port} is occupied by PID(s): ${pids.join(', ')}. Resolving conflict...`);
        let killedCount = 0;
        for (const pid of pids) {
          exec(`kill -9 ${pid}`, (killErr) => {
            if (!killErr) {
              logToUI(`[System] Successfully terminated conflicting PID ${pid}.`);
            }
            killedCount++;
            if (killedCount === pids.length) {
              // Wait 1s for port to release
              setTimeout(resolve, 1000);
            }
          });
        }
      });
    }
  });
}
