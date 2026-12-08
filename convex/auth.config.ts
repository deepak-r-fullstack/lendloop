import type { AuthConfig } from "convex/server";

// Tells Convex to trust sign-in tokens issued by our Clerk app.
// CLERK_JWT_ISSUER_DOMAIN is set in the Convex dashboard (or with
// `npx convex env set`), e.g. https://your-app.clerk.accounts.dev
export default {
  providers: [
    {
      domain: process.env.CLERK_JWT_ISSUER_DOMAIN!,
      applicationID: "convex",
    },
  ],
} satisfies AuthConfig;
