package com.shadowbridge.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URL
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private val executor = Executors.newCachedThreadPool()

    private val vpnPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK) {
            startVpnService()
        } else {
            notifyJs("onToast", "未授予 VPN 权限，无法启动代理")
            notifyJs("onStatusUpdate", buildStatusJson())
        }
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ -> }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            webChromeClient = WebChromeClient()
            webViewClient = WebViewClient()
            addJavascriptInterface(JsBridge(), "AndroidBridge")
            setBackgroundColor(0xFF080D1A.toInt())
        }
        setContentView(webView)
        webView.loadUrl("file:///android_asset/index.html")
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun startVpnService() {
        val intent = Intent(this, ShadowVpnService::class.java).apply {
            action = ShadowVpnService.ACTION_START
        }
        ContextCompat.startForegroundService(this, intent)
    }

    private fun stopVpnService() {
        val intent = Intent(this, ShadowVpnService::class.java).apply {
            action = ShadowVpnService.ACTION_STOP
        }
        startService(intent)
    }

    private fun notifyJs(fn: String, payload: String) {
        val escaped = JSONObject.quote(payload)
        runOnUiThread {
            webView.evaluateJavascript("window.$fn && window.$fn($escaped);", null)
        }
    }

    private fun buildStatusJson(): String {
        val prefs = getSharedPreferences("shadowbridge_prefs", MODE_PRIVATE)
        val obj = JSONObject()
        obj.put("running", ShadowVpnService.isRunning)
        obj.put("lastError", ShadowVpnService.lastError ?: "")
        obj.put("mode", prefs.getString("mode", "rule") ?: "rule")
        obj.put("subUrl", prefs.getString("sub_url", "") ?: "")
        obj.put("subUpdatedAt", prefs.getString("sub_updated_at", "") ?: "")
        obj.put("hasSub", ConfigHelper.hasSubscription(this))
        obj.put("selectedGroup", prefs.getString("selected_group", "Proxy") ?: "Proxy")
        obj.put("selectedNode", prefs.getString("selected_node", "") ?: "")

        if (ShadowVpnService.isRunning) {
            try {
                val cfg = MihomoApi.getConfigs()
                obj.put("mode", cfg.optString("mode", "rule").lowercase())
                val proxies = MihomoApi.getProxies().optJSONObject("proxies")
                if (proxies != null) {
                    val mainGroup = findPrimaryGroup(proxies)
                    if (mainGroup != null) {
                        obj.put("selectedGroup", mainGroup)
                        obj.put("selectedNode", proxies.optJSONObject(mainGroup)?.optString("now", "") ?: "")
                    }
                }
            } catch (_: Exception) {
            }
        }
        return obj.toString()
    }

    private fun findPrimaryGroup(proxies: JSONObject): String? {
        val preferred = listOf("Proxy", "节点选择", "PROXY", "Select")
        for (g in preferred) {
            val item = proxies.optJSONObject(g)
            if (item != null && item.has("all")) return g
        }
        val keys = proxies.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val item = proxies.optJSONObject(k)
            if (k != "GLOBAL" && item != null && item.optString("type") == "Selector" && item.has("all")) {
                return k
            }
        }
        return null
    }

    private fun testRealProxyConnectivity(urlStr: String = "https://www.gstatic.com/generate_204", timeoutMs: Int = 3800): Pair<Boolean, Int> {
        val started = System.currentTimeMillis()
        return try {
            val proxy = Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", ConfigHelper.MIXED_PORT))
            val conn = (URL(urlStr).openConnection(proxy) as HttpURLConnection).apply {
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                instanceFollowRedirects = false
            }
            val code = conn.responseCode
            conn.disconnect()
            val elapsed = (System.currentTimeMillis() - started).toInt()
            Pair(code in 200..399, elapsed)
        } catch (_: Exception) {
            Pair(false, (System.currentTimeMillis() - started).toInt())
        }
    }

    inner class JsBridge {
        @JavascriptInterface
        fun getStatus(): String = buildStatusJson()

        @JavascriptInterface
        fun toggleVpn(enable: Boolean) {
            if (!enable) {
                stopVpnService()
                return
            }
            if (!ConfigHelper.hasSubscription(this@MainActivity)) {
                notifyJs("onToast", "请先填写并拉取 Clash 订阅链接")
                notifyJs("onStatusUpdate", buildStatusJson())
                return
            }
            val prep = VpnService.prepare(this@MainActivity)
            if (prep != null) {
                vpnPermissionLauncher.launch(prep)
            } else {
                startVpnService()
            }
        }

        @JavascriptInterface
        fun updateSubscription(rawUrl: String) {
            executor.execute {
                try {
                    val urlStr = rawUrl.trim()
                    if (!urlStr.startsWith("http://") && !urlStr.startsWith("https://")) {
                        throw IllegalArgumentException("请输入正确的 http:// 或 https:// 订阅地址")
                    }
                    val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                        connectTimeout = 15000
                        readTimeout = 15000
                        setRequestProperty("User-Agent", "clash.meta/v1.19.0")
                    }
                    val code = conn.responseCode
                    val body = (if (code in 200..299) conn.inputStream else conn.errorStream)
                        ?.use { BufferedReader(InputStreamReader(it)).readText() } ?: ""
                    conn.disconnect()

                    if (code !in 200..299) {
                        throw IllegalStateException("订阅服务器返回 HTTP $code")
                    }
                    if (!body.contains("proxies:") && !body.contains("proxy-providers:")) {
                        throw IllegalStateException("订阅内容不是有效的 Clash YAML 配置")
                    }

                    ConfigHelper.getRawSubFile(this@MainActivity).writeText(body)
                    getSharedPreferences("shadowbridge_prefs", MODE_PRIVATE).edit()
                        .putString("sub_url", urlStr)
                        .putString("sub_updated_at", java.text.DateFormat.getDateTimeInstance().format(java.util.Date()))
                        .apply()

                    notifyJs("onToast", "订阅更新成功（${body.length / 1024} KB）")
                    notifyJs("onStatusUpdate", buildStatusJson())

                    if (ShadowVpnService.isRunning) {
                        stopVpnService()
                        Thread.sleep(400)
                        startVpnService()
                    }
                } catch (e: Exception) {
                    notifyJs("onToast", "订阅更新失败：${e.message}")
                    notifyJs("onStatusUpdate", buildStatusJson())
                }
            }
        }

        @JavascriptInterface
        fun setMode(mode: String) {
            executor.execute {
                try {
                    getSharedPreferences("shadowbridge_prefs", MODE_PRIVATE).edit().putString("mode", mode).apply()
                    if (ShadowVpnService.isRunning) {
                        MihomoApi.setMode(mode)
                    }
                    notifyJs("onStatusUpdate", buildStatusJson())
                    notifyJs("onToast", "已切换代理模式")
                } catch (e: Exception) {
                    notifyJs("onToast", "切换失败：${e.message}")
                }
            }
        }

        @JavascriptInterface
        fun fetchProxies() {
            executor.execute {
                try {
                    if (!ShadowVpnService.isRunning) {
                        notifyJs("onProxiesUpdate", JSONObject().put("groups", JSONArray()).toString())
                        return@execute
                    }
                    val all = MihomoApi.getProxies().optJSONObject("proxies") ?: JSONObject()
                    val groups = JSONArray()
                    val nodes = JSONObject()
                    val groupTypes = setOf("Selector", "URLTest", "Fallback", "LoadBalance")

                    val keys = all.keys()
                    while (keys.hasNext()) {
                        val name = keys.next()
                        val item = all.optJSONObject(name) ?: continue
                        val type = item.optString("type", "")
                        if (groupTypes.contains(type) && item.has("all")) {
                            groups.put(
                                JSONObject()
                                    .put("name", name)
                                    .put("type", type)
                                    .put("now", item.optString("now", ""))
                                    .put("all", item.optJSONArray("all"))
                            )
                        } else {
                            val hist = item.optJSONArray("history")
                            val lastDelay = if (hist != null && hist.length() > 0) {
                                hist.optJSONObject(hist.length() - 1)?.optInt("delay", 0) ?: 0
                            } else 0
                            nodes.put(
                                name,
                                JSONObject()
                                    .put("name", name)
                                    .put("type", type)
                                    .put("delay", if (lastDelay > 0) lastDelay else JSONObject.NULL)
                            )
                        }
                    }

                    val res = JSONObject().put("groups", groups).put("nodes", nodes)
                    notifyJs("onProxiesUpdate", res.toString())
                } catch (_: Exception) {
                    notifyJs("onProxiesUpdate", JSONObject().put("groups", JSONArray()).toString())
                }
            }
        }

        @JavascriptInterface
        fun selectProxy(group: String, name: String) {
            executor.execute {
                try {
                    MihomoApi.selectProxy(group, name)
                    getSharedPreferences("shadowbridge_prefs", MODE_PRIVATE).edit()
                        .putString("selected_group", group)
                        .putString("selected_node", name)
                        .apply()
                    notifyJs("onToast", "已切换到：$name")
                    notifyJs("onStatusUpdate", buildStatusJson())
                    fetchProxies()
                } catch (e: Exception) {
                    notifyJs("onToast", "切换节点失败：${e.message}")
                }
            }
        }

        @JavascriptInterface
        fun testGroupDelay(group: String) {
            executor.execute {
                try {
                    val delays = MihomoApi.testGroupDelay(group)
                    notifyJs("onGroupDelays", JSONObject().put("group", group).put("delays", delays).toString())
                    notifyJs("onToast", "测速完成")
                } catch (e: Exception) {
                    notifyJs("onToast", "测速失败：${e.message}")
                }
            }
        }

        @JavascriptInterface
        fun autoSelectBest(group: String) {
            executor.execute {
                try {
                    if (!ShadowVpnService.isRunning) {
                        notifyJs("onToast", "请先开启 VPN 开关")
                        return@execute
                    }
                    val all = MihomoApi.getProxies().optJSONObject("proxies") ?: JSONObject()
                    val targetGroup = group.ifBlank { findPrimaryGroup(all) ?: "Proxy" }
                    val prevNode = all.optJSONObject(targetGroup)?.optString("now", "") ?: ""
                    val delays = MihomoApi.testGroupDelay(targetGroup)

                    val bannerRegex = Regex("无法使用|更新订阅|剩余流量|到期|官网|套餐|公告|域名|通知|重置|购买|流量|过期|客服")
                    val candidates = mutableListOf<Pair<String, Int>>()
                    val keys = delays.keys()
                    while (keys.hasNext()) {
                        val name = keys.next()
                        val ms = delays.optInt(name, -1)
                        if (ms > 0 && name != "DIRECT" && name != "REJECT" && !bannerRegex.containsMatchIn(name)) {
                            candidates.add(Pair(name, ms))
                        }
                    }
                    candidates.sortBy { it.second }

                    if (candidates.isEmpty()) {
                        notifyJs("onToast", "未找到可用的 HTTPS 节点")
                        return@execute
                    }

                    // 真实 HTTPS 请求逐个验证，跳过测速通但实际不通的假通节点
                    var picked: Pair<String, Int>? = null
                    var realMs = 0
                    for ((name, ms) in candidates.take(4)) {
                        MihomoApi.selectProxy(targetGroup, name)
                        Thread.sleep(250)
                        val (ok, elapsed) = testRealProxyConnectivity()
                        if (ok) {
                            picked = Pair(name, ms)
                            realMs = elapsed
                            break
                        }
                    }

                    if (picked == null) {
                        if (prevNode.isNotBlank()) {
                            MihomoApi.selectProxy(targetGroup, prevNode)
                        }
                        notifyJs("onToast", "前 4 个低延迟节点真实验证均失败，已保持原节点")
                        return@execute
                    }

                    getSharedPreferences("shadowbridge_prefs", MODE_PRIVATE).edit()
                        .putString("selected_group", targetGroup)
                        .putString("selected_node", picked.first)
                        .apply()

                    notifyJs("onToast", "已优选：${picked.first}（测速 ${picked.second}ms / 真实 ${realMs}ms）")
                    notifyJs("onStatusUpdate", buildStatusJson())
                    fetchProxies()
                } catch (e: Exception) {
                    notifyJs("onToast", "优选失败：${e.message}")
                }
            }
        }

        @JavascriptInterface
        fun testConnectivity() {
            executor.execute {
                val (ok, ms) = testRealProxyConnectivity("https://www.gstatic.com/generate_204", 5000)
                notifyJs("onToast", if (ok) "Google 外网连通正常 (${ms}ms)" else "Google 外网连接失败 (${ms}ms)")
            }
        }
    }
}
