// Server-only: derives a short, display-safe description of the configured
// database from DATABASE_URL. Never expose the connection string to the client.
export type DbInfo = {
  type: string;
  name: string;
  label: string;
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export function getDbInfo(): DbInfo {
  const url = process.env.DATABASE_URL;
  if (!url) return { type: "Unknown", name: "unknown", label: "Unknown database" };

  try {
    const parsed = new URL(url);
    const name = decodeURIComponent(parsed.pathname.replace(/^\//, "")) || "postgres";
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const isNeon = host.includes("neon.tech") || host.includes("neondb");
    const isLocal = LOCAL_HOSTS.has(host) || host.endsWith(".local");

    // Neon stays as the familiar short label; local/other servers show both
    // the database name and the server type so the UI reflects the target.
    const type = isNeon ? "Neon" : isLocal ? "Local PostgreSQL" : "PostgreSQL";
    const label = isNeon ? "Neon" : `${name} (${type})`;
    return { type, name, label };
  } catch {
    return { type: "Unknown", name: "unknown", label: "Unknown database" };
  }
}
