import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CORTEX AI Simulator",
  description: "Simulator dashboard for real CORTEX AI Saga runs, retries, events, and mock platform failures."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
