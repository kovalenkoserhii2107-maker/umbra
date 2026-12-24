import { lazy, Suspense, useEffect, useState } from "react";
import { RequireAccount } from "./components/RequireAccount";
import { Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { Safe, ScreenFailed } from "./components/Safe";
import { Layout } from "./components";
import { isTv } from "./lib/tvMode";
import { HomePage } from "./pages/Home";
import { FeedPage } from "./pages/Feed";

// The TV app has screens of its own (src/tv); start loading immediately in TV mode.
const tvAppPromise = isTv ? import("./tv/TvApp") : null;
const TvApp = lazy(() => tvAppPromise ?? import("./tv/TvApp"));
const GamesPage = lazy(() =>
  import("./pages/Games").then((m) => ({ default: m.GamesPage })),
);
const GamePage = lazy(() =>
  import("./pages/Games").then((m) => ({ default: m.GamePage })),
);
const GameSearchPage = lazy(() =>
  import("./pages/GameSection").then((m) => ({ default: m.GameSearchPage })),
);
const GamePlatformsPage = lazy(() =>
  import("./pages/GameSection").then((m) => ({ default: m.GamePlatformsPage })),
);
const GamePlatformPage = lazy(() =>
  import("./pages/GameSection").then((m) => ({ default: m.GamePlatformPage })),
);
const StudioPage = lazy(() =>
  import("./pages/GameSection").then((m) => ({ default: m.StudioPage })),
);
const GameFindPage = lazy(() =>
  import("./pages/GameSection").then((m) => ({ default: m.GameFindPage })),
);
const GameLibraryPage = lazy(() =>
  import("./pages/GameSection").then((m) => ({ default: m.GameLibraryPage })),
);
const GuidePage = lazy(() =>
  import("./pages/Guide").then((m) => ({ default: m.GuidePage })),
);
const GuideListPage = lazy(() =>
  import("./pages/Guide").then((m) => ({ default: m.GuideListPage })),
);
const LibraryPage = lazy(() =>
  import("./pages/Library").then((m) => ({ default: m.LibraryPage })),
);
const LoginPage = lazy(() =>
  import("./pages/Login").then((m) => ({ default: m.LoginPage })),
);
const PersonPage = lazy(() =>
  import("./pages/Person").then((m) => ({ default: m.PersonPage })),
);
const PlatformPage = lazy(() =>
  import("./pages/Platforms").then((m) => ({ default: m.PlatformPage })),
);
const PlatformsPage = lazy(() =>
  import("./pages/Platforms").then((m) => ({ default: m.PlatformsPage })),
);
const SearchPage = lazy(() =>
  import("./pages/Search").then((m) => ({ default: m.SearchPage })),
);
const SettingsPage = lazy(() =>
  import("./pages/Settings").then((m) => ({ default: m.SettingsPage })),
);
const StatsPage = lazy(() =>
  import("./pages/Stats").then((m) => ({ default: m.StatsPage })),
);
const FriendsPage = lazy(() =>
  import("./pages/Friends").then((m) => ({ default: m.FriendsPage })),
);
const FriendPage = lazy(() =>
  import("./pages/Friends").then((m) => ({ default: m.FriendPage })),
);
const InvitePage = lazy(() =>
  import("./pages/Friends").then((m) => ({ default: m.InvitePage })),
);
const TonightPage = lazy(() =>
  import("./pages/Tonight").then((m) => ({ default: m.TonightPage })),
);
const TvLinkPage = lazy(() =>
  import("./pages/TvLink").then((m) => ({ default: m.TvLinkPage })),
);
const CalendarPage = lazy(() =>
  import("./pages/Calendar").then((m) => ({ default: m.CalendarPage })),
);
const PicksPage = lazy(() =>
  import("./pages/Picks").then((m) => ({ default: m.PicksPage })),
);
const ConnectPage = lazy(() =>
  import("./pages/Connect").then((m) => ({ default: m.ConnectPage })),
);
const TitlePage = lazy(() =>
  import("./pages/Title").then((m) => ({ default: m.TitlePage })),
);

function DelayedScreenFallback() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 180);
    return () => window.clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return (
    <p role="status" className="py-12 text-center text-xs text-dim">
      Завантажую екран…
    </p>
  );
}

function Screen() {
  const { pathname } = useLocation();
  return (
    <Safe on={pathname} fallback={<ScreenFailed />}>
      <Suspense fallback={<DelayedScreenFallback />}>
        <Outlet />
      </Suspense>
    </Safe>
  );
}

export default function App() {
  if (isTv)
    return (
      <Suspense fallback={null}>
        <TvApp />
      </Suspense>
    );
  return (
    <Routes>
      <Route
        element={
          <Layout bare>
            <Screen />
          </Layout>
        }
      >
        <Route path="/login" element={<LoginPage />} />
      </Route>
      {/* The whole catalog opens only after sign-in or registration. */}
      <Route
        element={
          <RequireAccount>
            <Layout>
              <Screen />
            </Layout>
          </RequireAccount>
        }
      >
        <Route path="/" element={<HomePage />} />
        <Route path="/feed/:id" element={<FeedPage />} />
        <Route path="/platforms" element={<PlatformsPage />} />
        <Route path="/platforms/:slug" element={<PlatformPage />} />
        <Route path="/library" element={<LibraryPage />} />
        <Route path="/stats" element={<StatsPage />} />
        <Route path="/tonight" element={<TonightPage />} />
        <Route path="/calendar" element={<CalendarPage />} />
        <Route path="/friends" element={<FriendsPage />} />
        <Route path="/friends/invite/:uid" element={<InvitePage />} />
        <Route path="/friends/:uid" element={<FriendPage />} />
        <Route path="/games" element={<GamesPage />} />
        <Route path="/games/search" element={<GameSearchPage />} />
        <Route path="/games/platforms" element={<GamePlatformsPage />} />
        <Route path="/games/platforms/:id" element={<GamePlatformPage />} />
        <Route path="/games/library" element={<GameLibraryPage />} />
        <Route path="/games/find" element={<GameFindPage />} />
        <Route path="/games/studio/:name" element={<StudioPage />} />
        <Route path="/games/:id" element={<GamePage />} />
        <Route path="/guide" element={<GuidePage />} />
        <Route path="/guide/year/:year" element={<GuideListPage />} />
        <Route path="/guide/:genreId" element={<GuideListPage />} />
        <Route path="/search" element={<SearchPage />} />
        <Route path="/cabinet" element={<Navigate replace to="/settings" />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/tv-link" element={<TvLinkPage />} />
        <Route path="/connect" element={<ConnectPage />} />
        <Route path="/picks/:id" element={<PicksPage />} />
        <Route path="/title/:type/:id" element={<TitlePage />} />
        <Route path="/person/:id" element={<PersonPage />} />
        <Route
          path="*"
          element={<p>Сторінку не знайдено. Обери розділ у меню.</p>}
        />
      </Route>
    </Routes>
  );
}
