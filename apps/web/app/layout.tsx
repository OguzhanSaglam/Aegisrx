import "@fontsource-variable/mona-sans/wdth.css";
import "@fontsource-variable/jetbrains-mono";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = { title: { default: "AEGIS-RX", template: "%s | AEGIS-RX" }, description: "Autonomous research and engineering workbench" };
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#1a1c20" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
