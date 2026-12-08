import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import AppHeader from "@/components/AppHeader";
import ConvexClientProvider from "@/components/ConvexClientProvider";
import "./globals.css";

export const metadata: Metadata = {
  title: "LendLoop – Borrow what you need. Lend what you don't.",
  description: "A neighbourhood tool-lending board.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col bg-stone-50 text-stone-900">
        <ClerkProvider>
          <ConvexClientProvider>
            <AppHeader />
            <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8">{children}</main>
          </ConvexClientProvider>
        </ClerkProvider>
      </body>
    </html>
  );
}
