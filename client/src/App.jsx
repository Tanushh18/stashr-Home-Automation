import React, { Suspense, lazy, useEffect } from "react";
import FriendJobs, { FriendInstall } from "./Pages/FriendJobs/FriendJobs";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { ToastContainer } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import "./App.css";

import Home from "./Pages/Home/Home";
import Dashboard from "./Pages/Dashboard/Dashboard";
import Login from "./Pages/Login/Login";
import Vault from "./Pages/Passwords/Passwords";
import Projects from "./Pages/Projects/Projects";
import ProjectDetail from "./Pages/Projects/ProjectDetail";
import ProjectForm from "./Pages/Projects/ProjectForm";
import ProjectDeploy from "./Pages/Projects/ProjectDeploy";
import Settings from "./Pages/Settings/Settings";
import Servers from "./Pages/Servers/Servers";
import Security from "./Pages/Security/Security";
// Loaded on demand: operations screens are large and only needed on their routes.
const PhotoImport = lazy(() => import("./Pages/PhotoCloud/PhotoImport"));
const SharedFolder = lazy(() => import("./Pages/PhotoCloud/SharedFolder"));
const Media = lazy(() => import("./Pages/Media/Media"));
const ShineCrm = lazy(() => import("./Pages/ShineCrm/ShineCrm"));
const LeadsAppUsers = lazy(() => import("./Pages/ShineCrm/LeadsAppUsers"));
const ServerManager = lazy(() => import("./Pages/ServerManager/ServerManager"));
const Admin = lazy(() => import("./Pages/Admin/Admin"));
const AppUpdates = lazy(() => import("./Pages/AppUpdates/AppUpdates"));
const Services = lazy(() => import("./Pages/Services/Services"));
const ServiceMap = lazy(() => import("./Pages/Services/ServiceMap"));
const Cron = lazy(() => import("./Pages/Cron/Cron"));
const SmartHome = lazy(() => import("./Pages/SmartHome/SmartHome"));
const ChatPage = lazy(() => import("./Pages/Chat/ChatPage"));
const DealModel = lazy(() => import("./Pages/DealModel/DealModel"));
const AIInfra = lazy(() => import("./Pages/AIInfra/AIInfra"));
const GroqPool = lazy(() => import("./Pages/GroqPool/GroqPool"));
const ProjectServers = lazy(() => import("./Pages/ProjectServers/ProjectServers"));
const PlacesPage = lazy(() => import("./Pages/SmartHome/PlacesPage"));
const WhatsAppSender = lazy(() => import("./Pages/WhatsApp/WhatsAppSender"));
const SmsSender = lazy(() => import("./Pages/Sms/SmsSender"));
const LinkedInApply = lazy(() => import("./Pages/LinkedIn/LinkedInApply"));
const AppliedCompanies = lazy(() => import("./Pages/LinkedIn/AppliedCompanies"));
const LeadsApp = lazy(() => import("./Pages/LeadsApp/LeadsApp"));
const GgnAdmin = lazy(() => import("./Pages/GgnAdmin/GgnAdmin"));
const Bills = lazy(() => import("./Pages/Bills/Bills"));
const Reminders = lazy(() => import("./Pages/Reminders/Reminders"));
const Vehicles = lazy(() => import("./Pages/Vehicles/Vehicles"));
const Money = lazy(() => import("./Pages/Money/Money"));
const Forgot = lazy(() => import("./Pages/Forgot/Forgot"));
const RenderDashboard = lazy(() => import("./Pages/Render/RenderDashboard"));
const SecurityCenter = lazy(() => import("./Pages/SecurityCenter/SecurityCenter"));
const Generator = lazy(() => import("./Pages/Generator/Generator"));
import Privacy from "./Pages/Privacy/Privacy";
import Apps from "./Pages/Apps/Apps";
import Logout from "./Pages/Logout/Logout";
import PhotoCloud from "./Pages/PhotoCloud/PhotoCloud";
import PhotoShare from "./Pages/PhotoCloud/PhotoShare";
import Navbar from "./Components/Navbar/Navbar";
import InstallPrompt from "./Components/InstallPrompt/InstallPrompt";
import CommandPalette from "./Components/CommandPalette/CommandPalette";
import SkyFx from "./Components/SkyFx/SkyFx";
import JungleScene from "./Components/Jungle/JungleScene";
import InfraTabs from "./Components/InfraTabs/InfraTabs";
import BillBanner from "./Components/BillBanner/BillBanner";
import NetBar from "./Components/NetBar/NetBar";
import Splash from "./Components/Splash/Splash";
import BottomNav from "./Components/BottomNav/BottomNav";
import Sidebar from "./Components/AppShell/Sidebar";
import { useVault } from "./state/vault";
import PageEnvironment from "./three/PageEnvironment";
import { isMobileDevice } from "./three/immersive";
import CursorHalo from "./Components/CursorHalo/CursorHalo";

