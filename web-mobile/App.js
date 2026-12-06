import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, Linking, Pressable, SafeAreaView, StatusBar, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import Constants from "expo-constants";

/* The whole Stashr website in one full-screen app: every page, every Explore option, always the latest site. */
const WEB_URL = String(Constants.expoConfig?.extra?.webUrl || "https://stashr.tanush.qd.je").replace(/\/+$/, "");
const ORIGIN = new URL(WEB_URL).origin;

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
        onLoadEnd={() => setReady(true)}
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
