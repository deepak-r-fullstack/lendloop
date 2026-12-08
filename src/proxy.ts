import { clerkMiddleware } from "@clerk/nextjs/server";

// Only the home page is public. Every other page asks the visitor to sign in.
// This is just for a smooth experience: the real data rules live in the
// Convex functions, which check the user on every single call.
export default clerkMiddleware(async (auth, request) => {
  if (request.nextUrl.pathname !== "/") {
    await auth.protect();
  }
});

export const config = {
  matcher: [
    // Skip Next.js internals and static files.
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // Always run for API routes.
    "/(api|trpc)(.*)",
  ],
};
