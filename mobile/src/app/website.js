import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BackHandler,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useLocalSearchParams, router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Constants from "expo-constants";
import { WebView } from "react-native-webview";
import { useTheme } from "../lib/theme";

const WEBSITE_BASE = String(
  process.env.EXPO_PUBLIC_WEBSITE_URL ||
  Constants.expoConfig?.extra?.websiteUrl ||
  "https://stashr.tanush.qd.je"
).replace(/\/+$/, "");

const FIT_JS = `(function(){var m=document.querySelector('meta[name=viewport]');if(!m){m=document.createElement('meta');m.name='viewport';document.head&&document.head.appendChild(m);}m&&(m.content='width=device-width,initial-scale=1,viewport-fit=cover');document.addEventListener('DOMContentLoaded',function(){var s=document.createElement('style');s.textContent='html,body{max-width:100vw;overflow-x:hidden;-webkit-tap-highlight-color:transparent}img,video{max-width:100%}';document.head.appendChild(s);});})();true;`;

function first(value) {
  return Array.isArray(value) ? value[0] : value;
}

function makeTarget(path) {
  const requested = first(path);
  const safePath = typeof requested === "string" && requested.startsWith("/") && !requested.startsWith("//")
    ? requested
    : "/passwords";
  try {
    const target = new URL(safePath, WEBSITE_BASE);
    if (target.protocol !== "https:" || target.origin !== new URL(WEBSITE_BASE).origin) {
      return `${WEBSITE_BASE}/passwords`;
    }
    return target.toString();
  } catch {
    return `${WEBSITE_BASE}/passwords`;
  }
}

export default function WebsiteScreen() {
  const params = useLocalSearchParams();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const web = useRef(null);
  const [url, setUrl] = useState(() => makeTarget(params.path));
  const [canGoBack, setCanGoBack] = useState(false);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");

  const pageTitle = String(first(params.title) || "Stashr website");
  const load = useCallback(() => {
    setError("");
    setLoading(true);
    web.current?.reload();
  }, []);

  useEffect(() => {
    setLoading(true);
    setProgress(0);
    setUrl(makeTarget(params.path));
    setCanGoBack(false);
    setError("");
  }, [params.path]);

  const back = useCallback(() => {
    if (canGoBack && web.current) {
      web.current.goBack();
      return true;
    }
    try {
      router.back();
    } catch {
      router.replace("/(tabs)/explore");
    }
    return true;
  }, [canGoBack]);

  useEffect(() => {
    if (Platform.OS !== "android") return undefined;
    const subscription = BackHandler.addEventListener("hardwareBackPress", back);
    return () => subscription.remove();
  }, [back]);

  const shouldStart = useCallback((request) => {
    const next = String(request?.url || "");
    if (next === "about:blank") return true;
    if (/^(tel:|mailto:|sms:|whatsapp:|intent:|market:)/i.test(next)) {
      Linking.openURL(next).catch(() => {});
      return false;
    }
    try {
      return new URL(next).protocol === "https:";
    } catch {
      return false;
    }
  }, []);

  const openWindow = useCallback((event) => {
    const target = String(event?.nativeEvent?.targetUrl || "");
    if (target.startsWith("https://")) {
      setError("");
      setLoading(true);
      setUrl(target);
    }
  }, []);

  const styles = useMemo(() => StyleSheet.create({
    root: { flex: 1, backgroundColor: theme.bg, paddingTop: insets.top, paddingBottom: insets.bottom },
    header: {
      minHeight: 58,
      paddingHorizontal: 12,
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.line,
      backgroundColor: theme.surfaceSolid,
    },
    action: {
      minWidth: 44,
      height: 40,
      paddingHorizontal: 10,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.line,
    },
    actionText: { color: theme.heading, fontFamily: theme.font.bodySemi, fontSize: 12 },
    heading: { color: theme.heading, fontFamily: theme.font.bodySemi, fontSize: 14 },
    subheading: { color: theme.textMuted, fontFamily: theme.font.body, fontSize: 11, marginTop: 2 },
    loading: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.bg, gap: 10 },
    loadingText: { color: theme.textMuted, fontFamily: theme.font.body, fontSize: 12 },
    error: { padding: 12, backgroundColor: theme.surface, borderBottomWidth: 1, borderBottomColor: theme.line },
    errorText: { color: theme.danger, fontFamily: theme.font.body, fontSize: 12 },
  }), [theme, insets.top, insets.bottom]);

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Go back" style={styles.action} onPress={back}>
          <Text style={styles.actionText}>Back</Text>
        </Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={styles.heading}>{pageTitle}</Text>
          <Text numberOfLines={1} style={styles.subheading}>Stashr website · in app</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Reload page" style={styles.action} onPress={load}>
          <Text style={styles.actionText}>Reload</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Open in browser" style={styles.action} onPress={() => Linking.openURL(url).catch(() => {})}>
          <Text style={styles.actionText}>Open</Text>
        </Pressable>
      </View>

      {loading && progress < 1 ? <View style={{ height: 3, width: `${Math.max(8, progress * 100)}%`, backgroundColor: theme.accent }} /> : null}
      {error ? (
        <View style={styles.error}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <WebView
        key={url}
        ref={web}
        source={{ uri: url }}
        style={{ flex: 1, backgroundColor: theme.bg }}
        originWhitelist={["https://*", "about:blank"]}
        javaScriptEnabled
        domStorageEnabled
        sharedCookiesEnabled
        thirdPartyCookiesEnabled
        cacheEnabled
        mixedContentMode="never"
        allowsBackForwardNavigationGestures
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        setSupportMultipleWindows={false}
        javaScriptCanOpenWindowsAutomatically={false}
        onShouldStartLoadWithRequest={shouldStart}
        onOpenWindow={openWindow}
        onNavigationStateChange={(state) => setCanGoBack(Boolean(state.canGoBack))}
        onLoadStart={() => { setLoading(true); setError(""); }}
        onLoadEnd={() => setLoading(false)}
        onError={(event) => {
          setLoading(false);
          setError(event?.nativeEvent?.description || "The website could not be loaded. Check your connection and try again.");
        }}
        onHttpError={(event) => {
          const status = Number(event?.nativeEvent?.statusCode || 0);
          if (status >= 500) setError(`The website server returned HTTP ${status}. Try again in a moment.`);
        }}
        onFileDownload={(event) => {
          const downloadUrl = event?.nativeEvent?.downloadUrl;
          if (downloadUrl && downloadUrl.startsWith("https://")) Linking.openURL(downloadUrl).catch(() => {});
        }}
        onLoadProgress={(e) => setProgress(e.nativeEvent.progress)}
        injectedJavaScriptBeforeContentLoaded={FIT_JS}
        androidLayerType="hardware"
        overScrollMode="never"
        setBuiltInZoomControls={false}
        textZoom={100}
        decelerationRate="normal"
        nestedScrollEnabled
      />
      {error ? (
        <Pressable onPress={load} style={{ padding: 12, alignItems: "center", backgroundColor: theme.surfaceSolid }}>
          <Text style={styles.actionText}>Try again</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
