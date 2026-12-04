import type { Metadata, Viewport } from "next";
import PwaRegister from "@/components/PwaRegister";
import "./globals.css";

// Title copied from the original Shop360 HTML <title>.
export const metadata: Metadata = {
  title: "Shop360 — Business Management",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, statusBarStyle: "default", title: "Shop360" },
  other: { "apple-mobile-web-app-capable": "yes", "mobile-web-app-capable": "yes" },
  icons: {
    icon: [
      { url: "/icons/icon.svg", type: "image/svg+xml" },
      { url: "/icons/icon-16.png", sizes: "16x16", type: "image/png" },
      { url: "/icons/icon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-48.png", sizes: "48x48", type: "image/png" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#1F01B9",
};

// Same root attributes as the original HTML: <html data-app-version> and <body data-version data-stage>.
// suppressHydrationWarning: the app's scripts update attributes on these nodes after load.
export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" data-app-version="68" suppressHydrationWarning>
      <body data-version="V89" data-stage="3.1" suppressHydrationWarning>
        {children}
        <PwaRegister />
      </body>
    </html>
  );
}
