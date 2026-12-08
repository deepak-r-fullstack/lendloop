import type { NextConfig } from "next";

// The app is client-rendered on top of Convex's live queries, so we don't
// need Cache Components here.
const nextConfig: NextConfig = {
  // Tailwind CSS v4 runs as a Turbopack loader on our CSS files.
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
