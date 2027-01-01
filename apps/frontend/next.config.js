/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Exporting on this computer sends the song and cover to the local server.
  experimental: { proxyClientMaxBodySize: "400mb" },
};

export default nextConfig;
