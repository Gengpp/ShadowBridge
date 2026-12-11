(() => {
  const state = {
    status: null,
    groups: [],
    nodes: {},
    activeGroup: null,
    search: '',
    region: 'all',
    sortByDelay: false,
    qrMode: 'panel',
    trafficEs: null,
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
    showToast._timer = setTimeout(() => el.classList.remove('show'), 2400);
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

  async function api(path, method = 'GET', body = null) {
    const opts = { method, headers: {} };
    if (body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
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

  function renderStatus() {
    const s = state.status;
    if (!s) return;

    const pill = $('statusPill');
    pill.className = 'status-pill ' + (s.sharingEnabled && s.coreReady ? 'online' : 'warn');
    $('statusText').textContent = s.sharingEnabled
      ? (s.coreReady ? `共享运行中 · ${s.nodeCount} 节点` : '内核未就绪')
      : '共享已暂停';

    const banner = $('errorBanner');
    if (s.lastError) {
      banner.textContent = `提示：${s.lastError}`;
      banner.style.display = 'block';
    } else if (s.network?.firewallEnabled) {
      banner.textContent = '提示：当前 macOS 防火墙已开启，若 iPhone 无法连接，请在「系统设置 → 网络 → 防火墙」中允许 node / ShadowBridge 接入。';
      banner.style.display = 'block';
    } else {
      banner.style.display = 'none';
    }

    $('sharingToggle').checked = Boolean(s.sharingEnabled);
    $('sleepToggle').checked = Boolean(s.preventSleep);

    $('heroGroupLabel').textContent = s.currentGroup
      ? `当前策略组：${s.currentGroup} · ${s.engineMode === 'standalone' ? '独立引擎' : '桥接 Clash Verge'}`
      : '当前节点';
    $('heroNodeName').textContent = s.currentNode || (s.coreReady ? '已就绪' : '未连接内核');
    $('metaProxyAddr').textContent = `${s.lanIp}:${s.proxyPort}`;
    $('metaClients').textContent = `${s.clients.length} 台 (${s.activeGatewayConnections} 连接)`;

    // Mode buttons
    document.querySelectorAll('#modeSegment .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === s.mihomoMode);
    });

    // Engine buttons
    document.querySelectorAll('#engineSegment .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.engine === s.engineMode);
    });

    // Connect tab
    $('connIp').textContent = s.lanIp;
    $('connPort').textContent = String(s.proxyPort);
    $('connPac').textContent = s.pacUrl;
    $('connPanel').textContent = s.panelUrl;
    $('guidePacSample').textContent = s.pacUrl;
    $('guideIpSample').textContent = s.lanIp;
    $('guidePortSample').textContent = String(s.proxyPort);

    if (document.activeElement !== $('portInput')) {
      $('portInput').value = String(s.proxyPort);
    }

    // QR Code
    renderQRCode();

    // Connected clients
    const clientEl = $('clientList');
    if (!s.clients || s.clients.length === 0) {
      clientEl.innerHTML = '<div style="color:var(--text-muted)">暂无 iPhone 接入记录（配置完代理并在手机打开任意网页后会自动显示）</div>';
    } else {
      clientEl.innerHTML = s.clients
        .map(
          (c) => `
          <div class="client-row">
            <div>
              <strong style="font-family:ui-monospace,monospace;">${escapeHtml(c.ip)}</strong>
              <span style="color:var(--text-muted);margin-left:8px;">活跃 ${c.activeConnections} · 累计 ${c.totalConnections} 次</span>
            </div>
            <div style="color:var(--text-muted);font-variant-numeric:tabular-nums;">
              ↑ ${formatBytes(c.bytesUp)} &nbsp; ↓ ${formatBytes(c.bytesDown)}
            </div>
          </div>`
        )
        .join('');
    }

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

    // Diagnostics
    $('diagInfo').textContent =
      `网卡 ${s.network.primaryInterface} (${s.lanIp}) · Mihomo ${s.coreVersion || '未运行'} · ` +
      `Clash Verge ${s.clashVerge.running ? `运行中 (:${s.clashVerge.mixedPort})` : '未运行'} · ` +
      `防火墙 ${s.network.firewallEnabled ? '开启' : '关闭'}`;
  }

  function renderQRCode() {
    const s = state.status;
    if (!s || !window.ShadowQR) return;
    const text = state.qrMode === 'pac' ? s.pacUrl : s.panelUrl;
    try {
      $('qrContainer').innerHTML = window.ShadowQR.renderQRCodeSvg(text, 3);
      $('qrCaption').textContent =
        state.qrMode === 'pac'
          ? '扫码获取 PAC 自动代理脚本链接'
          : 'iPhone 相机扫码直达手机端控制台';
    } catch (err) {
      $('qrContainer').textContent = err.message;
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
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
        const da = a.delay ?? 999999;
        const db = b.delay ?? 999999;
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
          <button class="delay-badge ${delayClass}" data-test-node="${escapeHtml(item.name)}" title="测试该节点延迟">${delayText}</button>
        </div>`;
      })
      .join('');
  }

  async function refreshStatus() {
    try {
      state.status = await api('/api/status');
      renderStatus();
    } catch (err) {
      $('statusText').textContent = '后端离线';
      $('statusPill').className = 'status-pill warn';
    }
  }

  async function refreshProxies() {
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

  async function refreshLogs() {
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
    if (state.trafficEs) {
      state.trafficEs.close();
      state.trafficEs = null;
    }
    const es = new EventSource('/api/traffic');
    es.onmessage = (ev) => {
      try {
        const sample = JSON.parse(ev.data);
        $('speedUp').textContent = formatSpeed(sample.up || 0);
        $('speedDown').textContent = formatSpeed(sample.down || 0);
      } catch {
        // ignore
      }
    };
    state.trafficEs = es;
  }

  function bindEvents() {
    // Tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === target));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${target}`));
        if (target === 'settings') refreshLogs();
      });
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

    // Group pills
    $('groupPills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-group]');
      if (!btn) return;
      state.activeGroup = btn.dataset.group;
      renderGroups();
      renderNodes();
    });

    // Region pills
    $('regionPills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-region]');
      if (!btn) return;
      state.region = btn.dataset.region;
      document.querySelectorAll('#regionPills .pill').forEach((p) => p.classList.toggle('active', p === btn));
      renderNodes();
    });

    // Search
    $('nodeSearch').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderNodes();
    });

    // Sort by delay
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
          if (state.nodes[name]) {
            state.nodes[name].delay = r.delay > 0 ? r.delay : -1;
          }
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
        showToast(`测速完成：${Object.keys(delays).length} 个可用节点`);
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = '一键测速';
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

    // Refresh network IP
    $('btnRefreshNet').addEventListener('click', async () => {
      await refreshStatus();
      showToast('已刷新当前局域网 IP');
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

    // Subscription update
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

    // Sleep toggle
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

    // Port save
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

    $('btnRefreshLogs').addEventListener('click', refreshLogs);
  }

  async function init() {
    bindEvents();
    await refreshStatus();
    await refreshProxies();
    connectTrafficStream();
    setInterval(refreshStatus, 5000);
  }

  init();
})();
