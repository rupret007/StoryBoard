import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import type { ReactNode } from "react";
import { UndoToastProvider } from "@/components/mobile/UndoToastProvider";
import "./globals.css";

const sans = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-app",
  display: "swap"
});

export const metadata: Metadata = {
  title: "StoryBoard",
  description: "AI-assisted operating system for bands and artists."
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
