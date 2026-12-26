/**
 * Python 环境检测与自动安装服务
 * 首次启动时检测 Python 是否可用，并自动安装 sidecar 依赖
 */
import { logger } from './logger';

import { app } from 'electron';
import { spawn, execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import fs from 'fs';
import os from 'os';

const execFileAsync = promisify(execFile);

/**
 * Clean environment for child Python processes.
 * Host shells (IDEs, agent runtimes, Conda wrappers) often inject PYTHONPATH or
 * PYTHONHOME pointing at their own shim/stdlib. Passing those through to an
 * unrelated interpreter causes fatal `No module named 'encodings'` crashes.
 */
export function getCleanPythonEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PYTHONPATH;
  delete env.PYTHONHOME;
  delete env.PYTHONSTARTUP;
  env.PYTHONIOENCODING = 'utf-8';
  env.PYTHONUTF8 = '1';
  return env;
}

interface PythonCheckResult {
  available: boolean;
  version?: string;
  path?: string;
  error?: string;
}

interface SetupStatus {
  pythonChecked: boolean;
  pythonAvailable: boolean;
  dependenciesInstalled: boolean;
  pythonExecutable?: string;
  lastError?: string;
}

const SETUP_STATUS_KEY = 'python-setup-status';
const SETUP_LOG_FILE = 'python-setup.log';

/**
 * 获取 setup 状态文件路径
 */
function getStatusFilePath(): string {
  return path.join(app.getPath('userData'), `${SETUP_STATUS_KEY}.json`);
}

/**
 * 读取 setup 状态
 */
function readSetupStatus(): SetupStatus {
  try {
    const filePath = getStatusFilePath();
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    }
  } catch {
    // ignore
  }
  return {
    pythonChecked: false,
    pythonAvailable: false,
    dependenciesInstalled: false,
  };
}

/**
 * 保存 setup 状态
 */
function saveSetupStatus(status: SetupStatus): void {
  try {
    fs.writeFileSync(getStatusFilePath(), JSON.stringify(status, null, 2));
  } catch {
    // ignore
  }
}

/**
 * 写入 setup 日志
 */
function logSetup(message: string): void {
  const logPath = path.join(app.getPath('userData'), SETUP_LOG_FILE);
  const timestamp = new Date().toISOString();
  fs.appendFileSync(logPath, `[${timestamp}] ${message}\n`);
  logger.info(`[PythonSetup] ${message}`);
}

/**
 * 检测 Python 是否可用
 */
export async function checkPython(): Promise<PythonCheckResult> {
  // Resolve each candidate by EXECUTING it (broken installs missing python3xx.dll
  // fail immediately and are skipped) and reading its real sys.executable.
  // Python 3.9–3.12 only: laion-clap/torch wheels do not support 3.13+ yet.
  const localPy = (ver: string) => path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python', ver, 'python.exe');
  const candidates: Array<{ cmd: string; args: string[] }> = [];
  if (process.env.SAMPLERHUB_PYTHON) candidates.push({ cmd: process.env.SAMPLERHUB_PYTHON, args: [] });
  if (os.platform() === 'win32') {
    candidates.push(
      { cmd: 'py', args: ['-3.12'] },
      { cmd: 'py', args: ['-3.11'] },
      { cmd: 'C:\\Python312\\python.exe', args: [] },
      { cmd: 'C:\\Python311\\python.exe', args: [] },
      { cmd: localPy('Python312'), args: [] },
      { cmd: localPy('Python311'), args: [] },
      { cmd: 'python', args: [] },
      { cmd: 'python3', args: [] },
    );
  } else {
    candidates.push({ cmd: 'python3', args: [] }, { cmd: 'python', args: [] });
  }

  const seenExe = new Set<string>();
  let lastErr = 'Python 3.9–3.12 not found. Please install Python 3.12 (64-bit) from https://python.org';
  for (const cand of candidates) {
    if (cand.cmd.includes('\\') || cand.cmd.includes('/')) {
      if (!fs.existsSync(cand.cmd)) continue;
    }
    try {
      const { stdout } = await execFileAsync(
        cand.cmd,
        [...cand.args, '-c', 'import sys, json; print(json.dumps({"major": sys.version_info[0], "minor": sys.version_info[1], "exe": sys.executable}))'],
        { timeout: 4000, env: getCleanPythonEnv(), windowsHide: true, maxBuffer: 64 * 1024 },
      );
      const line = String(stdout).trim().split(/\r?\n/).pop() || '';
      const info = JSON.parse(line) as { major: number; minor: number; exe: string };
      const key = (info.exe || '').toLowerCase();
      if (!info.exe || seenExe.has(key)) continue;
      seenExe.add(key);
      if (info.major !== 3 || info.minor < 9 || info.minor > 12) {
        lastErr = `Found Python ${info.major}.${info.minor} at ${info.exe}, but AI sidecar requires Python 3.9–3.12`;
        continue;
      }
      // Quick sanity check that stdlib codecs actually import cleanly.
      await execFileAsync(info.exe, ['-c', 'import encodings'], { timeout: 3000, env: getCleanPythonEnv(), windowsHide: true });
      return {
        available: true,
        version: `Python ${info.major}.${info.minor}`,
        path: info.exe,
      };
    } catch (err) {
      lastErr = `${cand.cmd}: ${(err as Error)?.message?.slice(0, 120) || 'unavailable'}`;
    }
  }

  return { available: false, error: lastErr };
}

