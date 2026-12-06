import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, BackHandler, Linking, SafeAreaView, StatusBar, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import * as Contacts from "expo-contacts";
import * as SecureStore from "expo-secure-store";

const WEB_URL = "https://stashr.tanush.qd.je/leads-app";
const API_URL = "https://api.130-210-11-74.sslip.io";
const SESSION_KEY = "shineone_leads_session";
const leadWord = /\bleads?\b/i;
const cleanName = (s) => String(s || "").replace(/[\s\-–—_:|,.]*[([]?\s*\bleads?\b\s*[)\]]?[\s\-–—_:|,.]*/gi, " ").replace(/\s+/g, " ").trim();
const normalize = (s) => String(s || "").replace(/[^\d+]/g, "").trim();

export default function App() {
  const web = useRef(null);
  const [ready, setReady] = useState(false);
  const [canGoBack, setCanGoBack] = useState(false);
  const [notice, setNotice] = useState("");
  const syncing = useRef(false);

  const sendContactsToWeb = useCallback(async () => {
    const permission = await Contacts.requestPermissionsAsync();
    if (permission.status !== "granted") { setNotice("Contacts permission is needed to sync phone contacts."); return; }
    const { data } = await Contacts.getContactsAsync({ fields: [Contacts.Fields.Name, Contacts.Fields.PhoneNumbers, Contacts.Fields.Emails], pageSize: 3000 });
    const contacts = data.filter(c => (c.phoneNumbers || []).length).map(c => ({
      name: c.name || [c.firstName, c.lastName].filter(Boolean).join(" "),
      phones: (c.phoneNumbers || []).map(p => p.number).filter(Boolean),
      email: (c.emails || [])[0]?.email || ""
    }));
    web.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent("leads-native-contacts",{detail:${JSON.stringify(contacts)}})); true;`);
    setNotice(`${contacts.length} phone contacts ready. Upload the Lead contacts in the app.`);
  }, []);

  const syncInBackground = useCallback(async () => {
    if (syncing.current) return;
    syncing.current = true;
    try {
      const permission = await Contacts.getPermissionsAsync();
      if (permission.status !== "granted") return;
      let session = JSON.parse((await SecureStore.getItemAsync(SESSION_KEY)) || "null");
      if (!session?.refreshToken) return;
      const response = await fetch(API_URL + "/leads-app/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refreshToken: session.refreshToken }) });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) await SecureStore.deleteItemAsync(SESSION_KEY);
        return;
      }
      session = await response.json();
      await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session));
      web.current?.injectJavaScript(`localStorage.setItem('leadsapp.session',${JSON.stringify(JSON.stringify(session))}); true;`);
      const { data } = await Contacts.getContactsAsync({ fields: [Contacts.Fields.Name, Contacts.Fields.PhoneNumbers, Contacts.Fields.Emails], pageSize: 3000 });
      const seen = new Set();
      const contacts = [];
      for (const c of data) {
        if (!leadWord.test(c.name || "")) continue;
        const phones = [...new Set((c.phoneNumbers || []).map(p => normalize(p.number)).filter(Boolean))].slice(0, 5);
        if (!phones.length || phones.some(p => seen.has(p))) continue;
        phones.forEach(p => seen.add(p));
        contacts.push({ name: cleanName(c.name), phones, email: (c.emails || [])[0]?.email || "" });
      }
      if (contacts.length) await fetch(API_URL + "/leads-app/contacts/sync", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.accessToken },
        body: JSON.stringify({ contacts })
      });
    } catch (_) { /* retry quietly on next foreground */ }
    finally { syncing.current = false; }
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener("change", next => { if (next === "active") syncInBackground(); });
    syncInBackground();
    return () => sub.remove();
  }, [syncInBackground]);

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (canGoBack && web.current) { web.current.goBack(); return true; }
      return false;
    });
    return () => sub.remove();
  }, [canGoBack]);

  const onMessage = async event => {
    try {
      const m = JSON.parse(event.nativeEvent.data || "{}");
      if (m.type === "REQUEST_NATIVE_CONTACTS") await sendContactsToWeb();
      if (m.type === "LEADS_SESSION") {
        if (m.session) { await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(m.session)); syncInBackground(); }
        else await SecureStore.deleteItemAsync(SESSION_KEY);
      }
    } catch (_) { setNotice("Could not complete the contacts action."); }
  };

  return <SafeAreaView style={styles.root}>
    <StatusBar barStyle="light-content" backgroundColor="#08121a" />
    <WebView ref={web} source={{ uri: WEB_URL }} originWhitelist={["https://*"]} javaScriptEnabled domStorageEnabled
      sharedCookiesEnabled={false} thirdPartyCookiesEnabled={false} setSupportMultipleWindows={false} pullToRefreshEnabled
      onMessage={onMessage} onNavigationStateChange={s => setCanGoBack(s.canGoBack)}
      onLoadEnd={() => { setReady(true); syncInBackground(); }}
      onShouldStartLoadWithRequest={r => {
        if (r.url.startsWith("https://stashr.tanush.qd.je/") || r.url.startsWith(API_URL)) return true;
        if (/^(tel:|https:\/\/wa\.me\/|https:\/\/api\.whatsapp\.com\/)/i.test(r.url)) { Linking.openURL(r.url).catch(() => {}); return false; }
        return false;
      }}
      injectedJavaScriptBeforeContentLoaded={`
        (function(){
          function push(){try{var s=localStorage.getItem('leadsapp.session');window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:'LEADS_SESSION',session:s?JSON.parse(s):null}));}catch(e){}}
          var set=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){set.apply(this,arguments);if(k==='leadsapp.session')push();};
          var remove=Storage.prototype.removeItem;Storage.prototype.removeItem=function(k){remove.apply(this,arguments);if(k==='leadsapp.session')push();};
          document.addEventListener('DOMContentLoaded',push);setTimeout(push,1000);
        })(); true;
      `}
      style={styles.web} />
    {!ready && <View style={styles.loading}><ActivityIndicator color="#39c6b7" size="large" /><Text style={styles.loadingText}>Opening ShineOne Leads…</Text></View>}
    {!!notice && <Text onPress={() => setNotice("")} style={styles.notice}>{notice}  ×</Text>}
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#08121a" }, web: { flex: 1, backgroundColor: "#08121a" },
  loading: { ...StyleSheet.absoluteFillObject, backgroundColor: "#08121a", alignItems: "center", justifyContent: "center", gap: 12 },
  loadingText: { color: "#d9e8e7", fontSize: 15, fontWeight: "600" },
  notice: { color: "#08121a", backgroundColor: "#7fe2d2", padding: 10, textAlign: "center", fontSize: 12 }
});
