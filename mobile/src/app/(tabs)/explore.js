import React, { useMemo, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useVault } from "../../lib/vault";
import { useTheme, alpha } from "../../lib/theme";
import Icon from "../../components/Icon";
import { Page, Heading, Group, Line, Empty } from "../../components/kit";

/* The tiles at the top: what is used most, one tap each (Photos and the generator left the bottom bar for here). */
const QUICK = ["/photos", "/generator", "/stashr-home", "/home", "/money", "/reminders", "/whatsapp", "/projects"];

/*
 * Native entries use a real Expo Router screen in this APK.
 * Web entries keep the exact website screens and open them inside the Android app
 * in the embedded website surface. Native entries continue to use native screens.
 */
const SECTIONS = [
  {
    title: "Vault",
    items: [
      { title: "Passwords", subtitle: "Your encrypted password vault, folders and favourites", icon: "vault", path: "/", native: true },
      { title: "Password health", subtitle: "Weak, reused, old and breached passwords", icon: "shieldCheck", path: "/health", native: true },
      { title: "Password generator", subtitle: "Random passwords and memorable passphrases", icon: "wand", path: "/generator", native: true },
      { title: "Security centre", subtitle: "Account and vault security tools", icon: "shield", path: "/security-center", native: false },
    ],
  },
  {
    title: "Workspace",
    items: [
      { title: "Photos", subtitle: "Your backed-up photos and videos", icon: "image", path: "/photos", native: true, feature: "photos" },
      { title: "Photo backup", subtitle: "Google accounts, folders and automatic backup", icon: "cloud", path: "/photo-backup", native: true, feature: "photos" },
      { title: "Albums and people", subtitle: "Browse albums and face groups on this phone", icon: "user", path: "/albums", native: true, feature: "photos" },
      { title: "Photo folders", subtitle: "Folders mirrored in Google Drive", icon: "grid", path: "/photo-folders", native: true, feature: "photos" },
      { title: "People", subtitle: "Photos grouped by face, on this phone only", icon: "user", path: "/people", native: true, feature: "photos" },
      { title: "Shared with me", subtitle: "Photo folders other people shared with you", icon: "folder", path: "/shared", native: true, feature: "photos" },
      { title: "Projects", subtitle: "Project notes, variables, repositories and deploys", icon: "folder", path: "/projects", native: true, feature: "projects" },
      { title: "Smart home", subtitle: "Devices, scenes, family phones and camera", icon: "home", path: "/home", native: true, feature: "smartHome" },
      { title: "Stashr Home", subtitle: "Live command centre and assistant", icon: "sparkle", path: "/stashr-home", native: true, feature: "smartHome" },
      { title: "Places by phone", subtitle: "Family location and place history", icon: "globe", path: "/places", native: false, feature: "smartHome" },
      { title: "WhatsApp sender", subtitle: "Queues, sheets, tablet delivery and message logs", icon: "mail", path: "/whatsapp", native: true, feature: "smartHome" },
      { title: "Money and bank SMS", subtitle: "Read permitted bank SMS on this Android device and sync payments", icon: "note", path: "/money", native: true, feature: "money" },
      { title: "Reminders", subtitle: "Reminders and tasks on WhatsApp, every reminder Stashr sends and the live queue", icon: "clock", path: "/reminders", native: false, feature: "money" },
      { title: "Bills", subtitle: "Recurring bills, due dates and payment tracking", icon: "clock", path: "/bills", native: false, feature: "money" },
      { title: "SMS sender console", subtitle: "Manage campaign sheets, limits, sending phones and delivery logs", icon: "mail", path: "/sms", native: false, feature: "smartHome" },
      { title: "LinkedIn job auto-apply", subtitle: "Job search and application workflow", icon: "user", path: "/linkedin", native: true, feature: "smartHome" },
      { title: "Company-site jobs", subtitle: "Apply through employer career sites", icon: "globe", path: "/linkedin/company-sites", native: false, feature: "smartHome" },
      { title: "Visual form lab", subtitle: "Test form detection and application status", icon: "scan", path: "/job-agent-test", native: false, feature: "smartHome" },
    ],
  },
  {
    title: "Products",
    items: [
      { title: "ShineOne Estate Manager", subtitle: "Manage website photos, videos and sector progress", icon: "image", path: "/media", native: true, adminOnly: true },
      { title: "ShineOne Leads", subtitle: "Lead CRM and follow-up management", icon: "user", path: "/shine/crm", native: false, adminOnly: true },
      { title: "ShineOne IDs", subtitle: "Browse public identity documents", icon: "folder", path: "/shine/ids", native: false, adminOnly: true },
      { title: "Leads app users", subtitle: "Manage users of the Leads app", icon: "user", path: "/shine/leads-app-users", native: false, adminOnly: true },
      { title: "Deal Radar", subtitle: "Property deal analysis and scoring", icon: "grid", path: "/deal-model", native: false, adminOnly: true },
      { title: "ggnHome Admin", subtitle: "Manage the ggnHome property platform", icon: "home", path: "/ggnhome-admin", native: false, feature: "smartHome" },
    ],
  },
  {
    title: "Infrastructure",
    items: [
      { title: "Servers", subtitle: "Render services, status and deploy actions", icon: "globe", path: "/servers", native: true, adminOnly: true },
      { title: "Control centre", subtitle: "All hosted services and operations dashboard", icon: "grid", path: "/render", native: false, feature: "servers" },
      { title: "Service usage", subtitle: "Provider quotas, usage and limit forecasts", icon: "pulse", path: "/services", native: true, feature: "services" },
      { title: "Service map", subtitle: "How projects and hosted services connect", icon: "grid", path: "/services/map", native: false, feature: "services" },
      { title: "Monitoring and incidents", subtitle: "Health checks and open service incidents", icon: "pulse", path: "/monitoring", native: true, feature: "cron" },
      { title: "Cron and alerts", subtitle: "Scheduled jobs and alert rules", icon: "clock", path: "/cron", native: false, feature: "cron" },
      { title: "Project servers", subtitle: "Servers connected to each project", icon: "globe", path: "/project-servers", native: false, feature: "projects" },
      { title: "GitHub", subtitle: "Connected GitHub accounts and repositories", icon: "folder", path: "/github", native: true },
      { title: "Groq pool", subtitle: "API keys, service allocation and usage", icon: "grid", path: "/groq", native: false, adminOnly: true },
    ],
  },
  {
    title: "Admin",
    items: [
      { title: "Admin panel", subtitle: "Users and feature access controls", icon: "user", path: "/admin", native: true, adminOnly: true, panelFeature: true },
      { title: "Server URLs", subtitle: "Backend addresses and environment sync", icon: "globe", path: "/server-urls", native: true, adminOnly: true },
      { title: "Server manager", subtitle: "Service management and server operations", icon: "settings", path: "/server-manager", native: false, adminOnly: true },
      { title: "App updates", subtitle: "Manage app versions and device rollout", icon: "download", path: "/app-updates", native: true, adminOnly: true },
      { title: "Security scans", subtitle: "Run and inspect security audits", icon: "shieldCheck", path: "/security", native: false, adminOnly: true },
    ],
  },
  {
    title: "Account and utilities",
    items: [
      { title: "Settings", subtitle: "Profile, security, autofill, appearance and data", icon: "settings", path: "/settings", native: true },
      { title: "Apps and devices", subtitle: "Install or update Stashr Hub, TV, Location and other apps", icon: "phone", path: "/apps", native: true },
      { title: "Phone setup", subtitle: "Android permissions and device recommendations", icon: "phone", path: "/phone-setup", native: true },
    ],
  },
];