/**
 * 获取 sidecar 代码路径（开发环境 vs 生产环境）
 */
function getSidecarCodePath(): string {
  const isDev = !app.isPackaged;
  if (isDev) {
    return path.join(process.cwd(), 'apps', 'analyzer');
  }
  // 生产环境：extraResources 复制到 resources/analyzer
  return path.join(process.resourcesPath, 'analyzer');
}

/**
 * 安装 Python 依赖
 */
export async function installPythonDependencies(
  pythonPath: string,
  onProgress?: (message: string) => void
): Promise<{ success: boolean; error?: string }> {
  const sidecarPath = getSidecarCodePath();
  const requirementsPath = path.join(sidecarPath, 'requirements.txt');

  if (!fs.existsSync(requirementsPath)) {
    return {
      success: false,
      error: `requirements.txt not found at ${requirementsPath}`,
    };
  }

  logSetup(`Installing dependencies from ${requirementsPath}`);
  onProgress?.('正在安装 Python 依赖，这可能需要几分钟...');

  return new Promise((resolve) => {
    const pipArgs = [
      '-m', 'pip', 'install',
      '-r', requirementsPath,
      '--user',
      '--no-warn-script-location',
      '--no-cache-dir',
    ];

    // Windows 上可能需要使用 python -m pip
    const spawnCmd = os.platform() === 'win32' ? pythonPath : pythonPath;

    const child = spawn(spawnCmd, pipArgs, {
      cwd: sidecarPath,
      windowsHide: true,
      env: {
        ...getCleanPythonEnv(),
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
      },
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (data) => {
      const line = data.toString();
      stdout += line;
      logSetup(`[pip stdout] ${line.trim()}`);
      onProgress?.(line.trim());
    });

    child.stderr.on('data', (data) => {
      const line = data.toString();
      stderr += line;
      logSetup(`[pip stderr] ${line.trim()}`);
      // stderr 不一定是错误，pip 会把进度信息输出到 stderr
      onProgress?.(line.trim());
    });

    child.on('close', (code) => {
      if (code === 0) {
        logSetup('Dependencies installed successfully');
        resolve({ success: true });
      } else {
        const error = `pip install failed with code ${code}. stderr: ${stderr.slice(-500)}`;
        logSetup(error);
        resolve({ success: false, error });
      }
    });

    child.on('error', (err) => {
      const error = `Failed to spawn pip: ${err.message}`;
      logSetup(error);
      resolve({ success: false, error });
    });
  });
}

/**
 * 验证关键依赖是否已安装
 */
export async function verifyDependencies(pythonPath: string): Promise<boolean> {
  try {
    // Probe with find_spec instead of importing torch/librosa: importing torch
    // cold-loads hundreds of MB of DLLs and costs 5-20s of CPU/disk per check.
    const code = "import importlib.util as u, sys; sys.exit(0 if all(u.find_spec(m) is not None for m in ('fastapi','uvicorn','torch','numpy','librosa')) else 1)";
    await execFileAsync(pythonPath, ['-c', code], {
      timeout: 10000,
      env: getCleanPythonEnv(),
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * 主入口：运行完整的 Python 环境设置流程
 */
interface SetupRunResult {
  success: boolean;
  pythonAvailable: boolean;
  dependenciesInstalled: boolean;
  pythonPath?: string;
  error?: string;
}

let setupInFlight: Promise<SetupRunResult> | null = null;

export function runPythonSetup(
  onProgress?: (message: string) => void
): Promise<SetupRunResult> {
  if (setupInFlight) return setupInFlight;
  setupInFlight = doRunPythonSetup(onProgress).finally(() => { setupInFlight = null; });
  return setupInFlight;
}

async function doRunPythonSetup(
  onProgress?: (message: string) => void
): Promise<SetupRunResult> {
  const status = readSetupStatus();

  // 如果已经检查过且都成功，直接返回
  if (status.pythonChecked && status.pythonAvailable && status.dependenciesInstalled) {
    logSetup('Setup already completed, skipping');
    return {
      success: true,
      pythonAvailable: true,
      dependenciesInstalled: true,
    };
  }

  logSetup('Starting Python environment setup...');
  onProgress?.('正在检测 Python 环境...');

  // 1. 检测 Python
  const pythonCheck = await checkPython();
  status.pythonChecked = true;
  status.pythonAvailable = pythonCheck.available;

  if (!pythonCheck.available) {
    const error = pythonCheck.error || 'Python not available';
    status.lastError = error;
    saveSetupStatus(status);
    logSetup(`Python check failed: ${error}`);
    return {
      success: false,
      pythonAvailable: false,
      dependenciesInstalled: false,
      error,
    };
  }

  logSetup(`Python found: ${pythonCheck.version} at ${pythonCheck.path}`);
  onProgress?.(`检测到 ${pythonCheck.version}`);

  // laion-clap / torch 当前发布的 wheel 不支持 Python 3.13+：
  // pip 会退回 numpy 1.26 源码构建（需要编译器，几乎必然失败）。
  // 提前拦下并给出明确提示，不再盲目安装。
  const versionMatch = /Python (\d+)\.(\d+)/.exec(pythonCheck.version || '');
  if (versionMatch) {
    const major = Number(versionMatch[1]);
    const minor = Number(versionMatch[2]);
    if (major > 3 || (major === 3 && (minor < 9 || minor > 12))) {
      const error = `Python ${major}.${minor} is not supported by the AI sidecar (requires Python 3.9–3.12; 3.12 recommended). Install a supported Python to enable CLAP/PANNs.`;
      status.lastError = error;
      saveSetupStatus(status);
      logSetup(error);
      return {
        success: false,
        pythonAvailable: true,
        dependenciesInstalled: false,
        error,
      };
    }
  }

  // 2. 验证依赖
  onProgress?.('正在验证依赖...');
  const depsOk = await verifyDependencies(pythonCheck.path!);
  status.dependenciesInstalled = depsOk;

  if (depsOk) {
    logSetup('Dependencies already installed');
    status.dependenciesInstalled = true;
    status.pythonExecutable = pythonCheck.path!;
    saveSetupStatus(status);
    return {
      success: true,
      pythonAvailable: true,
      dependenciesInstalled: true,
      pythonPath: pythonCheck.path!,
    };
  }

  // 3. 安装依赖
  // 自动 pip install 会下载 torch / torchaudio / transformers 等数 GB 依赖，
  // 过去每次启动都会在 5 秒后无条件触发，失败后下次启动继续重试，持续抢占
  // 网络、CPU 和磁盘。现在默认只做检测，安装必须显式开启（环境变量
  // SAMPLERHUB_AUTO_INSTALL_PYTHON=1）或由设置界面写入 autoInstallApproved。
  const setupStatus = status as SetupStatus & { autoInstallApproved?: boolean };
  const autoInstallEnabled = process.env.SAMPLERHUB_AUTO_INSTALL_PYTHON === '1' || setupStatus.autoInstallApproved === true;
  if (!autoInstallEnabled) {
    const error = 'Python dependencies are missing. Automatic pip install is disabled by default; set SAMPLERHUB_AUTO_INSTALL_PYTHON=1 to opt in.';
    status.lastError = error;
    saveSetupStatus(status);
    logSetup(error);
    return {
      success: false,
      pythonAvailable: true,
      dependenciesInstalled: false,
      error,
    };
  }

  const installResult = await installPythonDependencies(pythonCheck.path!, onProgress);

  if (installResult.success) {
    // 再次验证
    const verifyOk = await verifyDependencies(pythonCheck.path!);
    status.dependenciesInstalled = verifyOk;
    saveSetupStatus(status);

    if (verifyOk) {
      logSetup('Setup completed successfully');
      status.pythonExecutable = pythonCheck.path!;
      saveSetupStatus(status);
      return {
        success: true,
        pythonAvailable: true,
        dependenciesInstalled: true,
        pythonPath: pythonCheck.path!,
      };
    } else {
      const error = 'Dependencies installed but verification failed';
      status.lastError = error;
      saveSetupStatus(status);
      return {
        success: false,
        pythonAvailable: true,
        dependenciesInstalled: false,
        error,
      };
    }
  } else {
    status.dependenciesInstalled = false;
    status.lastError = installResult.error;
    saveSetupStatus(status);
    return {
      success: false,
      pythonAvailable: true,
      dependenciesInstalled: false,
      error: installResult.error,
    };
  }
}

/**
 * 获取 Python 可执行文件路径（如果可用）
 */
export async function getPythonPath(): Promise<string | null> {
  const status = readSetupStatus();
  // Never trust a stale `dependenciesInstalled: true` flag blindly: the cached
  // interpreter may have been uninstalled, broken, or changed. Verify on that
  // exact executable (fast find_spec probe, clean env) before spawning sidecar.
  if (status.dependenciesInstalled && status.pythonExecutable && fs.existsSync(status.pythonExecutable)) {
    if (await verifyDependencies(status.pythonExecutable)) return status.pythonExecutable;
  }
  // Cached flag is stale/invalid → run full verification (updates status file).
  const result = await runPythonSetup();
  return result.dependenciesInstalled && result.pythonPath ? result.pythonPath : null;
}

/**
 * 重置 setup 状态（用于重新检测）
 */
export function resetSetupStatus(): void {
  saveSetupStatus({
    pythonChecked: false,
    pythonAvailable: false,
    dependenciesInstalled: false,
  });
}
