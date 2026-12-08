import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3100",
        changeOrigin: false,
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        // 大体积第三方依赖按组拆 vendor chunk，业务代码不拆（消除 >500 kB 单 chunk 警告）。
        // 末尾兜底 vendor-misc 吸收其余小依赖（clsx、@babel/runtime 等），
        // 避免 Rollup 把共享模块提升进 antd chunk 造成循环 chunk。
        manualChunks(id: string): string | undefined {
          if (!id.includes("node_modules")) {
            return undefined;
          }
          if (/node_modules\/(react|react-dom|scheduler|@tanstack)\//.test(id)) {
            return "vendor-react";
          }
          if (/node_modules\/(motion|motion-dom|motion-utils|framer-motion)\//.test(id)) {
            return "vendor-motion";
          }
          if (
            /node_modules\/antd\/es\/((config-provider|theme|_util|_theme|locale|style|version|button|empty|collapse|tooltip\/UniqueProvider|(date-picker|calendar|time-picker|picker)\/locale|space\/(Compact|context|style)|color-picker\/(color|util|components\/ColorPresets))(\/|\.js|$)|form\/(context|hooks|util|validateMessagesContext)(\/|\.js)|modal\/locale(\/|\.js))/.test(
              id,
            )
          ) {
            return "vendor-antd-core";
          }
          if (/node_modules\/antd\//.test(id)) {
            return "vendor-antd";
          }
          if (/node_modules\/(@ant-design|@rc-component|rc-[a-z-]+|dayjs)\//.test(id)) {
            return "vendor-antd-ui";
          }
          return "vendor-misc";
        },
      },
    },
  },
});
