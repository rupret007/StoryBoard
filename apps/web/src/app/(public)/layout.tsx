import type { ReactNode } from "react";

export default function PublicLayout({ children }: Readonly<{ children: ReactNode }>) {
  const cfToken = process.env.NEXT_PUBLIC_CF_BEACON_TOKEN;
  return (
    <>
      {children}
      {cfToken ? (
        <script
          defer
          src="https://static.cloudflareinsights.com/beacon.min.js"
          data-cf-beacon={JSON.stringify({ token: cfToken })}
        />
      ) : null}
    </>
  );
}
