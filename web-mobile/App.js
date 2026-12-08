import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, Linking, Platform, Pressable, SafeAreaView, StatusBar, StyleSheet, Text, View } from "react-native";
import { requireOptionalNativeModule } from "expo-modules-core";
import { WebView } from "react-native-webview";
import Constants from "expo-constants";

/* The whole Stashr website in one full-screen app: every page, every Explore option, always the latest site. */
const WEB_URL = String(Constants.expoConfig?.extra?.webUrl || "https://stashr.tanush.qd.je").replace(/\/+$/, "");
const ORIGIN = new URL(WEB_URL).origin;
const NativeSms = Platform.OS === "android" ? requireOptionalNativeModule("StashrWebSms") : null;
const SMS_BRIDGE_JS = `(function () {
  if (window.StashrNativeSMS && window.StashrNativeSMS.__bridge) return true;
  var pending = Object.create(null);
  var sequence = 0;
  function call(type, payload) {
    return new Promise(function (resolve, reject) {
      var id = String(++sequence);
      pending[id] = { resolve: resolve, reject: reject };
      if (!window.ReactNativeWebView || !window.ReactNativeWebView.postMessage) {
        delete pending[id]; reject(new Error("Android SMS bridge is unavailable.")); return;
      }
      window.ReactNativeWebView.postMessage(JSON.stringify({ id: id, type: type, payload: payload || {} }));
      setTimeout(function () {
        if (pending[id]) { delete pending[id]; reject(new Error("The Android SMS request timed out.")); }
      }, 90000);
    });
  }
  window.__stashrNativeSmsReply = function (message) {
    var item = message && pending[String(message.id)];
    if (!item) return;
    delete pending[String(message.id)];
    if (message.ok) item.resolve(message.result);
    else item.reject(new Error(message.error || "Android SMS operation failed."));
  };
  window.StashrNativeSMS = {
    __bridge: true,
    supported: true,
    hasPermission: function () { return call("hasPermission"); },
    requestPermission: function () { return call("requestPermission"); },
    readBankSms: function (options) { return call("readBankSms", options || {}); }
  };
  window.dispatchEvent(new Event("stashr-native-sms-ready"));
})(); true;`;

export default function App() {
  const web = useRef(null);
  const [ready, setReady] = useState(false);
  const [canGoBack, setCanGoBack] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (canGoBack && web.current) { web.current.goBack(); return true; }
      return false;
    });
    return () => sub.remove();
  }, [canGoBack]);

  const retry = () => { setError(""); setReady(false); web.current?.reload(); };

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar barStyle="light-content" backgroundColor="#08121a" />
      {error ? (
        <View style={styles.center}>
          <Text style={styles.text}>{error}</Text>
          <Pressable onPress={retry} style={styles.btn}><Text style={styles.btnText}>Try again</Text></Pressable>
        </View>
      ) : null}
      <WebView
        ref={web}
        source={{ uri: WEB_URL }}
        style={[styles.web, error ? styles.hidden : null]}
        originWhitelist={["https://*"]}
        javaScriptEnabled
        domStorageEnabled
        sharedCookiesEnabled
        thirdPartyCookiesEnabled
        cacheEnabled
        pullToRefreshEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        setSupportMultipleWindows={false}
        overScrollMode="never"
        setBuiltInZoomControls={false}
        textZoom={100}
        androidLayerType="hardware"
        nestedScrollEnabled
        onNavigationStateChange={(s) => setCanGoBack(Boolean(s.canGoBack))}
        injectedJavaScriptBeforeContentLoaded={SMS_BRIDGE_JS}
        onLoadEnd={() => { setReady(true); web.current?.injectJavaScript(SMS_BRIDGE_JS); }}
        onMessage={async (event) => {
          let message;
          try { message = JSON.parse(event?.nativeEvent?.data || "{}"); } catch (_) { return; }
          if (!message || !message.id || !["hasPermission", "requestPermission", "readBankSms"].includes(message.type)) return;
          const reply = (payload) => {
            const script = "window.__stashrNativeSmsReply && window.__stashrNativeSmsReply(" + JSON.stringify(payload) + "); true;";
            web.current?.injectJavaScript(script);
          };
          try {
            if (!NativeSms) throw new Error("This Stashr Web APK does not include the Federal Bank SMS reader. Install the newest APK.");
            let result;
            if (message.type === "hasPermission") result = Boolean(NativeSms.hasPermission());
            else if (message.type === "requestPermission") result = Boolean(await NativeSms.requestPermission());
            else {
              const sinceMs = Number(message.payload?.sinceMs);
              const limit = Math.max(1, Math.min(200, Math.floor(Number(message.payload?.limit) || 200)));
              const afterId = Math.max(-1, Math.floor(Number(message.payload?.afterId) || 0));
              if (!Number.isFinite(sinceMs) || sinceMs < 0) throw new Error("Invalid SMS start date.");
              result = await NativeSms.readBankSms(sinceMs, limit, afterId);
            }
            reply({ id: message.id, ok: true, result });
          } catch (error) {
            reply({ id: message.id, ok: false, error: String(error?.message || "Could not read Federal Bank SMS.") });
          }
        }}
        onError={(e) => setError(e?.nativeEvent?.description || "Stashr could not be loaded. Check your connection.")}
        onHttpError={(e) => { if (Number(e?.nativeEvent?.statusCode) >= 500) setError("The Stashr server is busy. Try again in a moment."); }}
        onShouldStartLoadWithRequest={(r) => {
          const url = String(r.url || "");
          if (url === "about:blank") return true;
          if (/^(tel:|mailto:|sms:|whatsapp:|intent:|market:|https:\/\/(wa\.me|api\.whatsapp\.com)\/)/i.test(url)) { Linking.openURL(url).catch(() => {}); return false; }
          try {
            const u = new URL(url);
            if (u.protocol !== "https:") return false;
            if (u.origin === ORIGIN) return true;
          } catch { return false; }
          // Other https sites (OAuth sign-in, GitHub, docs) open in the browser, not inside the app.
          Linking.openURL(url).catch(() => {});
          return false;
        }}
        onFileDownload={(e) => { const d = e?.nativeEvent?.downloadUrl; if (d && d.startsWith("https://")) Linking.openURL(d).catch(() => {}); }}
      />
      {!ready && !error ? <View style={[styles.center, StyleSheet.absoluteFill]}><ActivityIndicator color="#39c6b7" size="large" /><Text style={styles.text}>Opening Stashr…</Text></View> : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#08121a" },
  web: { flex: 1, backgroundColor: "#08121a" },
  hidden: { height: 0, flex: 0 },
  center: { flex: 1, backgroundColor: "#08121a", alignItems: "center", justifyContent: "center", gap: 14, padding: 24 },
  text: { color: "#d9e8e7", fontSize: 15, fontWeight: "600", textAlign: "center" },
  btn: { backgroundColor: "#39c6b7", paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12 },
  btnText: { color: "#08121a", fontWeight: "700" },
});
