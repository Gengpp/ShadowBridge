(() => {
  const state = {
    status: null,
    groups: [],
    nodes: {},
    activeGroup: null,
    activeTab: 'nodes',
    search: '',
    connSearch: '',
    connectionsData: null,
    region: 'all',
    sortByDelay: false,
    qrMode: 'panel',
    trafficEs: null,
    trafficHistory: Array.from({ length: 40 }, () => ({ up: 0, down: 0 })),
    locked: false,
    connTimer: null,
  };

  const REGION_KEYWORDS = {
    hk: ['香港', 'hk', 'hong kong', 'hongkong'],
    sg: ['新加坡', '狮城', 'sg', 'singapore'],
    jp: ['日本', '东京', '大阪', 'jp', 'japan'],
    us: ['美国', '洛杉矶', '圣何塞', '硅谷', '纽约', 'us', 'usa', 'united states'],
    tw: ['台湾', '台北', 'tw', 'taiwan'],
    kr: ['韩国', '首尔', 'kr', 'korea'],
  };

  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(2)} MB`;
    return `${(n / 1024 ** 3).toFixed(2)} GB`;
  }

  function formatSpeed(bps) {
    return `${formatBytes(bps)}/s`;
  }

  function escapeHtml(str) {
    return String(str)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function setPinOverlay(show) {
    state.locked = show;
    $('pinOverlay').classList.toggle('show', show);
    if (show) {
      $('pinLoginError').textContent = '';
      setTimeout(() => $('pinLoginInput').focus(), 50);
    }
  }

  async function api(path, method = 'GET', body = null) {
    const opts = { method, headers: {}, credentials: 'same-origin' };
    if (body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (res.status === 401 && data.authRequired) {
      setPinOverlay(true);
      throw new Error(data.error || '需要输入 PIN 码');
    }
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `请求失败 (${res.status})`);
    }
    return data;
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // fallback below
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  }

  function renderSparkline() {
    const hist = state.trafficHistory;
    const w = 190;
    const h = 36;
    const maxVal = Math.max(1024 * 10, ...hist.map((p) => Math.max(p.down, p.up)));

    const toPoints = (key) =>
      hist
        .map((p, idx) => {
          const x = (idx / (hist.length - 1)) * w;
          const y = h - 3 - Math.min(1, p[key] / maxVal) * (h - 7);
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(' ');

    const downPts = toPoints('down');
    const upPts = toPoints('up');
    const downArea = `0,${h} ${downPts} ${w},${h}`;

    $('sparklineBox').innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
        <polygon points="${downArea}" fill="rgba(59,130,246,0.18)"/>
        <polyline points="${downPts}" fill="none" stroke="#60a5fa" stroke-width="1.6" stroke-linejoin="round"/>
        <polyline points="${upPts}" fill="none" stroke="#4ade80" stroke-width="1.3" stroke-linejoin="round" opacity="0.85"/>
      </svg>`;
  }

  function renderStatus() {
    const s = state.status;
    if (!s) return;

    const macOwned = Boolean(s.macSystemProxy?.ownedByShadowBridge);
    const anyActive = (s.sharingEnabled || macOwned) && s.coreReady;
    const pill = $('statusPill');
    pill.className = 'status-pill ' + (anyActive ? 'online' : 'warn');
    $('statusText').textContent = anyActive
      ? `${macOwned && s.sharingEnabled ? 'Mac + iPhone 运行中' : macOwned ? 'Mac 代理中' : 'iPhone 共享中'} · ${s.nodeCount} 节点`
      : (s.coreReady ? '代理均已暂停' : '内核未就绪');

    const banner = $('errorBanner');
    if (s.lastError) {
      banner.textContent = `提示：${s.lastError}`;
      banner.style.display = 'block';
    } else if (s.health?.lastFailoverNote) {
      banner.textContent = `自动故障切换：${s.health.lastFailoverNote}`;
      banner.style.display = 'block';
    } else if (s.network?.firewallEnabled) {
      banner.textContent = '提示：当前 macOS 防火墙已开启，若 iPhone 无法连接，请在「系统设置 → 网络 → 防火墙」中允许 node / ShadowBridge 接入。';
      banner.style.display = 'block';
    } else {
      banner.style.display = 'none';
    }

    $('sharingToggle').checked = Boolean(s.sharingEnabled);
    $('sharingTile').classList.toggle('active', Boolean(s.sharingEnabled));
    $('sharingSub').textContent = s.sharingEnabled
      ? `局域网代理监听中：${s.lanIp}:${s.proxyPort}`
      : '已暂停（iPhone 无法通过局域网连接）';

    $('macProxyToggle').checked = Boolean(macOwned);
    $('macProxyTile').classList.toggle('active', macOwned);
    $('macProxySub').textContent = s.macSystemProxy?.ownerLabel
      ? `系统代理：${s.macSystemProxy.ownerLabel}`
      : '未开启（开启后可关闭 Clash Verge 单独使用）';

    $('sleepToggle').checked = Boolean(s.preventSleep);
    $('failoverToggle').checked = Boolean(s.autoFailover);
    $('launchAtLoginToggle').checked = Boolean(s.launchAtLogin);

    $('heroGroupLabel').textContent = s.currentGroup
      ? `${s.currentGroup} · ${s.engineMode === 'standalone' ? '独立引擎' : '桥接 Clash Verge'}`
      : '当前节点';
    $('heroNodeName').textContent = s.currentNode || (s.coreReady ? '已就绪' : '未连接内核');

    const healthEl = $('healthChip');
    if (!s.autoFailover) {
      healthEl.className = 'health-chip';
      healthEl.textContent = '巡检关闭';
    } else if (s.health?.healthy === true && s.health?.lastLatencyMs) {
      healthEl.className = 'health-chip ok';
      healthEl.textContent = `HTTPS 正常 · ${s.health.lastLatencyMs}ms`;
    } else if (s.health?.healthy === false) {
      healthEl.className = 'health-chip bad';
      healthEl.textContent = `节点异常 (${s.health.consecutiveFailures}/2)`;
    } else {
      healthEl.className = 'health-chip';
      healthEl.textContent = '自动巡检已开启';
    }

    $('metaProxyAddr').textContent = `${s.lanIp}:${s.proxyPort}`;
    $('metaClients').textContent = `${s.clients.filter((c) => !c.blocked).length} 台 (${s.activeGatewayConnections} 连接)`;

    document.querySelectorAll('#modeSegment .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === s.mihomoMode);
    });

    document.querySelectorAll('#engineSegment .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.engine === s.engineMode);
    });

    // Connect tab
    const bonjourPac = s.bonjourPacUrl || s.pacUrl;
    $('bonjourPacRow').style.display = s.bonjourPacUrl ? 'flex' : 'none';
    $('connBonjourPac').textContent = s.bonjourPacUrl || '—';
    $('connIp').textContent = s.lanIp;
    $('connPort').textContent = String(s.proxyPort);
    $('connPac').textContent = s.pacUrl;
    $('connPanel').textContent = s.panelUrl;
    $('guidePacSample').textContent = bonjourPac;
    $('guideIpSample').textContent = s.lanIp;
    $('guidePortSample').textContent = String(s.proxyPort);

    if (document.activeElement !== $('portInput')) {
      $('portInput').value = String(s.proxyPort);
    }

    if (document.activeElement !== $('pacDirectInput')) {
      $('pacDirectInput').value = (s.pacDirectDomains || []).join('\n');
    }

    $('btnDisablePin').style.display = s.pinEnabled ? 'inline-flex' : 'none';
    $('pinStatusDesc').textContent = s.pinEnabled
      ? '状态：已启用 PIN 保护（局域网设备打开控制台需先输入 PIN 码，本机 127.0.0.1 免密）'
      : '状态：未启用（开启后可防止公共 Wi-Fi 他人误改你的代理节点）';

    renderQRCode();
    renderClients(s.clients || []);

    // Subscription info
    $('subUpdatedAt').textContent = s.lastSubUpdatedAt
      ? `上次更新：${new Date(s.lastSubUpdatedAt).toLocaleString('zh-CN')}`
      : '尚未拉取订阅';

    $('subHostNote').textContent = s.hasSubscriptionUrl
      ? `当前已保存订阅源：${s.subscriptionHost || '已配置'}（仅保存在本机 data/config.json，权限 600）`
      : '尚未保存订阅地址，可在上方填写或从 Clash Verge 导入。';

    const quotaBox = $('subQuotaBox');
    if (s.subUserInfo && s.subUserInfo.total) {
      const used = (s.subUserInfo.upload || 0) + (s.subUserInfo.download || 0);
      const total = s.subUserInfo.total;
      const pct = Math.min(100, Math.round((used / total) * 100));
      $('subQuotaText').textContent = `已用 ${formatBytes(used)} / 总量 ${formatBytes(total)} (${pct}%)`;
      $('subExpireText').textContent = s.subUserInfo.expire
        ? `到期：${new Date(s.subUserInfo.expire * 1000).toLocaleDateString('zh-CN')}`
        : '';
      $('subQuotaBar').style.width = `${pct}%`;
      quotaBox.style.display = 'block';
    } else {
      quotaBox.style.display = 'none';
    }

    $('diagInfo').textContent =
      `网卡 ${s.network.primaryInterface} (${s.lanIp}) · Bonjour ${s.bonjourHost || '不可用'} · ` +
      `Mihomo ${s.coreVersion || '未运行'} · Clash Verge ${s.clashVerge.running ? `运行中 (:${s.clashVerge.mixedPort})` : '未运行'} · ` +
      `防火墙 ${s.network.firewallEnabled ? '开启' : '关闭'}`;
  }

  function renderClients(clients) {
    const clientEl = $('clientList');
    if (!clients.length) {
      clientEl.innerHTML = '<div style="color:var(--text-muted)">暂无设备接入记录（配置完代理并在手机打开任意网页后会自动显示）</div>';
      return;
    }
    clientEl.innerHTML = clients
      .map(
        (c) => `
        <div class="client-row ${c.blocked ? 'is-blocked' : ''}">
          <div>
            <strong>${c.alias ? escapeHtml(c.alias) : escapeHtml(c.ip)}</strong>
            ${c.alias ? `<span style="font-family:ui-monospace,monospace;color:var(--text-muted);margin-left:6px;">${escapeHtml(c.ip)}</span>` : ''}
            ${c.blocked ? '<span class="tag blocked" style="margin-left:6px;">已封禁</span>' : ''}
            <div style="color:var(--text-muted);font-size:11.5px;margin-top:2px;">
              活跃 ${c.activeConnections} · 累计 ${c.totalConnections} 次 · ↑ ${formatBytes(c.bytesUp)} &nbsp; ↓ ${formatBytes(c.bytesDown)}
            </div>
          </div>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-sm" data-rename-ip="${escapeHtml(c.ip)}" data-current-alias="${escapeHtml(c.alias || '')}">备注</button>
            <button class="btn btn-sm ${c.blocked ? '' : 'btn-danger'}" data-toggle-block="${escapeHtml(c.ip)}" data-blocked="${c.blocked ? '1' : '0'}">${c.blocked ? '解封' : '封禁'}</button>
          </div>
        </div>`
      )
      .join('');
  }

  function renderQRCode() {
    const s = state.status;
    if (!s || !window.ShadowQR) return;
    let text = s.panelUrl;
    let caption = 'iPhone 相机扫码直达手机端控制台';
    if (state.qrMode === 'bonjourPac') {
      text = s.bonjourPacUrl || s.pacUrl;
      caption = '扫码获取 Bonjour 固定 PAC 链接（换 IP 免重配）';
    } else if (state.qrMode === 'pac') {
      text = s.pacUrl;
      caption = '扫码获取当前数字 IP 的 PAC 链接';
    }
    try {
      $('qrContainer').innerHTML = window.ShadowQR.renderQRCodeSvg(text, 3);
      $('qrCaption').textContent = caption;
    } catch (err) {
      $('qrContainer').textContent = err.message;
    }
  }

  function renderGroups() {
    const container = $('groupPills');
    if (!state.groups.length) {
      container.innerHTML = '<span style="color:var(--text-muted);font-size:12.5px;">暂无可用策略组</span>';
      return;
    }
    if (!state.activeGroup || !state.groups.some((g) => g.name === state.activeGroup)) {
      state.activeGroup = state.groups[0].name;
    }
    container.innerHTML = state.groups
      .filter((g) => !g.hidden)
      .map(
        (g) =>
          `<button class="pill ${g.name === state.activeGroup ? 'active' : ''}" data-group="${escapeHtml(g.name)}">${escapeHtml(g.name)} (${g.all.length})</button>`
      )
      .join('');
  }

  function matchesRegion(name, region) {
    if (region === 'all') return true;
    const lower = name.toLowerCase();
    const kws = REGION_KEYWORDS[region] || [];
    return kws.some((k) => lower.includes(k));
  }

  function renderNodes() {
    const grid = $('nodeGrid');
    const group = state.groups.find((g) => g.name === state.activeGroup);
    if (!group) {
      grid.innerHTML = '<div style="color:var(--text-muted);font-size:13px;">请等待代理内核就绪…</div>';
      return;
    }

    const q = state.search.trim().toLowerCase();
    let list = group.all
      .map((name) => {
        const meta = state.nodes[name] || { name, type: 'Group', delay: null, udp: false };
        return { name, ...meta };
      })
      .filter((item) => {
        if (q && !item.name.toLowerCase().includes(q)) return false;
        if (!matchesRegion(item.name, state.region)) return false;
        return true;
      });

    if (state.sortByDelay) {
      list = list.slice().sort((a, b) => {
        const da = a.delay > 0 ? a.delay : 999999;
        const db = b.delay > 0 ? b.delay : 999999;
        return da - db;
      });
    }

    if (!list.length) {
      grid.innerHTML = '<div style="color:var(--text-muted);font-size:13px;">没有匹配的节点</div>';
      return;
    }

    grid.innerHTML = list
      .map((item) => {
        const selected = group.now === item.name;
        let delayClass = '';
        let delayText = '测速';
        if (typeof item.delay === 'number' && item.delay > 0) {
          delayText = `${item.delay} ms`;
          delayClass = item.delay < 220 ? 'fast' : item.delay < 550 ? 'mid' : 'slow';
        } else if (item.delay === -1) {
          delayText = '超时';
          delayClass = 'slow';
        }
        return `
        <div class="node-item ${selected ? 'selected' : ''}" data-select-node="${escapeHtml(item.name)}">
          <div class="node-info">
            <div class="node-name" title="${escapeHtml(item.name)}">${selected ? '● ' : ''}${escapeHtml(item.name)}</div>
            <div class="node-sub">
              <span class="tag">${escapeHtml(item.type)}</span>
              ${item.udp ? '<span class="tag">UDP</span>' : ''}
            </div>
          </div>
          <button class="delay-badge ${delayClass}" data-test-node="${escapeHtml(item.name)}" title="测试该节点真实 HTTPS 延迟">${delayText}</button>
        </div>`;
      })
      .join('');
  }

  function renderConnections() {
    const data = state.connectionsData;
    if (!data) return;
    $('connActiveCount').textContent = String(data.activeCount || 0);
    $('connDownloadTotal').textContent = formatBytes(data.downloadTotal || 0);
    $('connUploadTotal').textContent = formatBytes(data.uploadTotal || 0);

    const q = state.connSearch.trim().toLowerCase();
    const list = (data.connections || []).filter((c) => {
      if (!q) return true;
      const hay = `${c.host} ${c.dstIp} ${c.rule} ${c.rulePayload} ${(c.chains || []).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });

    const el = $('connList');
    if (!list.length) {
      el.innerHTML = '<div style="color:var(--text-muted);font-size:13px;">当前没有匹配的活跃连接</div>';
      return;
    }

    el.innerHTML = list
      .map((c) => {
        const chainText = (c.chains || []).slice().reverse().join(' → ') || 'DIRECT';
        const isDirect = chainText.toUpperCase().includes('DIRECT');
        const ruleText = c.rulePayload ? `${c.rule}(${c.rulePayload})` : c.rule || 'MATCH';
        return `
        <div class="conn-card">
          <div style="min-width:0;flex:1;">
            <div class="conn-host">${escapeHtml(c.host)}${c.dstPort ? ':' + escapeHtml(c.dstPort) : ''}</div>
            <div class="conn-meta">
              <span class="tag ${isDirect ? 'direct' : 'proxy'}">${escapeHtml(chainText)}</span>
              <span class="tag">${escapeHtml(ruleText)}</span>
              <span>↑ ${formatBytes(c.upload)} / ↓ ${formatBytes(c.download)}</span>
            </div>
          </div>
          <button class="btn btn-sm" data-close-conn="${escapeHtml(c.id)}" title="断开此连接">×</button>
        </div>`;
      })
      .join('');
  }

  async function refreshStatus() {
    if (state.locked) return;
    try {
      state.status = await api('/api/status');
      renderStatus();
    } catch {
      if (!state.locked) {
        $('statusText').textContent = '后端离线';
        $('statusPill').className = 'status-pill warn';
      }
    }
  }

  async function refreshProxies() {
    if (state.locked) return;
    try {
      const data = await api('/api/proxies');
      state.groups = data.groups || [];
      state.nodes = data.nodes || {};
      renderGroups();
      renderNodes();
    } catch {
      state.groups = [];
      renderGroups();
      renderNodes();
    }
  }

  async function refreshConnections() {
    if (state.locked) return;
    try {
      state.connectionsData = await api('/api/connections');
      renderConnections();
    } catch {
      // ignore
    }
  }

  async function refreshLogs() {
    if (state.locked) return;
    try {
      const data = await api('/api/logs');
      const box = $('logBox');
      box.textContent = (data.logs || []).join('\n') || '暂无日志';
      box.scrollTop = box.scrollHeight;
    } catch {
      // ignore
    }
  }

  function connectTrafficStream() {
    if (state.locked) return;
    if (state.trafficEs) {
      state.trafficEs.close();
      state.trafficEs = null;
    }
    const es = new EventSource('/api/traffic');
    es.onmessage = (ev) => {
      try {
        const sample = JSON.parse(ev.data);
        const up = Number(sample.up) || 0;
        const down = Number(sample.down) || 0;
        $('speedUp').textContent = formatSpeed(up);
        $('speedDown').textContent = formatSpeed(down);
        state.trafficHistory.push({ up, down });
        if (state.trafficHistory.length > 40) state.trafficHistory.shift();
        renderSparkline();
      } catch {
        // ignore
      }
    };
    state.trafficEs = es;
  }

  async function bootstrapData() {
    await refreshStatus();
    await refreshProxies();
    renderSparkline();
    connectTrafficStream();
  }

  function bindEvents() {
    // PIN Login
    const doLogin = async () => {
      const pin = $('pinLoginInput').value.trim();
      if (!pin) return;
      $('btnPinLogin').disabled = true;
      try {
        await api('/api/auth/login', 'POST', { pin });
        $('pinLoginInput').value = '';
        setPinOverlay(false);
        await bootstrapData();
        showToast('已解锁控制台');
      } catch (err) {
        $('pinLoginError').textContent = err.message;
      } finally {
        $('btnPinLogin').disabled = false;
      }
    };
    $('btnPinLogin').addEventListener('click', doLogin);
    $('pinLoginInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doLogin();
    });

    // Tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        state.activeTab = target;
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === target));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${target}`));
        if (target === 'settings') refreshLogs();
        if (target === 'connections') refreshConnections();
      });
    });

    // Auto Select Fastest Node
    $('btnAutoSelect').addEventListener('click', async () => {
      const btn = $('btnAutoSelect');
      btn.disabled = true;
      btn.textContent = '优选测速中…';
      try {
        const res = await api('/api/auto-select', 'POST', { group: state.activeGroup || null });
        await refreshStatus();
        await refreshProxies();
        const skipped = (res.verifyAttempts || []).filter((a) => !a.realOk).length;
        showToast(
          `已切换至：${res.selectedNode}（测速 ${res.delayMs}ms，真实请求 ${res.realLatencyMs ?? '—'}ms 验证通过${skipped ? `，已跳过 ${skipped} 个假通节点` : ''}）`
        );
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = '⚡ 优选最快';
      }
    });

    // Mac System Proxy toggle
    $('macProxyToggle').addEventListener('change', async (e) => {
      const enabled = e.target.checked;
      try {
        state.status = await api('/api/system-proxy', 'POST', { enabled });
        renderStatus();
        showToast(enabled ? '已开启 Mac 本机系统代理（浏览器可直接访问外网）' : '已关闭 Mac 本机系统代理');
      } catch (err) {
        e.target.checked = !enabled;
        showToast(err.message);
      }
    });

    // Sharing toggle
    $('sharingToggle').addEventListener('change', async (e) => {
      const enabled = e.target.checked;
      try {
        state.status = await api('/api/sharing', 'POST', { enabled });
        renderStatus();
        showToast(enabled ? '已开启 iPhone 局域网代理共享' : '已暂停局域网代理共享');
      } catch (err) {
        e.target.checked = !enabled;
        showToast(err.message);
      }
    });

    // Mode switch
    document.querySelectorAll('#modeSegment .seg-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api('/api/mode', 'POST', { mode: btn.dataset.mode });
          await refreshStatus();
          showToast(`已切换为${btn.textContent}`);
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    // Engine switch
    document.querySelectorAll('#engineSegment .seg-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mode = btn.dataset.engine;
        if (state.status?.engineMode === mode) return;
        showToast(`正在切换为${btn.textContent}…`);
        try {
          state.status = await api('/api/engine', 'POST', { engineMode: mode });
          renderStatus();
          await refreshProxies();
          connectTrafficStream();
          showToast(`已切换至${btn.textContent}`);
        } catch (err) {
          showToast(err.message);
          await refreshStatus();
        }
      });
    });

    // Group & Region & Search
    $('groupPills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-group]');
      if (!btn) return;
      state.activeGroup = btn.dataset.group;
      renderGroups();
      renderNodes();
    });

    $('regionPills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-region]');
      if (!btn) return;
      state.region = btn.dataset.region;
      document.querySelectorAll('#regionPills .pill').forEach((p) => p.classList.toggle('active', p === btn));
      renderNodes();
    });

    $('nodeSearch').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderNodes();
    });

    $('btnSortDelay').addEventListener('click', () => {
      state.sortByDelay = !state.sortByDelay;
      $('btnSortDelay').classList.toggle('btn-primary', state.sortByDelay);
      renderNodes();
    });

    // Node click & single test
    $('nodeGrid').addEventListener('click', async (e) => {
      const testBtn = e.target.closest('[data-test-node]');
      if (testBtn) {
        e.stopPropagation();
        const name = testBtn.dataset.testNode;
        testBtn.textContent = '…';
        try {
          const r = await api('/api/delay/node', 'POST', { name });
          if (state.nodes[name]) state.nodes[name].delay = r.delay > 0 ? r.delay : -1;
          renderNodes();
        } catch {
          if (state.nodes[name]) state.nodes[name].delay = -1;
          renderNodes();
        }
        return;
      }

      const item = e.target.closest('[data-select-node]');
      if (!item || !state.activeGroup) return;
      const name = item.dataset.selectNode;
      try {
        await api('/api/select', 'POST', { group: state.activeGroup, name });
        const grp = state.groups.find((g) => g.name === state.activeGroup);
        if (grp) grp.now = name;
        renderNodes();
        await refreshStatus();
        showToast(`已切换到：${name}`);
      } catch (err) {
        showToast(err.message);
      }
    });

    // Batch group delay test
    $('btnTestGroup').addEventListener('click', async () => {
      if (!state.activeGroup) return;
      const btn = $('btnTestGroup');
      btn.disabled = true;
      btn.textContent = '测速中…';
      try {
        const res = await api('/api/delay/group', 'POST', { group: state.activeGroup });
        const delays = res.delays || {};
        const group = state.groups.find((g) => g.name === state.activeGroup);
        if (group) {
          for (const name of group.all) {
            if (!state.nodes[name]) continue;
            if (typeof delays[name] === 'number' && delays[name] > 0) {
              state.nodes[name].delay = delays[name];
            } else if (!state.nodes[name].isBuiltin) {
              state.nodes[name].delay = -1;
            }
          }
        }
        renderNodes();
        showToast(`HTTPS 测速完成：${Object.keys(delays).length} 个可用节点`);
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = '一键测速';
      }
    });

    // Connections tab
    $('connSearch').addEventListener('input', (e) => {
      state.connSearch = e.target.value;
      renderConnections();
    });
    $('btnRefreshConns').addEventListener('click', refreshConnections);
    $('btnCloseAllConns').addEventListener('click', async () => {
      try {
        await api('/api/connections/close', 'POST', {});
        showToast('已断开全部活跃连接');
        setTimeout(refreshConnections, 300);
      } catch (err) {
        showToast(err.message);
      }
    });
    $('connList').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-close-conn]');
      if (!btn) return;
      try {
        await api('/api/connections/close', 'POST', { id: btn.dataset.closeConn });
        refreshConnections();
      } catch (err) {
        showToast(err.message);
      }
    });

    // QR mode switch
    document.querySelectorAll('#qrModeSeg .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.qrMode = btn.dataset.qr;
        document.querySelectorAll('#qrModeSeg .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
        renderQRCode();
      });
    });

    // Copy buttons
    document.querySelectorAll('[data-copy]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const text = $(btn.dataset.copy).textContent.trim();
        if (!text || text === '—') return;
        const ok = await copyText(text);
        showToast(ok ? `已复制：${text}` : '复制失败，请手动选中复制');
      });
    });

    $('btnRefreshNet').addEventListener('click', async () => {
      await refreshStatus();
      showToast('已刷新当前局域网网络信息');
    });

    // Connectivity test
    $('btnConnectivity').addEventListener('click', async () => {
      const btn = $('btnConnectivity');
      btn.disabled = true;
      btn.textContent = '检测中…';
      $('connResults').innerHTML = '';
      try {
        const data = await api('/api/connectivity', 'POST', {});
        $('connResults').innerHTML = (data.results || [])
          .map(
            (r) => `
            <div class="conn-item">
              <span>${escapeHtml(r.label)}</span>
              <span class="delay-badge ${r.ok ? (r.latencyMs < 600 ? 'fast' : 'mid') : 'slow'}">
                ${r.ok ? `${r.latencyMs} ms` : '失败'}
              </span>
            </div>`
          )
          .join('');
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = '立即检测';
      }
    });

    // Device alias & block
    $('clientList').addEventListener('click', async (e) => {
      const renameBtn = e.target.closest('[data-rename-ip]');
      if (renameBtn) {
        const ip = renameBtn.dataset.renameIp;
        const cur = renameBtn.dataset.currentAlias || '';
        const next = window.prompt(`为设备 ${ip} 设置备注名称（留空清除）：`, cur);
        if (next === null) return;
        try {
          await api('/api/devices/alias', 'POST', { ip, alias: next });
          await refreshStatus();
          showToast(next.trim() ? `已备注：${next.trim()}` : '已清除设备备注');
        } catch (err) {
          showToast(err.message);
        }
        return;
      }

      const blockBtn = e.target.closest('[data-toggle-block]');
      if (blockBtn) {
        const ip = blockBtn.dataset.toggleBlock;
        const isBlocked = blockBtn.dataset.blocked === '1';
        try {
          await api('/api/devices/block', 'POST', { ip, blocked: !isBlocked });
          await refreshStatus();
          showToast(!isBlocked ? `已封禁设备 ${ip} 并断开其连接` : `已解除封禁 ${ip}`);
        } catch (err) {
          showToast(err.message);
        }
      }
    });

    // Subscription & settings
    $('btnToggleSubEye').addEventListener('click', () => {
      const inp = $('subUrlInput');
      const hidden = inp.type === 'password';
      inp.type = hidden ? 'text' : 'password';
      $('btnToggleSubEye').textContent = hidden ? '隐藏' : '显示';
    });

    $('btnUpdateSub').addEventListener('click', async () => {
      const btn = $('btnUpdateSub');
      btn.disabled = true;
      btn.textContent = '拉取中…';
      try {
        const url = $('subUrlInput').value.trim();
        await api('/api/subscription', 'POST', { subscriptionUrl: url || null });
        $('subUrlInput').value = '';
        await refreshStatus();
        await refreshProxies();
        await refreshLogs();
        showToast('订阅更新成功，节点已刷新');
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = '拉取 / 更新订阅';
      }
    });

    $('btnImportCv').addEventListener('click', async () => {
      try {
        await api('/api/import-clash-verge', 'POST', {});
        await refreshStatus();
        await refreshProxies();
        await refreshLogs();
        showToast('已导入 Clash Verge 本地节点配置');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('failoverToggle').addEventListener('change', async (e) => {
      try {
        const r = await api('/api/auto-failover', 'POST', { enabled: e.target.checked });
        e.target.checked = r.autoFailover;
        await refreshStatus();
        showToast(r.autoFailover ? '已开启自动健康巡检与故障切换' : '已关闭自动故障切换');
      } catch (err) {
        e.target.checked = !e.target.checked;
        showToast(err.message);
      }
    });

    $('sleepToggle').addEventListener('change', async (e) => {
      try {
        const r = await api('/api/sleep', 'POST', { preventSleep: e.target.checked });
        e.target.checked = r.preventSleep;
        showToast(r.preventSleep ? '已开启防休眠保护' : '已关闭防休眠保护');
      } catch (err) {
        e.target.checked = !e.target.checked;
        showToast(err.message);
      }
    });

    $('launchAtLoginToggle').addEventListener('change', async (e) => {
      try {
        const r = await api('/api/launch-at-login', 'POST', { enabled: e.target.checked });
        e.target.checked = r.launchAtLogin;
        showToast(r.launchAtLogin ? '已开启登录自动启动' : '已取消登录自动启动');
      } catch (err) {
        e.target.checked = !e.target.checked;
        showToast(err.message);
      }
    });

    $('btnSavePort').addEventListener('click', async () => {
      const port = Number($('portInput').value);
      try {
        state.status = await api('/api/port', 'POST', { proxyPort: port });
        renderStatus();
        showToast(`代理端口已修改为 ${port}`);
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnEnablePin').addEventListener('click', async () => {
      const pin = $('pinSetInput').value.trim();
      if (!pin) {
        showToast('请输入 4～16 位 PIN 码');
        return;
      }
      try {
        await api('/api/security/pin', 'POST', { enabled: true, pin });
        $('pinSetInput').value = '';
        await refreshStatus();
        showToast('已启用控制台 PIN 码保护');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnDisablePin').addEventListener('click', async () => {
      try {
        await api('/api/security/pin', 'POST', { enabled: false });
        await refreshStatus();
        showToast('已关闭 PIN 码保护');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnSavePacRules').addEventListener('click', async () => {
      const lines = $('pacDirectInput').value
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      try {
        const r = await api('/api/pac-rules', 'POST', { directDomains: lines });
        await refreshStatus();
        showToast(`已保存 ${r.pacDirectDomains.length} 条 PAC 直连规则`);
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnRefreshLogs').addEventListener('click', refreshLogs);
  }

  async function init() {
    bindEvents();
    renderSparkline();

    try {
      const auth = await fetch('/api/auth/status', { credentials: 'same-origin' }).then((r) => r.json());
      if (auth.pinEnabled && !auth.authenticated) {
        setPinOverlay(true);
      } else {
        await bootstrapData();
      }
    } catch {
      await bootstrapData();
    }

    setInterval(refreshStatus, 5000);
    setInterval(() => {
      if (state.activeTab === 'connections' && !state.locked) {
        refreshConnections();
      }
    }, 3000);
  }

  init();
})();
