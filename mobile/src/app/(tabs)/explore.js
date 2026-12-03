import React, { useMemo } from "react";
import { Linking } from "react-native";
import { router } from "expo-router";
import { useVault } from "../../lib/vault";
import { Page, Heading, Group, Line, Note, Status } from "../../components/kit";
import { useToast } from "../../components/Toast";

const WEBSITE = "https://password-website.onrender.com";

/*
 * Native entries use a real Expo Router screen in this APK.
 * Website entries are features that currently exist only in the web client;
 * they open the matching website route instead of pretending to be native.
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
      { title: "Shared with me", subtitle: "Photo folders other people shared with you", icon: "folder", path: "/shared", native: true, feature: "photos" },
      { title: "Projects", subtitle: "Project notes, variables, repositories and deploys", icon: "folder", path: "/projects", native: true, feature: "projects" },
      { title: "Smart home", subtitle: "Devices, scenes, family phones and camera", icon: "home", path: "/home", native: true, feature: "smartHome" },
      { title: "Stashr Home", subtitle: "Live command centre and assistant", icon: "sparkle", path: "/stashr-home", native: true, feature: "smartHome" },
      { title: "Places by phone", subtitle: "Family location and place history", icon: "globe", path: "/places", native: false, feature: "smartHome" },
      { title: "WhatsApp sender", subtitle: "Queues, sheets, tablet delivery and message logs", icon: "mail", path: "/whatsapp", native: true, feature: "smartHome" },
      { title: "Money and bank SMS", subtitle: "Read permitted bank SMS on this Android device and sync payments", icon: "note", path: "/money", native: true, feature: "money" },
      { title: "Bills", subtitle: "Recurring bills, due dates and payment tracking", icon: "clock", path: "/bills", native: false, feature: "money" },
      { title: "SMS sender console", subtitle: "Manage campaign sheets, limits, sending phones and delivery logs", icon: "mail", path: "/sms", native: false, feature: "smartHome" },
      { title: "LinkedIn job auto-apply", subtitle: "Job search and application workflow", icon: "user", path: "/linkedin", native: false, feature: "smartHome" },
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
  const toast = useToast();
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

  const open = async (item) => {
    if (item.native) {
      router.push(item.path);
      return;
    }
    try {
      await Linking.openURL(`${WEBSITE}${item.path}`);
    } catch (error) {
      toast(error?.message || "Could not open the website page.", "error");
    }
  };

  return (
    <Page
      title="Explore"
      subtitle="Stashr features, arranged like the website. Native screens open in this app; remaining website screens open in your browser."
      back={false}
      bottom={44}
    >
      <Note tone="mute">
        Website pages may ask you to sign in again in your browser. Bank SMS reading is available only through the Android Money screen with the required Android permissions.
      </Note>
      {sections.map((section) => (
        <React.Fragment key={section.title}>
          <Heading>{section.title}</Heading>
          <Group>
            {section.items.map((item) => (
              <Line
                key={item.path}
                title={item.title}
                subtitle={item.subtitle}
                icon={item.icon}
                right={<Status text={item.native ? "In app" : "Website"} tone={item.native ? "ok" : "warn"} />}
                onPress={() => open(item)}
              />
            ))}
          </Group>
        </React.Fragment>
      ))}
    </Page>
  );
}
