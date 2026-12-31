import type { Metadata, Viewport } from "next";
import { LocalServerStatus } from "@/components/local-server-status";
import "./globals.css";

export const metadata: Metadata = {
  title: "Parcel",
  description: "Re-center UAV field-plot boundaries on an orthomosaic. Files stay in the browser.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#d5d8dc",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="h-dvh overflow-hidden">
        <LocalServerStatus />
        {children}
      </body>
    </html>
  );
}
