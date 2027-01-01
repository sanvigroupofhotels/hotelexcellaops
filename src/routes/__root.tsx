import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";

import appCss from "../styles.css?url";
import { Toaster } from "@/components/ui/sonner";
import { AuthProvider } from "@/lib/auth";
import { StartupSplash } from "@/components/startup-splash";
import { NewYearGreeting } from "@/components/new-year-greeting";

if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", () => {
    const key = `vite_preload_${window.location.pathname}`;
    if (!window.sessionStorage.getItem(key)) {
      window.sessionStorage.setItem(key, "1");
      window.location.reload();
    }
  });
}

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="font-display text-7xl text-gold">404</h1>
        <h2 className="mt-4 font-display text-xl text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for has checked out.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md gold-gradient px-5 py-2.5 text-sm font-medium text-charcoal transition hover:opacity-90"
          >
            Return to dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  const message = error instanceof Error ? error.message : "An unexpected error occurred.";
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="font-display text-xl text-foreground">Something didn't load</h1>
        <p className="mt-2 text-sm text-muted-foreground">{message}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md gold-gradient px-4 py-2 text-sm font-medium text-charcoal hover:opacity-90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-border bg-card px-4 py-2 text-sm font-medium text-foreground hover:border-gold/40"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Hotel Excella Operations" },
      { name: "description", content: "Front-desk, reservations and operations platform for Hotel Excella." },
      { name: "theme-color", content: "#FAF9F6" },
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-status-bar-style", content: "black-translucent" },
      { name: "apple-mobile-web-app-title", content: "Excella Ops" },
      { property: "og:site_name", content: "Hotel Excella Operations" },
      { property: "og:title", content: "Hotel Excella Operations" },
      { name: "twitter:title", content: "Hotel Excella Operations" },
      { property: "og:description", content: "Front-desk, reservations and operations platform for Hotel Excella." },
      { name: "twitter:description", content: "Front-desk, reservations and operations platform for Hotel Excella." },
      { name: "twitter:card", content: "summary_large_image" },
      { property: "og:type", content: "website" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "icon", type: "image/svg+xml", href: "/favicon-excella.svg" },
      { rel: "icon", type: "image/png", sizes: "192x192", href: "/icon-192.png" },
      { rel: "icon", type: "image/png", sizes: "512x512", href: "/icon-512.png" },
      { rel: "apple-touch-icon", sizes: "192x192", href: "/icon-192.png" },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@400;500;600;700&family=Fraunces:wght@500;600;700&family=Inter:wght@300;400;500;600;700&display=swap",
        media: "print",
      },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: React.ReactNode }) {
  const themeBootstrap = `
    (function(){
      try {
        var t = localStorage.getItem('excella-theme');
        if (t !== 'light' && t !== 'dark') t = 'light';
        document.documentElement.classList.remove('light','dark');
        document.documentElement.classList.add(t);
        document.documentElement.setAttribute('data-theme', t);
        var themeColor = document.querySelector('meta[name="theme-color"]');
        if (themeColor) themeColor.setAttribute('content', t === 'dark' ? '#0B0B0F' : '#FAF9F6');
      } catch(e) {
        document.documentElement.classList.add('light');
      }
    })();
  `;
  const portalGuard = `
    (function(){
      try {
        try {
          var fl = document.querySelector('link[href*="fonts.googleapis.com/css2"]');
          if (fl && fl.media === 'print') {
            if (fl.sheet) fl.media = 'all';
            else fl.addEventListener('load', function(){ fl.media = 'all'; });
          }
        } catch(e) {}
        if (location.pathname.indexOf('/portal') === 0) {
          var m = document.querySelector('link[rel="manifest"]');
          if (m && m.parentNode) m.parentNode.removeChild(m);
          if ('serviceWorker' in navigator) {
            navigator.serviceWorker.getRegistrations().then(function(rs){
              rs.forEach(function(r){ r.unregister(); });
            }).catch(function(){});
          }
        }
      } catch(e) {}
    })();
  `;
  const publicAnalyticsBootstrap = `
    (function(){
      try {
        var p = location.pathname || '';
        var isPublicEngine = p === '/booknow' || p.indexOf('/booking-engine') === 0 || p === '/whatsapp-booking';
        if (!isPublicEngine) return;
        var raw = localStorage.getItem('heos_attr_v1');
        var attr = raw ? JSON.parse(raw) : null;
        if (!attr || attr.consent_analytics !== true) {
          window['ga-disable-G-D4JVDMJVBH'] = true;
          return;
        }
        window['ga-disable-G-D4JVDMJVBH'] = false;
        window.__heosGaLoaded = true;
        window.dataLayer = window.dataLayer || [];
        window.gtag = window.gtag || function(){ window.dataLayer.push(arguments); };
        window.gtag('consent', 'default', {
          analytics_storage: 'granted',
          ad_storage: 'denied',
          ad_user_data: 'denied',
          ad_personalization: 'denied'
        });
        window.gtag('js', new Date());
        window.gtag('config', 'G-D4JVDMJVBH');
        if (!document.querySelector('script[src*="googletagmanager.com/gtag/js?id=G-D4JVDMJVBH"]')) {
          var s = document.createElement('script');
          s.async = true;
          s.src = 'https://www.googletagmanager.com/gtag/js?id=G-D4JVDMJVBH';
          document.head.appendChild(s);
        }
      } catch(e) {}
    })();
  `;
  return (
    <html lang="en" className="light" suppressHydrationWarning>
      <head>
        <HeadContent />
        <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
        <script dangerouslySetInnerHTML={{ __html: portalGuard }} />
        <script dangerouslySetInnerHTML={{ __html: publicAnalyticsBootstrap }} />
      </head>
      <body className="bg-background text-foreground">
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();


  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <StartupSplash />
        <NewYearGreeting />
        <Outlet />
        <Toaster position="top-right" />
      </AuthProvider>
    </QueryClientProvider>
  );
}
