import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pine - AI-Powered LaTeX Editor",
  description: "A modern LaTeX editor with AI assistance",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">
        {children}
      </body>
    </html>
  );
}
