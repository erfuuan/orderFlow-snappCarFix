import type { Metadata } from "next";
import localFont from "next/font/local";
import { Suspense, type ReactNode } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { localeInitScript } from "@/i18n/locale";
import { AppProviders } from "@/providers/app-providers";
import { LocaleBoundary } from "@/providers/locale-boundary";
import "./globals.css";

const vazirmatn = localFont({
  src: "../fonts/vazirmatn-arabic.ttf",
  variable: "--font-vazirmatn",
  display: "swap",
});

const inter = localFont({
  src: "../fonts/inter-latin.ttf",
  variable: "--font-inter",
  display: "swap",
});

export const metadata: Metadata = {
  title: "OrderFlow",
  description: "OrderFlow distributed order processing dashboard",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="fa"
      dir="rtl"
      className={`${vazirmatn.variable} ${inter.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: localeInitScript }} />
      </head>
      <body className="min-h-full">
        <AppProviders>
          <Suspense fallback={<div className="p-6 text-sm text-muted-foreground" />}>
            <LocaleBoundary>
              <AppShell>{children}</AppShell>
            </LocaleBoundary>
          </Suspense>
        </AppProviders>
      </body>
    </html>
  );
}
