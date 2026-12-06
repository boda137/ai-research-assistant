import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import "./globals.css";

export const metadata: Metadata = {
  title: "AI Research Assistant",
  description: "Streaming research answers in concise, deep-dive and comparative modes.",
};

export const viewport: Viewport = {
  themeColor: "#0F172A",
  colorScheme: "dark",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body className="bg-canvas font-sans text-slate-100 antialiased">{children}</body>
    </html>
  );
}
