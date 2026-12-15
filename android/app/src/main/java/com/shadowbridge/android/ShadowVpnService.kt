package com.shadowbridge.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.VpnService
import android.os.Build
import android.os.ParcelFileDescriptor
import hev.htproxy.TProxyService
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

class ShadowVpnService : VpnService() {

    companion object {
        const val ACTION_START = "com.shadowbridge.android.START_VPN"
        const val ACTION_STOP = "com.shadowbridge.android.STOP_VPN"
        private const val CHANNEL_ID = "shadowbridge_vpn_channel"
        private const val NOTIFICATION_ID = 1001

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var lastError: String? = null
            private set
    }

    private var tunInterface: ParcelFileDescriptor? = null
    private var mihomoProcess: Process? = null
    private var tproxyStarted = false

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopVpnInternal()
            return START_NOT_STICKY
        }

        startForegroundCompat()
        Thread {
            startVpnInternal()
        }.start()
        return START_STICKY
    }

    override fun onRevoke() {
        stopVpnInternal()
        super.onRevoke()
    }

    override fun onDestroy() {
        stopVpnInternal()
        super.onDestroy()
    }

    private fun startForegroundCompat() {
        val openIntent = Intent(this, MainActivity::class.java)
        val openPending = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = Intent(this, ShadowVpnService::class.java).apply { action = ACTION_STOP }
        val stopPending = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        val notification = builder
            .setContentTitle("ShadowBridge 正在运行")
            .setContentText("已接管本机网络分流代理")
            .setSmallIcon(android.R.drawable.ic_menu_compass)
            .setContentIntent(openPending)
            .addAction(
                Notification.Action.Builder(
                    null as android.graphics.drawable.Icon?,
                    "断开",
                    stopPending
                ).build()
            )
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "ShadowBridge VPN 服务",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "保持后台代理隧道持续运行"
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm?.createNotificationChannel(channel)
        }
    }

    @Synchronized
    private fun startVpnInternal() {
        if (isRunning) return
        lastError = null

        try {
            if (!ConfigHelper.hasSubscription(this)) {
                throw IllegalStateException("请先在主页拉取或导入订阅配置")
            }

            val prefs = getSharedPreferences("shadowbridge_prefs", MODE_PRIVATE)
            val mode = prefs.getString("mode", "rule") ?: "rule"
            val rawYaml = ConfigHelper.getRawSubFile(this).readText()
            val patched = ConfigHelper.patchSubscriptionYaml(rawYaml, mode)
            val workDir = ConfigHelper.getWorkDir(this)
            val cfgFile = ConfigHelper.getPatchedConfigFile(this)
            cfgFile.writeText(patched)

            val mihomoBin = File(applicationInfo.nativeLibraryDir, "libmihomo.so")
            if (!mihomoBin.exists()) {
                throw IllegalStateException("未找到内置内核 libmihomo.so")
            }
            mihomoBin.setExecutable(true)

            val pb = ProcessBuilder(
                mihomoBin.absolutePath,
                "-d", workDir.absolutePath,
                "-f", cfgFile.absolutePath
            )
            pb.directory(workDir)
            pb.redirectErrorStream(true)
            val proc = pb.start()
            mihomoProcess = proc

            // 异步消费 mihomo 输出防止管道阻塞
            Thread {
                try {
                    proc.inputStream.bufferedReader().use { reader ->
                        while (reader.readLine() != null) { /* drain */ }
                    }
                } catch (_: Exception) {
                }
            }.start()

            if (!waitForMihomoReady(proc)) {
                throw IllegalStateException("Mihomo 内核启动超时或配置校验失败")
            }

            // 恢复上次选中的节点
            val savedGroup = prefs.getString("selected_group", null)
            val savedNode = prefs.getString("selected_node", null)
            if (!savedGroup.isNullOrBlank() && !savedNode.isNullOrBlank()) {
                try {
                    MihomoApi.selectProxy(savedGroup, savedNode)
                } catch (_: Exception) {
                }
            }

            val builder = Builder()
                .setSession("ShadowBridge")
                .setMtu(8500)
                .addAddress("172.19.0.1", 30)
                .addRoute("0.0.0.0", 0)
                .addDnsServer("172.19.0.2")

            // 关键：排除自身包名，避免 mihomo 出站流量再次进入 VPN 形成死循环
            try {
                builder.addDisallowedApplication(packageName)
            } catch (_: Exception) {
            }

            val pfd = builder.establish()
                ?: throw IllegalStateException("创建 Android 虚拟网卡失败（请确认已授予 VPN 权限）")
            tunInterface = pfd

            val tproxyCfg = ConfigHelper.writeTProxyConfig(this)
            TProxyService.TProxyStartService(tproxyCfg.absolutePath, pfd.fd)
            tproxyStarted = true
            isRunning = true
        } catch (e: Exception) {
            lastError = e.message ?: "启动 VPN 失败"
            stopVpnInternal()
        }
    }

    private fun waitForMihomoReady(proc: Process): Boolean {
        val deadline = System.currentTimeMillis() + 8000
        while (System.currentTimeMillis() < deadline) {
            if (!proc.isAlive) return false
            try {
                val conn = (URL("http://127.0.0.1:${ConfigHelper.CTL_PORT}/version").openConnection() as HttpURLConnection).apply {
                    connectTimeout = 500
                    readTimeout = 500
                }
                if (conn.responseCode in 200..299) {
                    conn.disconnect()
                    return true
                }
                conn.disconnect()
            } catch (_: Exception) {
            }
            Thread.sleep(200)
        }
        return false
    }

    @Synchronized
    private fun stopVpnInternal() {
        isRunning = false
        if (tproxyStarted) {
            tproxyStarted = false
            try {
                TProxyService.TProxyStopService()
            } catch (_: Exception) {
            }
        }
        try {
            tunInterface?.close()
        } catch (_: Exception) {
        }
        tunInterface = null

        try {
            mihomoProcess?.destroy()
            mihomoProcess = null
        } catch (_: Exception) {
        }

        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }
}
