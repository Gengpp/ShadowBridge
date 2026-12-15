import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import net from 'node:net';

const execFileAsync = promisify(execFile);

export const IS_MAC = process.platform === 'darwin';
export const IS_WIN = process.platform === 'win32';

export const CLASH_VERGE_APP_BIN = IS_MAC
  ? '/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo'
  : '';
export const CLASH_VERGE_SUPPORT_DIR = IS_MAC
  ? `${os.homedir()}/Library/Application Support/io.github.clash-verge-rev.clash-verge-rev`
  : path.join(process.env.APPDATA || os.homedir(), 'io.github.clash-verge-rev.clash-verge-rev');
export const CLASH_VERGE_RUNTIME_SOCK = IS_MAC
  ? `/var/run/clash-verge-service/users/${process.getuid()}/verge-mihomo.sock`
  : '';

export const LAUNCH_AGENT_LABEL = 'local.shadowbridge.menubar';
export const LAUNCH_AGENT_PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);

const WIN_INET_REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const WIN_RUN_REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

const SYSTEM_PROXY_BYPASS_DOMAINS = [
  '127.0.0.1',
  'localhost',
  '192.168.0.0/16',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '*.local',
  '*.crashlytics.com',
  '<local>',
];

const WIN_PROXY_OVERRIDE = 'localhost;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.20.*;172.21.*;172.22.*;172.23.*;172.24.*;172.25.*;172.26.*;172.27.*;172.28.*;172.29.*;172.30.*;172.31.*;192.168.*;*.local;<local>';

/**
 * 跨平台自动查找内置或本机可用的 mihomo 内核程序（优先使用内置独立内核，不强依赖 Clash Verge）
 */
export function findMihomoBinary(projectRoot) {
  const candidates = [];
  if (process.env.SHADOWBRIDGE_MIHOMO_BIN) {
    candidates.push(process.env.SHADOWBRIDGE_MIHOMO_BIN);
  }
  if (IS_WIN) {
    candidates.push(
      path.join(projectRoot, 'cores', 'mihomo.exe'),
      path.join(projectRoot, 'cores', 'mihomo-windows-amd64.exe'),
      path.join(projectRoot, 'cores', 'verge-mihomo.exe')
    );
  } else {
    candidates.push(
      path.join(projectRoot, 'ShadowBridge.app', 'Contents', 'Resources', 'cores', 'mihomo'),
      path.join(projectRoot, 'cores', 'mihomo'),
      path.join(projectRoot, 'cores', 'verge-mihomo'),
      CLASH_VERGE_APP_BIN
    );
  }
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return '';
}

/**
 * 判断客户端 IP 是否来自本机或局域网私有网段（拒绝公网非法访问）
 */
export function isPrivateOrLoopback(rawIp) {
  if (!rawIp) return false;
  let ip = String(rawIp).trim();
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  if (ip === '::1' || ip === '127.0.0.1') return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 127) return true;
    if (parts[0] === 10) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return lower === '::1' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd');
  }
  return false;
}

/**
 * 跨平台获取本机系统代理实时状态（支持 macOS scutil 与 Windows 注册表）
 */
