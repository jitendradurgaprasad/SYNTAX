const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

/**
 * Resolve native hook paths for the active OS (Windows or macOS).
 */
function getHookPaths({ isPackaged, resourcesPath, appMainDir, platform = process.platform }) {
  if (platform === 'darwin') {
    return {
      platform,
      exePath: isPackaged
        ? path.join(resourcesPath, 'syntax-hook-mac')
        : path.join(appMainDir, '..', '..', 'build', 'syntax-hook-mac'),
      fallbackScriptPath: null,
      fallbackCsPath: null
    };
  }
  if (platform === 'win32') {
    return {
      platform,
      exePath: isPackaged
        ? path.join(resourcesPath, 'syntax-hook.exe')
        : path.join(appMainDir, '..', '..', 'build', 'syntax-hook.exe'),
      fallbackScriptPath: isPackaged
        ? path.join(resourcesPath, 'native', 'run-hook.ps1')
        : path.join(appMainDir, '..', 'native', 'run-hook.ps1'),
      fallbackCsPath: isPackaged
        ? path.join(resourcesPath, 'native', 'SyntaxHook.cs')
        : path.join(appMainDir, '..', 'native', 'SyntaxHook.cs')
    };
  }
  return { platform, exePath: null, fallbackScriptPath: null, fallbackCsPath: null };
}

/**
 * Choose the hook launch command, falling back to PowerShell Add-Type on Windows
 * if the precompiled syntax-hook.exe is missing or blocked (e.g., quarantined by AV).
 */
function resolveHookLaunchTarget(paths, pid, { preferFallback = false, existsSync = fs.existsSync } = {}) {
  if (!preferFallback && paths.exePath && existsSync(paths.exePath)) {
    return {
      mode: 'exe',
      command: paths.exePath,
      args: [`--ignore-pid=${pid}`]
    };
  }

  if (
    paths.platform === 'win32' &&
    paths.fallbackScriptPath &&
    paths.fallbackCsPath &&
    existsSync(paths.fallbackScriptPath) &&
    existsSync(paths.fallbackCsPath)
  ) {
    return {
      mode: 'powershell',
      command: 'powershell.exe',
      args: [
        '-STA',
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        paths.fallbackScriptPath,
        '-CsPath',
        paths.fallbackCsPath,
        '-IgnorePid',
        String(pid)
      ]
    };
  }

  return null;
}

/**
 * Manage the native Windows hook process with crash-free error handling and
 * automatic fallback so missing/quarantined executables never crash Electron.
 */
function createHookController({
  paths,
  pid,
  spawnFn = spawn,
  existsSync = fs.existsSync,
  onMessage = () => {},
  onStatusChange = () => {},
  maxRestarts = 5,
  restartDelayMs = 1500
}) {
  let hookProcess = null;
  let restartTimer = null;
  let restarts = 0;
  let forceFallback = false;
  let isStopping = false;

  function clearRestartTimer() {
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
  }

  function scheduleRestart() {
    if (isStopping || restartTimer) return;
    if (restarts >= maxRestarts) {
      onStatusChange({ active: false, mode: null, reason: 'max_restarts' });
      return;
    }
    restarts += 1;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      start();
    }, restartDelayMs);
  }

  function start() {
    if (isStopping) return false;
    clearRestartTimer();

    const target = resolveHookLaunchTarget(paths, pid, {
      preferFallback: forceFallback,
      existsSync
    });

    if (!target) {
      console.error('Native hook unavailable: neither syntax-hook.exe nor PowerShell fallback files were found.');
      onStatusChange({ active: false, mode: null, reason: 'unavailable' });
      return false;
    }

    let proc;
    try {
      proc = spawnFn(target.command, target.args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
    } catch (err) {
      console.error(`Failed to launch native hook (${target.mode}):`, err.message);
      if (target.mode === 'exe' && !forceFallback) {
        forceFallback = true;
        return start();
      }
      scheduleRestart();
      return false;
    }

    hookProcess = proc;
    let buffer = '';
    let gotReady = false;
    let errored = false;

    if (proc.stdin) {
      proc.stdin.on('error', () => {
        // Ignore EPIPE when writing during shutdown or crash
      });
    }

    if (proc.stdout) {
      proc.stdout.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let nlIdx;
        while ((nlIdx = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, nlIdx).trim();
          buffer = buffer.slice(nlIdx + 1);
          if (!line) continue;

          try {
            const msg = JSON.parse(line);
            if (msg.type === 'ready') {
              gotReady = true;
              restarts = 0;
              onStatusChange({ active: true, mode: target.mode });
            }
            onMessage(msg);
          } catch (err) {
            console.error('Hook parse error:', err);
          }
        }
      });
    }

    if (proc.stderr) {
      proc.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8').trim();
        if (text) {
          console.error(`Hook stderr (${target.mode}):`, text);
        }
      });
    }

    proc.on('error', (err) => {
      errored = true;
      if (hookProcess === proc) {
        hookProcess = null;
      }
      console.error(`Native hook process error (${target.mode}):`, err.message);
      if (isStopping) return;

      if (target.mode === 'exe' && !forceFallback) {
        forceFallback = true;
        start();
        return;
      }
      scheduleRestart();
    });

    proc.on('exit', (code) => {
      if (hookProcess === proc) {
        hookProcess = null;
      }
      if (isStopping || errored) return;

      if (target.mode === 'exe' && !gotReady && code !== 0 && !forceFallback) {
        forceFallback = true;
        start();
        return;
      }
      scheduleRestart();
    });

    return true;
  }

  function send(obj) {
    if (hookProcess && hookProcess.stdin && !hookProcess.stdin.destroyed) {
      try {
        hookProcess.stdin.write(JSON.stringify(obj) + '\n');
      } catch {
        // ignore write errors
      }
    }
  }

  function stop() {
    isStopping = true;
    clearRestartTimer();
    if (hookProcess && !hookProcess.killed) {
      try {
        hookProcess.kill();
      } catch {
        // ignore kill errors
      }
    }
    hookProcess = null;
  }

  return { start, send, stop };
}

module.exports = {
  getHookPaths,
  resolveHookLaunchTarget,
  createHookController
};