const WAKING = { title: "Waking the server…", body: "Your sign-in is saved. Free servers sleep when idle and can take up to a minute to start." };

function RequireVault({ children }) {
  const { status, waking } = useVault();
  const location = useLocation();
  if (status === "checking") return <Splash {...(waking ? WAKING : {})} />;
  if (status === "signedOut") return <Navigate to="/signin" replace state={{ from: location.pathname }} />;
  return children;
}

function RequireFeature({ feature, children }) {
  const { profile } = useVault();
  return profile?.features?.[feature] ? children : <Navigate to="/passwords" replace />;
}

function RequireAdmin({ children }) {
  const { profile } = useVault();
  return profile?.isAdmin ? children : <Navigate to="/passwords" replace />;
}

function GuestOnly({ children }) {
  const { status, waking } = useVault();
  if (status === "checking") return <Splash {...(waking ? WAKING : {})} />;
  if (status === "ready") return <Navigate to="/passwords" replace />;
  return children;
}

/* The marketing page is for visitors; signed-in people land on their overview. */
function HomeOrDashboard() {
  const { status } = useVault();
  if (status === "ready" || status === "locked") return <Navigate to="/dashboard" replace />;
  return <Home />;
}

function ScrollToTop() {
  const { pathname, search, hash } = useLocation();
  useEffect(() => {
    if (!hash) {
      window.scrollTo(0, 0);
      return undefined;
    }

    // Index links can target sections that mount after data loads. Keep watching
    // the app tree until the requested anchor exists, then scroll exactly once.
    let observer = null;
    let timeout = null;
    let frame = 0;
    let settled = false;
    const targetId = decodeURIComponent(hash.slice(1));
    const scrollWhenReady = () => {
      if (settled) return Boolean(document.getElementById(targetId));
      const target = document.getElementById(targetId);
      if (!target) return false;
      // Some destination cards live inside a collapsed Details group (e.g. the
      // Overview breakdown). Open every collapsed ancestor before scrolling.
      let ancestor = target.tagName === "DETAILS" ? target : target.parentElement;
      while (ancestor) {
        if (ancestor.tagName === "DETAILS") ancestor.open = true;
        ancestor = ancestor.parentElement;
      }
      settled = true;
      target.scrollIntoView({ block: "start", behavior: "auto" });
      observer?.disconnect();
      if (timeout) window.clearTimeout(timeout);
      if (frame) window.cancelAnimationFrame(frame);
      return true;
    };

    if (!scrollWhenReady() && typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(scrollWhenReady);
      observer.observe(document.getElementById("root") || document.body, { childList: true, subtree: true });
      timeout = window.setTimeout(() => observer?.disconnect(), 120000);
      frame = window.requestAnimationFrame(scrollWhenReady);
    }

    return () => {
      observer?.disconnect();
      if (timeout) window.clearTimeout(timeout);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [pathname, search, hash]);
  // Photos keeps its pre-redesign look: styles/system.css skips body.route-photos.
  useEffect(() => {
    document.body.classList.toggle("route-photos", pathname.startsWith("/photos") || pathname.startsWith("/share/photos"));
  }, [pathname]);
  return null;
}

function usePointerSpotlight() {
  useEffect(() => {
    const onMove = (e) => {
      const card = e.target.closest && e.target.closest(".card--hover");
      if (!card) return;
      const rect = card.getBoundingClientRect();
      card.style.setProperty("--px", `${e.clientX - rect.left}px`);
      card.style.setProperty("--py", `${e.clientY - rect.top}px`);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, []);
}

export default function App() {
  usePointerSpotlight();
  // Stashr Chat is a focused, app-like experience on both its web route and installable route:
  // no Stashr marketing header, login/signup navbar, sidebar, scenes, or bottom navigation around it.
  if (typeof window !== "undefined" && (window.location.pathname === "/chat" || window.location.pathname.startsWith("/chat-app"))) {
    return (
      <BrowserRouter>
        <Routes>
          <Route path="/chat" element={<Suspense fallback={<Splash />}><ChatPage standalone /></Suspense>} />
          <Route path="/chat-app/*" element={<Suspense fallback={<Splash />}><ChatPage standalone /></Suspense>} />
        </Routes>
      </BrowserRouter>
    );
  }
  // The friend's jobs page and app download: their own login, none of the vault's pages or notices around them.
  if (typeof window !== "undefined" && /^\/(jobs\/apply|hub\/friends\/install)\/?$/.test(window.location.pathname)) {
    const Page = window.location.pathname.startsWith("/jobs") ? FriendJobs : FriendInstall;
    return <Page />;
  }
  if (typeof window !== "undefined" && window.location.pathname.startsWith("/leads-app")) {
    return (
      <BrowserRouter>
        <Routes><Route path="/leads-app/*" element={<Suspense fallback={<Splash />}><LeadsApp /></Suspense>} /></Routes>
      </BrowserRouter>
    );
  }
  return (
    <div className="App">
      <BrowserRouter>
        <a className="skip-link" href="#main">Skip to content</a>
        <ScrollToTop />
        <BillBanner />
        <NetBar />
        <CommandPalette />
        <PageEnvironment />
        {!isMobileDevice() && <JungleScene />}
        {!isMobileDevice() && <SkyFx />}
        <Navbar />
        <Sidebar />
        <ToastContainer position="top-right" autoClose={3500} newestOnTop closeOnClick pauseOnHover draggable theme="colored" />
        <div id="main" tabIndex={-1} className="app-main">
        <Routes>
          <Route path="/" element={<HomeOrDashboard />} />
          <Route path="/dashboard" element={<RequireVault><Dashboard /></RequireVault>} />
          <Route path="/index" element={<Navigate to="/dashboard#dashboard-all-functions" replace />} />
          <Route path="/signin" element={<GuestOnly><Login /></GuestOnly>} />
          <Route path="/forgot-password" element={<GuestOnly><Suspense fallback={<Splash />}><Forgot /></Suspense></GuestOnly>} />
          <Route path="/signup" element={<Navigate to="/signin" replace />} />
          <Route path="/passwords" element={<RequireVault><Vault /></RequireVault>} />
          <Route path="/photos" element={<RequireVault><RequireFeature feature="photos"><PhotoCloud /></RequireFeature></RequireVault>} />
          <Route path="/photos/import" element={<RequireVault><RequireFeature feature="photoImport"><Suspense fallback={<Splash />}><PhotoImport /></Suspense></RequireFeature></RequireVault>} />
          <Route path="/photos/shared/:id" element={<RequireVault><RequireFeature feature="photos"><Suspense fallback={<Splash />}><SharedFolder /></Suspense></RequireFeature></RequireVault>} />
          <Route path="/admin" element={<RequireVault><RequireFeature feature="adminPanel"><Suspense fallback={<Splash />}><Admin /></Suspense></RequireFeature></RequireVault>} />
          <Route path="/share/photos/:token" element={<PhotoShare />} />
          <Route path="/projects" element={<RequireVault><Projects /></RequireVault>} />
          <Route path="/projects/new" element={<RequireVault><ProjectForm /></RequireVault>} />
          <Route path="/projects/deploy" element={<RequireVault><ProjectDeploy /></RequireVault>} />
          <Route path="/projects/:id" element={<RequireVault><ProjectDetail /></RequireVault>} />
          <Route path="/projects/:id/edit" element={<RequireVault><ProjectForm /></RequireVault>} />
          <Route path="/settings" element={<RequireVault><Settings /></RequireVault>} />
          <Route path="/generator" element={<RequireVault><Suspense fallback={<Splash />}><Generator /></Suspense></RequireVault>} />
          <Route path="/money" element={<RequireVault><Suspense fallback={<Splash />}><Money /></Suspense></RequireVault>} />
          <Route path="/reminders" element={<RequireVault><Suspense fallback={<Splash />}><Reminders /></Suspense></RequireVault>} />
          <Route path="/tablet-queue" element={<RequireVault><Navigate to="/dashboard#dashboard-live-tablet-queue" replace /></RequireVault>} />
          <Route path="/bills" element={<RequireVault><Suspense fallback={<Splash />}><Bills /></Suspense></RequireVault>} />
          <Route path="/vehicles" element={<RequireVault><Suspense fallback={<Splash />}><Vehicles /></Suspense></RequireVault>} />
          <Route path="/devices/tv" element={<RequireVault><Suspense fallback={<Splash />}><SmartHome /></Suspense></RequireVault>} />
          <Route path="/devices/phones" element={<RequireVault><Suspense fallback={<Splash />}><PlacesPage /></Suspense></RequireVault>} />
          <Route path="/smart-home" element={<Navigate to="/devices/tv" replace />} />
          <Route path="/places" element={<Navigate to="/devices/phones" replace />} />
          <Route path="/whatsapp" element={<RequireVault><Suspense fallback={<Splash />}><WhatsAppSender /></Suspense></RequireVault>} />
          <Route path="/ggnhome-admin" element={<RequireVault><Suspense fallback={<Splash />}><GgnAdmin /></Suspense></RequireVault>} />
          <Route path="/sms" element={<RequireVault><Suspense fallback={<Splash />}><SmsSender /></Suspense></RequireVault>} />
          <Route path="/ai" element={<RequireVault><Suspense fallback={<Splash />}><AIInfra /></Suspense></RequireVault>} />
          <Route path="/groq" element={<RequireVault><RequireAdmin><Suspense fallback={<Splash />}><GroqPool /></Suspense></RequireAdmin></RequireVault>} />
          <Route path="/deal-model/groq" element={<Navigate to="/groq" replace />} />
          <Route path="/deal-model" element={<RequireVault><RequireAdmin><Suspense fallback={<Splash />}><DealModel /></Suspense></RequireAdmin></RequireVault>} />
          <Route path="/project-servers" element={<RequireVault><Suspense fallback={<Splash />}><ProjectServers /></Suspense></RequireVault>} />
          <Route path="/chat" element={<Suspense fallback={<Splash />}><ChatPage /></Suspense>} />{/* open: no sign-in needed (guest chat) */}
          <Route path="/jarvis" element={<Navigate to="/smart-home" replace />} />
          <Route path="/linkedin" element={<RequireVault><Suspense fallback={<Splash />}><LinkedInApply /></Suspense></RequireVault>} />
          <Route path="/linkedin/companies" element={<RequireVault><Suspense fallback={<Splash />}><AppliedCompanies /></Suspense></RequireVault>} />
          <Route path="/linkedin/company-sites" element={<Navigate to="/linkedin" replace />} />
          <Route path="/job-agent-test" element={<Navigate to="/linkedin" replace />} />
          <Route path="/security-center" element={<RequireVault><Suspense fallback={<Splash />}><SecurityCenter /></Suspense></RequireVault>} />
          <Route path="/app-updates" element={<RequireVault><RequireAdmin><Suspense fallback={<Splash />}><AppUpdates /></Suspense></RequireAdmin></RequireVault>} />
          <Route path="/servers" element={<RequireVault><RequireAdmin><Servers /></RequireAdmin></RequireVault>} />
          <Route path="/server-manager" element={<RequireVault><RequireAdmin><Suspense fallback={<Splash />}><ServerManager /></Suspense></RequireAdmin></RequireVault>} />
          <Route path="/media" element={<RequireVault><RequireAdmin><Suspense fallback={<Splash />}><Media /></Suspense></RequireAdmin></RequireVault>} />
          <Route path="/shine/crm" element={<RequireVault><RequireAdmin><Suspense fallback={<Splash />}><ShineCrm /></Suspense></RequireAdmin></RequireVault>} />
          <Route path="/shine/leads-app-users" element={<RequireVault><RequireAdmin><Suspense fallback={<Splash />}><LeadsAppUsers /></Suspense></RequireAdmin></RequireVault>} />
          <Route path="/shine/ids" element={<RequireVault><RequireAdmin><Suspense fallback={<Splash />}><ShineCrm /></Suspense></RequireAdmin></RequireVault>} />
          <Route path="/security" element={<RequireVault><RequireAdmin><Security /></RequireAdmin></RequireVault>} />
          <Route element={<RequireVault><InfraTabs /></RequireVault>}>
            <Route path="/services/map" element={<Suspense fallback={<Splash />}><ServiceMap /></Suspense>} />
            <Route path="/services" element={<Suspense fallback={<Splash />}><Services /></Suspense>} />
            <Route path="/cron" element={<Suspense fallback={<Splash />}><Cron /></Suspense>} />
            <Route path="/render" element={<Suspense fallback={<Splash />}><RenderDashboard /></Suspense>} />
          </Route>
          <Route path="/apps" element={<Apps />} />
          <Route path="/privacy" element={<Privacy />} />
          <Route path="/logout" element={<Logout />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </div>
        <InstallPrompt />
        <CursorHalo />
        <BottomNav />
      </BrowserRouter>
    </div>
  );
}