export async function getMacSystemProxyState(managedPorts = []) {
  const managedSet = new Set((managedPorts || []).map((p) => Number(p)).filter(Boolean));
  const state = {
    httpEnabled: false,
    httpHost: '',
    httpPort: 0,
    httpsEnabled: false,
    httpsHost: '',
    httpsPort: 0,
    socksEnabled: false,
    socksHost: '',
    socksPort: 0,
    enabled: false,
    activeHost: '',
    activePort: 0,
    ownedByShadowBridge: false,
    ownerLabel: '未开启',
  };

  if (IS_WIN) {
    try {
      const { stdout } = await execFileAsync('reg', ['query', WIN_INET_REG_KEY], { timeout: 2500 });
      const enableMatch = stdout.match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i);
      const serverMatch = stdout.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i);
      const isEnabled = enableMatch ? parseInt(enableMatch[1], 16) === 1 : false;
      const serverRaw = serverMatch ? serverMatch[1].trim() : '';

      if (isEnabled && serverRaw) {
        const hostPort = serverRaw.includes('=')
          ? (serverRaw.match(/http=([^;]+)/i)?.[1] || serverRaw.split(';')[0].split('=').pop() || '')
          : serverRaw;
        const [h, pStr] = hostPort.split(':');
        const p = Number(pStr) || 0;
        state.enabled = true;
        state.httpEnabled = true;
        state.httpsEnabled = true;
        state.httpHost = h;
        state.httpsHost = h;
        state.httpPort = p;
        state.httpsPort = p;
        state.activeHost = h;
        state.activePort = p;
        const isLoopback = h === '127.0.0.1' || h === 'localhost';
        state.ownedByShadowBridge = isLoopback && managedSet.has(p);
        state.ownerLabel = state.ownedByShadowBridge
          ? `ShadowBridge 已接管 (:${p})`
          : (isLoopback && p === 7897 ? 'Clash Verge 接管中 (:7897)' : `其他代理 (${h}:${p})`);
      }
    } catch {
      // ignore
    }
    return state;
  }

  if (!IS_MAC) return state;

  try {
    const { stdout } = await execFileAsync('scutil', ['--proxy'], { timeout: 2000 });
    const getVal = (key) => {
      const m = stdout.match(new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, 'm'));
      return m ? m[1].trim() : '';
    };
    state.httpEnabled = getVal('HTTPEnable') === '1';
    state.httpHost = getVal('HTTPProxy');
    state.httpPort = Number(getVal('HTTPPort')) || 0;
    state.httpsEnabled = getVal('HTTPSEnable') === '1';
    state.httpsHost = getVal('HTTPSProxy');
    state.httpsPort = Number(getVal('HTTPSPort')) || 0;
    state.socksEnabled = getVal('SOCKSEnable') === '1';
    state.socksHost = getVal('SOCKSProxy');
    state.socksPort = Number(getVal('SOCKSPort')) || 0;

    if (state.httpEnabled || state.httpsEnabled || state.socksEnabled) {
      state.enabled = true;
      state.activeHost = state.httpHost || state.httpsHost || state.socksHost;
      state.activePort = state.httpPort || state.httpsPort || state.socksPort;
      const isLoopback = state.activeHost === '127.0.0.1' || state.activeHost === 'localhost';
      state.ownedByShadowBridge = isLoopback && managedSet.has(state.activePort);
      if (state.ownedByShadowBridge) {
        state.ownerLabel = `ShadowBridge 已接管 (:${state.activePort})`;
      } else if (isLoopback && state.activePort === 7897) {
        state.ownerLabel = 'Clash Verge 接管中 (:7897)';
      } else {
        state.ownerLabel = `其他代理 (${state.activeHost}:${state.activePort})`;
      }
    }
  } catch {
    // ignore
  }

  return state;
}

/**
 * 获取当前活跃的 macOS 网络服务名称（如 Wi-Fi、USB Ethernet 等）
 */
export async function getTargetNetworkServices() {
  if (!IS_MAC) return [IS_WIN ? 'Windows Internet Settings' : 'default'];
  const services = [];
  try {
    const { stdout } = await execFileAsync('networksetup', ['-listnetworkserviceorder'], { timeout: 2500 });
    const blocks = stdout.split(/\n\s*\n/);
    const activeIfaces = new Set();
    const ifaces = os.networkInterfaces();
    for (const [name, addrs] of Object.entries(ifaces)) {
      if (!addrs) continue;
      if (addrs.some((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))) {
        activeIfaces.add(name);
      }
    }

    const fallback = [];
    for (const block of blocks) {
      const nameMatch = block.match(/^\(\d+\)\s+(.+)$/m);
      const devMatch = block.match(/Device:\s*([^,\)]+)/);
      if (!nameMatch) continue;
      const serviceName = nameMatch[1].trim();
      if (serviceName.startsWith('*')) continue;
      const dev = devMatch ? devMatch[1].trim() : '';
      if (dev && activeIfaces.has(dev)) {
        services.push(serviceName);
      } else if (/^wi-fi$/i.test(serviceName) || /ethernet|lan/i.test(serviceName)) {
        fallback.push(serviceName);
      }
    }

    if (services.length > 0) return services;
    if (fallback.length > 0) return fallback;
  } catch {
    // ignore
  }
  return ['Wi-Fi'];
}

