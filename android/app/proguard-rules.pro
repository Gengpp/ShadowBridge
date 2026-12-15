-keep class hev.htproxy.** { *; }
-dontwarn hev.htproxy.**
-keepclassmembers class com.shadowbridge.android.MainActivity$JsBridge {
    @android.webkit.JavascriptInterface <methods>;
}
