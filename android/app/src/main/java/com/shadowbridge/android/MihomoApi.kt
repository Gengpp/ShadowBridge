package com.shadowbridge.android

import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

object MihomoApi {
    private val base = "http://127.0.0.1:${ConfigHelper.CTL_PORT}"

    fun request(method: String, path: String, jsonBody: String? = null, timeoutMs: Int = 5000): String {
        val conn = (URL("$base$path").openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = timeoutMs
            readTimeout = timeoutMs
            if (jsonBody != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
        }
        if (jsonBody != null) {
            conn.outputStream.use { it.write(jsonBody.toByteArray(Charsets.UTF_8)) }
        }
        val code = conn.responseCode
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.use { BufferedReader(InputStreamReader(it)).readText() } ?: ""
        conn.disconnect()
        if (code !in 200..299) {
            throw RuntimeException("HTTP $code: $text")
        }
        return text
    }

    fun getProxies(): JSONObject = JSONObject(request("GET", "/proxies", null, 5000))

    fun getConfigs(): JSONObject = JSONObject(request("GET", "/configs", null, 3000))

    fun setMode(mode: String) {
        request("PATCH", "/configs", JSONObject().put("mode", mode).toString(), 4000)
    }

    fun selectProxy(group: String, name: String) {
        val encGroup = URLEncoder.encode(group, "UTF-8").replace("+", "%20")
        request("PUT", "/proxies/$encGroup", JSONObject().put("name", name).toString(), 4000)
    }

    fun testGroupDelay(group: String, timeout: Int = 4500): JSONObject {
        val encGroup = URLEncoder.encode(group, "UTF-8").replace("+", "%20")
        val encUrl = URLEncoder.encode("https://www.gstatic.com/generate_204", "UTF-8")
        return JSONObject(request("GET", "/group/$encGroup/delay?timeout=$timeout&url=$encUrl", null, timeout + 3000))
    }

    fun testProxyDelay(name: String, timeout: Int = 4500): Int {
        val encName = URLEncoder.encode(name, "UTF-8").replace("+", "%20")
        val encUrl = URLEncoder.encode("https://www.gstatic.com/generate_204", "UTF-8")
        val res = JSONObject(request("GET", "/proxies/$encName/delay?timeout=$timeout&url=$encUrl", null, timeout + 2000))
        return res.optInt("delay", -1)
    }
}