/**
 * 跨平台设置或关闭本机系统代理（macOS networksetup / Windows 注册表 + WinINet 刷新）
 */
export async function applyMacSystemProxy({ enabled, host = '127.0.0.1', port = 17990 }) {
  if (IS_WIN) {
    if (enabled) {
      await execFileAsync('reg', ['add', WIN_INET_REG_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '1', '/f'], { timeout: 4000 });
      await execFileAsync('reg', ['add', WIN_INET_REG_KEY, '/v', 'ProxyServer', '/t', 'REG_SZ', '/d', `${host}:${port}`, '/f'], { timeout: 4000 });
      await execFileAsync('reg', ['add', WIN_INET_REG_KEY, '/v', 'ProxyOverride', '/t', 'REG_SZ', '/d', WIN_PROXY_OVERRIDE, '/f'], { timeout: 4000 });
    } else {
      await execFileAsync('reg', ['add', WIN_INET_REG_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '0', '/f'], { timeout: 4000 });
    }
    // 通知 Windows 系统立即刷新 WinINet 代理缓存
    try {
      await execFileAsync(
        'powershell',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Add-Type -TypeDefinition "using System;using System.Runtime.InteropServices;public class WinINet{[DllImport(\\"wininet.dll\\")]public static extern bool InternetSetOption(IntPtr h,int o,IntPtr b,int l);}";[WinINet]::InternetSetOption([IntPtr]::Zero,39,[IntPtr]::Zero,0)|Out-Null;[WinINet]::InternetSetOption([IntPtr]::Zero,37,[IntPtr]::Zero,0)|Out-Null',
        ],
        { timeout: 5000 }
      );
    } catch {
      // ignore
    }
    return ['Windows System Proxy'];
  }

  if (!IS_MAC) return [];

  const services = await getTargetNetworkServices();
  for (const svc of services) {
    if (enabled) {
      const p = String(port);
      await execFileAsync('networksetup', ['-setwebproxy', svc, host, p], { timeout: 4000 });
      await execFileAsync('networksetup', ['-setsecurewebproxy', svc, host, p], { timeout: 4000 });
      await execFileAsync('networksetup', ['-setsocksfirewallproxy', svc, host, p], { timeout: 4000 });
      await execFileAsync('networksetup', ['-setwebproxystate', svc, 'on'], { timeout: 4000 });
      await execFileAsync('networksetup', ['-setsecurewebproxystate', svc, 'on'], { timeout: 4000 });
      await execFileAsync('networksetup', ['-setsocksfirewallproxystate', svc, 'on'], { timeout: 4000 });
      await execFileAsync('networksetup', ['-setproxybypassdomains', svc, ...SYSTEM_PROXY_BYPASS_DOMAINS], { timeout: 4000 });
    } else {
      await execFileAsync('networksetup', ['-setwebproxystate', svc, 'off'], { timeout: 4000 });
      await execFileAsync('networksetup', ['-setsecurewebproxystate', svc, 'off'], { timeout: 4000 });
      await execFileAsync('networksetup', ['-setsocksfirewallproxystate', svc, 'off'], { timeout: 4000 });
    }
  }
  return services;
}

/**
 * 获取 Bonjour / mDNS (.local) 固定主机名
 */