export default function Explore() {
  const { profile } = useVault();
  const features = profile?.features || {};
  const isAdmin = Boolean(profile?.isAdmin);

  const sections = useMemo(() => SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter((item) => {
      if (item.adminOnly && !isAdmin) return false;
      if (item.feature && features[item.feature] === false) return false;
      if (item.panelFeature && !features.adminPanel) return false;
      return true;
    }),
  })).filter((section) => section.items.length), [features, isAdmin]);

  const { theme } = useTheme();
  const [q, setQ] = useState("");
  const open = (item) => {
    if (item.native) {
      router.push(item.path);
      return;
    }
    router.push({ pathname: "/website", params: { path: item.path, title: item.title } });
  };
  const all = sections.flatMap((s) => s.items);
  const quick = QUICK.map((p) => all.find((i) => i.path === p)).filter(Boolean);
  const term = q.trim().toLowerCase();
  const found = term ? all.filter((i) => `${i.title} ${i.subtitle}`.toLowerCase().includes(term)) : null;
  const short = { "/photos": "Photos", "/generator": "Generator", "/stashr-home": "Stashr Home", "/home": "Smart home", "/money": "Money", "/reminders": "Reminders", "/whatsapp": "WhatsApp", "/projects": "Projects" };

  return (
    <Page title="Explore" subtitle="Everything in Stashr, in one place." back={false} bottom={110}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, height: 46, borderRadius: 14, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surfaceSolid }}>
        <Icon name="search" size={18} color={theme.textMuted} />
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder="Find a feature"
          placeholderTextColor={theme.textFaint}
          autoCapitalize="none"
          autoCorrect={false}
          style={{ flex: 1, color: theme.heading, fontFamily: theme.font.body, fontSize: 15, paddingVertical: 0 }}
        />
        {q ? <Pressable onPress={() => setQ("")} hitSlop={10}><Icon name="close" size={16} color={theme.textMuted} /></Pressable> : null}
      </View>

      {found ? (
        found.length ? (
          <Group>{found.map((item) => <Line key={item.path} title={item.title} subtitle={item.subtitle} icon={item.icon} onPress={() => open(item)} />)}</Group>
        ) : <Empty title="Nothing found">Try another word.</Empty>
      ) : (
        <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 10 }}>
            {quick.map((item) => (
              <Pressable
                key={item.path}
                onPress={() => open(item)}
                android_ripple={{ color: alpha(theme.accent, 0.12) }}
                style={({ pressed }) => ({ width: "22.8%", alignItems: "center", gap: 8, paddingVertical: 14, borderRadius: 16, borderWidth: 1, borderColor: theme.line, backgroundColor: pressed ? alpha(theme.accent, 0.08) : theme.surfaceSolid })}
              >
                <View style={{ width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: alpha(theme.accent, 0.14) }}>
                  <Icon name={item.icon} size={20} color={theme.accent} />
                </View>
                <Text numberOfLines={1} style={{ color: theme.heading, fontFamily: theme.font.bodyMedium, fontSize: 12 }}>{short[item.path] || item.title}</Text>
              </Pressable>
            ))}
          </View>
          {sections.map((section) => (
            <React.Fragment key={section.title}>
              <Heading>{section.title}</Heading>
              <Group>
                {section.items.map((item) => <Line key={item.path} title={item.title} subtitle={item.subtitle} icon={item.icon} onPress={() => open(item)} />)}
              </Group>
            </React.Fragment>
          ))}
        </>
      )}
    </Page>
  );
}
