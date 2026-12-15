import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import net from 'node:net';

const execFileAsync = promisify(execFile);

export const CLASH_VERGE_APP_BIN = '/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo';
export const CLASH_VERGE_SUPPORT_DIR = `${os.homedir()}/Library/Application Support/io.github.clash-verge-rev.clash-verge-rev`;
export const CLASH_VERGE_RUNTIME_SOCK = `/var/run/clash-verge-service/users/${process.getuid()}/verge-mihomo.sock`;
export const LAUNCH_AGENT_LABEL = 'local.shadowbridge.menubar';
export const LAUNCH_AGENT_PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);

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

/**
 * 解析 scutil --proxy 获取当前 macOS 系统代理实时状态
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
      if (serviceName.startsWith('*')) continue; // 已禁用服务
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
 * 设置或关闭 macOS 系统代理（HTTP / HTTPS / SOCKS5 + 本地绕过列表）
 */
export async function applyMacSystemProxy({ enabled, host = '127.0.0.1', port = 17990 }) {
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
 * 获取 macOS Bonjour (.local) 固定主机名，便于 iPhone 免受 DHCP IP 变动影响
 */
export async function getBonjourHost() {
  try {
    const { stdout } = await execFileAsync('scutil', ['--get', 'LocalHostName'], { timeout: 1500 });
    const clean = stdout.trim();
    if (clean) return `${clean}.local`;
  } catch {
    // ignore
  }
  const h = os.hostname().trim();
  if (!h) return '';
  return h.endsWith('.local') ? h : `${h}.local`;
}

/**
 * 获取当前 Mac 的所有局域网 IPv4 地址，并优先标记活跃物理接口（如 Wi-Fi en0）
 */
export async function getNetworkInfo() {
  const ifaces = os.networkInterfaces();
  let primaryIface = null;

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

  const candidates = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs) continue;
    if (name.startsWith('lo') || name.startsWith('utun') || name.startsWith('awdl') || name.startsWith('llw') || name.startsWith('bridge')) {
      continue;
    }
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
        candidates.push({
          interface: name,
          ip: addr.address,
          netmask: addr.netmask,
          isPrimary: name === primaryIface || (primaryIface === null && name === 'en0'),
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

  const primary = candidates[0] || { interface: primaryIface || 'en0', ip: '127.0.0.1', isPrimary: true };

  let firewallEnabled = false;
  try {
    const { stdout } = await execFileAsync('/usr/libexec/ApplicationFirewall/socketfilterfw', ['--getglobalstate'], { timeout: 2000 });
    firewallEnabled = /enabled/i.test(stdout) && !/disabled/i.test(stdout);
  } catch {
    // ignore
  }

  let wifiName = '';
  try {
    const { stdout } = await execFileAsync('networksetup', ['-getairportnetwork', primary.interface], { timeout: 2000 });
    const m = stdout.match(/Current Wi-Fi Network:\s+(.+)/);
    if (m && m[1]) wifiName = m[1].trim();
  } catch {
    // ignore
  }

  const bonjourHost = await getBonjourHost();

  return {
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
 * 探测本机 Clash Verge 运行状态与混合代理端口
 */
export async function detectClashVerge() {
  const hasSocket = fs.existsSync(CLASH_VERGE_RUNTIME_SOCK);
  const hasBinary = fs.existsSync(CLASH_VERGE_APP_BIN);
  let mixedPort = 7897;

  try {
    const cfgPath = `${CLASH_VERGE_SUPPORT_DIR}/config.yaml`;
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
    running: hasSocket && portOpen,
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
  try {
    const { stdout } = await execFileAsync(
      'curl',
      [
        '-sS',
        '-o', '/dev/null',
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
 * 管理 macOS 用户级 LaunchAgent 开机自启（静默启动到顶部菜单栏）
 */
export function isLaunchAtLoginEnabled() {
  return fs.existsSync(LAUNCH_AGENT_PLIST);
}

export function setLaunchAtLogin(enabled, projectRoot) {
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
 * macOS 防休眠守护（caffeinate -i）
 */
export class SleepPreventer {
  constructor() {
    this.proc = null;
  }

  get active() {
    return this.proc !== null && !this.proc.killed;
  }

  setEnabled(enabled) {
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