export async function getBonjourHost() {
  if (IS_MAC) {
    try {
      const { stdout } = await execFileAsync('scutil', ['--get', 'LocalHostName'], { timeout: 1500 });
      const clean = stdout.trim();
      if (clean) return `${clean}.local`;
    } catch {
      // ignore
    }
  }
  const h = os.hostname().trim();
  if (!h) return '';
  return h.endsWith('.local') ? h : `${h}.local`;
}

/**
 * 获取当前主机的局域网 IPv4 地址、活跃物理接口与系统诊断信息
 */
export async function getNetworkInfo() {
  const ifaces = os.networkInterfaces();
  let primaryIface = null;

  if (IS_MAC) {
    try {
      const { stdout } = await execFileAsync('route', ['-n', 'get', 'default'], { timeout: 2000 });
      const m = stdout.match(/interface:\s+(\S+)/);
      if (m && m[1] && !m[1].startsWith('utun')) {
        primaryIface = m[1];
      }
    } catch {
      // ignore
    }
    if (!primaryIface) {
      try {
        const { stdout } = await execFileAsync('scutil', ['--nwi'], { timeout: 2000 });
        const m = stdout.match(/Network interfaces:\s+(\S+)/);
        if (m && m[1]) primaryIface = m[1];
      } catch {
        // ignore
      }
    }
  }

  const candidates = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs) continue;
    if (/^(lo|utun|awdl|llw|bridge|vEthernet|Docker|WSL)/i.test(name)) {
      continue;
    }
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
        candidates.push({
          interface: name,
          ip: addr.address,
          netmask: addr.netmask,
          isPrimary: name === primaryIface || (primaryIface === null && /^(en0|Wi-Fi|WLAN|Ethernet)/i.test(name)),
        });
      }
    }
  }

  candidates.sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    if (a.interface === 'en0') return -1;
    if (b.interface === 'en0') return 1;
    return a.interface.localeCompare(b.interface);
  });

  const primary = candidates[0] || { interface: primaryIface || (IS_MAC ? 'en0' : ''), ip: '127.0.0.1', isPrimary: true };

  let firewallEnabled = false;
  let wifiName = '';
  if (IS_MAC) {
    try {
      const { stdout } = await execFileAsync('/usr/libexec/ApplicationFirewall/socketfilterfw', ['--getglobalstate'], { timeout: 2000 });
      firewallEnabled = /enabled/i.test(stdout) && !/disabled/i.test(stdout);
    } catch {
      // ignore
    }
    try {
      const { stdout } = await execFileAsync('networksetup', ['-getairportnetwork', primary.interface], { timeout: 2000 });
      const m = stdout.match(/Current Wi-Fi Network:\s+(.+)/);
      if (m && m[1]) wifiName = m[1].trim();
    } catch {
      // ignore
    }
  }

  const bonjourHost = await getBonjourHost();

  return {
    platform: process.platform,
    primaryIp: primary.ip,
    primaryInterface: primary.interface,
    wifiName,
    firewallEnabled,
    interfaces: candidates,
    hostname: os.hostname(),
    bonjourHost,
  };
}

/**
 * 探测本机 Clash Verge 运行状态与混合代理端口（若未安装则优雅返回 running: false）
 */
export async function detectClashVerge() {
  const hasSocket = Boolean(CLASH_VERGE_RUNTIME_SOCK && fs.existsSync(CLASH_VERGE_RUNTIME_SOCK));
  const hasBinary = Boolean(CLASH_VERGE_APP_BIN && fs.existsSync(CLASH_VERGE_APP_BIN));
  let mixedPort = 7897;

  try {
    const cfgPath = path.join(CLASH_VERGE_SUPPORT_DIR, 'config.yaml');
    if (fs.existsSync(cfgPath)) {
      const content = fs.readFileSync(cfgPath, 'utf8');
      const m = content.match(/^mixed-port:\s*(\d+)/m);
      if (m) mixedPort = Number(m[1]);
    }
  } catch {
    // ignore
  }

  const portOpen = await checkTcpPort('127.0.0.1', mixedPort, 600);

  return {
    hasSocket,
    hasBinary,
    mixedPort,
    portOpen,
    running: IS_MAC ? (hasSocket && portOpen) : false,
    socketPath: CLASH_VERGE_RUNTIME_SOCK,
    binaryPath: CLASH_VERGE_APP_BIN,
  };
}

