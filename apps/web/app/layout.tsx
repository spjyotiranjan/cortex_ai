import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CORTEX AI Simulator",
  description: "Phase 1 scaffold for the CORTEX AI simulator dashboard."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
