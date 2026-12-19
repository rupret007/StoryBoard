import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import type { ReactNode } from "react";
import { BRAND_DESCRIPTION, BRAND_NAME, BRAND_TAGLINE } from "@storyboard/shared";
import { UndoToastProvider } from "@/components/mobile/UndoToastProvider";
import "./globals.css";

const sans = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-app",
  display: "swap"
});

export const metadata: Metadata = {
  title: {
    default: BRAND_NAME,
    template: `%s | ${BRAND_NAME}`
  },
  description: BRAND_DESCRIPTION,
  applicationName: BRAND_NAME,
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/brand/bandduder-mark.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "16x16 32x32" }
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }]
  },
  openGraph: {
    title: BRAND_NAME,
    description: `${BRAND_TAGLINE} ${BRAND_DESCRIPTION}`,
    images: [{ url: "/og-bandduder.png", width: 1200, height: 630, alt: `${BRAND_NAME}. ${BRAND_TAGLINE}` }],
    type: "website"
  },
  twitter: {
    card: "summary_large_image",
    title: BRAND_NAME,
    description: `${BRAND_TAGLINE} ${BRAND_DESCRIPTION}`,
    images: ["/og-bandduder.png"]
  }
};

// viewport-fit=cover lets env(safe-area-inset-*) report the device safe areas.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover"
};

export default function RootLayout({
  children
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <html lang="en" className={sans.variable}>
      <body className={`${sans.className} min-h-screen antialiased`}>
        <UndoToastProvider>{children}</UndoToastProvider>
      </body>
    </html>
  );
}
