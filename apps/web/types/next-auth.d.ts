import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface Session {
    user?: DefaultSession["user"] & {
      id: string;
      primaryEmail: string;
    };
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    cortexUserId?: string;
    primaryEmail?: string;
  }
}
