import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "DocRAG — Chat With Your Documents",
  description: "Upload documents and ask questions in plain language",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased">
        {children}
      </body>
    </html>
  );
}