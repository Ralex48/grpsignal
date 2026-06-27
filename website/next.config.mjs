import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: "export", // static HTML/CSS/JS — no Node server; deployable to Cloudflare Pages
  outputFileTracingRoot: root,
  images: { unoptimized: true },
  trailingSlash: true, // emit /route/index.html for clean static hosting
};

export default nextConfig;