export function checkTcpPort(host, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

/**
 * 通过指定 HTTP 代理测试目标 URL 连通性与延迟
 */
export async function testProxyConnectivity(proxyHost, proxyPort, targetUrl = 'https://www.gstatic.com/generate_204', timeoutMs = 6000) {
  const started = Date.now();
  const curlCmd = IS_WIN ? 'curl.exe' : 'curl';
  try {
    const { stdout } = await execFileAsync(
      curlCmd,
      [
        '-sS',
        '-o', IS_WIN ? 'NUL' : '/dev/null',
        '-w', '%{http_code}',
        '--proxy', `http://${proxyHost}:${proxyPort}`,
        '--max-time', String(Math.ceil(timeoutMs / 1000)),
        targetUrl,
      ],
      { timeout: timeoutMs + 1500 }
    );
    const code = Number(stdout.trim());
    const latencyMs = Date.now() - started;
    return {
      ok: code >= 200 && code < 400,
      statusCode: code,
      latencyMs,
      url: targetUrl,
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: 0,
      latencyMs: Date.now() - started,
      url: targetUrl,
      error: err?.stderr?.trim() || err?.message || '连接失败',
    };
  }
}

/**
 * 跨平台开机自启（macOS LaunchAgent / Windows HKCU Run 注册表）
 */
export function isLaunchAtLoginEnabled() {
  if (IS_MAC) {
    return fs.existsSync(LAUNCH_AGENT_PLIST);
  }
  return false;
}

export function setLaunchAtLogin(enabled, projectRoot) {
  if (IS_WIN) {
    const exePath = path.join(projectRoot, 'ShadowBridge.exe');
    const args = enabled
      ? ['add', WIN_RUN_REG_KEY, '/v', 'ShadowBridge', '/t', 'REG_SZ', '/d', `"${exePath}" --silent`, '/f']
      : ['delete', WIN_RUN_REG_KEY, '/v', 'ShadowBridge', '/f'];
    spawn('reg', args, { stdio: 'ignore' });
    return Boolean(enabled);
  }

  if (!IS_MAC) return false;

  const appExec = path.join(projectRoot, 'ShadowBridge.app', 'Contents', 'MacOS', 'ShadowBridge');
  if (!enabled) {
    if (fs.existsSync(LAUNCH_AGENT_PLIST)) {
      fs.unlinkSync(LAUNCH_AGENT_PLIST);
    }
    return false;
  }

  if (!fs.existsSync(appExec)) {
    throw new Error('未找到 ShadowBridge.app，请先执行 bash ./macos/build-app.sh 编译应用');
  }

  fs.mkdirSync(path.dirname(LAUNCH_AGENT_PLIST), { recursive: true });
  const xmlEscape = (s) =>
    String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(appExec)}</string>
    <string>--silent</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
</dict>
</plist>
`;
  fs.writeFileSync(LAUNCH_AGENT_PLIST, plist, 'utf8');
  return true;
}

/**
 * 防休眠守护（macOS 使用 caffeinate -i）
 */
export class SleepPreventer {
  constructor() {
    this.proc = null;
  }

  get active() {
    return this.proc !== null && !this.proc.killed;
  }

  setEnabled(enabled) {
    if (!IS_MAC) return false;
    if (enabled && !this.active) {
      this.proc = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], {
        stdio: 'ignore',
      });
      this.proc.once('exit', () => {
        this.proc = null;
      });
    } else if (!enabled && this.active) {
      this.proc.kill('SIGTERM');
      this.proc = null;
    }
    return this.active;
  }

  stop() {
    this.setEnabled(false);
  }
}
