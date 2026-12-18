import type { Metadata } from "next";
import localFont from "next/font/local";
import { getLang } from "@/lib/i18n";
import "./globals.css";

// Self-hosted (src/fonts), so the build never needs to reach a font server.
const inter = localFont({
  src: [{ path: "../fonts/inter-latin.woff2", weight: "100 900" }, { path: "../fonts/inter-latin-ext.woff2", weight: "100 900" }],
  variable: "--font-inter", display: "swap",
});
const serif = localFont({
  src: [{ path: "../fonts/instrument-serif.woff2", style: "normal", weight: "400" }, { path: "../fonts/instrument-serif-italic.woff2", style: "italic", weight: "400" }],
  variable: "--font-serif-display", display: "swap",
});
const hand = localFont({ src: [{ path: "../fonts/caveat-latin.woff2", weight: "400 700" }], variable: "--font-hand-note", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Signalytics", template: "%s · Signalytics" },
  description: "Marketing intelligence by Gildana: every ad platform, your website and your customers in one dashboard.",
  icons: { icon: "/icon.svg" },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const lang = await getLang();
  return (
    <html lang={lang} dir={lang === "ar" ? "rtl" : "ltr"} className={`${inter.variable} ${serif.variable} ${hand.variable}`}>
      <body className="min-h-screen font-sans antialiased">{children}</body>
    </html>
  );
}
