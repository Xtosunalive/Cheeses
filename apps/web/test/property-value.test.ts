import { formatLocalDate, formatLocalTime, normalizeDisplayDate } from "@/lib/format-time";
import { formatCompactUrl, parsePropertyValue } from "@/lib/property-value";
import { describe, expect, it } from "vitest";

describe("lib/format-time & lib/property-value（实体展示归一化唯一真身）", () => {
  it("normalizes slash, hyphen, Chinese date, and ISO timestamps uniformly", () => {
    expect(normalizeDisplayDate("2026/8/21")).toBe("2026-08-21");
    expect(normalizeDisplayDate("2026-08-21")).toBe("2026-08-21");
    expect(normalizeDisplayDate("2026年8月21日")).toBe("2026-08-21");
    expect(normalizeDisplayDate("2026/08/21 08:08")).toBe("2026-08-21 08:08");
    expect(normalizeDisplayDate("2026-08-21T08:08:00Z")).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(normalizeDisplayDate("2026-13-40")).toBeNull();
    expect(normalizeDisplayDate("普通文本")).toBeNull();

    expect(formatLocalDate("2026-08-21")).toBe("2026-08-21");
    expect(formatLocalDate("2026/8/5")).toBe("2026-08-05");
    expect(formatLocalTime("2026-08-21T08:08:09Z")).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it("recognizes pure URLs, Markdown links, bare domains, and inline URLs consistently", () => {
    expect(formatCompactUrl("https://www.github.com/org/repo/")).toBe("github.com/org/repo");

    expect(parsePropertyValue("https://github.com/org/repo")).toEqual({
      kind: "link",
      url: "https://github.com/org/repo",
      label: "github.com/org/repo",
      raw: "https://github.com/org/repo",
    });

    expect(parsePropertyValue("[镜像仓库](https://mirror.example.com/org/repo)")).toEqual({
      kind: "link",
      url: "https://mirror.example.com/org/repo",
      label: "镜像仓库",
      raw: "[镜像仓库](https://mirror.example.com/org/repo)",
    });

    expect(parsePropertyValue("github.com/org/repo")).toEqual({
      kind: "link",
      url: "https://github.com/org/repo",
      label: "github.com/org/repo",
      raw: "github.com/org/repo",
    });

    // 普通相对路径不能误判为网址
    expect(parsePropertyValue("notes/redis.md")).toEqual({
      kind: "text",
      text: "notes/redis.md",
      isLong: false,
    });

    // 混排说明文字中的 URL 自动拆分为可点链接
    expect(parsePropertyValue("国内镜像：https://mirror.example.com/repo（同步）")).toEqual({
      kind: "rich_text",
      raw: "国内镜像：https://mirror.example.com/repo（同步）",
      segments: [
        { key: "t-0", kind: "text", text: "国内镜像：" },
        {
          key: "l-5",
          kind: "link",
          url: "https://mirror.example.com/repo",
          label: "mirror.example.com/repo",
        },
        { key: "t-36", kind: "text", text: "（同步）" },
      ],
    });
  });

  it("classifies dates, numbers, empty strings, and long text", () => {
    expect(parsePropertyValue("  ")).toEqual({ kind: "empty" });
    expect(parsePropertyValue("2026/12/15")).toEqual({
      kind: "date",
      display: "2026-12-15",
      raw: "2026/12/15",
    });
    expect(parsePropertyValue("42")).toEqual({ kind: "number", display: "42", raw: "42" });
    expect(parsePropertyValue("短文本")).toEqual({ kind: "text", text: "短文本", isLong: false });
    expect(parsePropertyValue("a".repeat(60))).toEqual({
      kind: "text",
      text: "a".repeat(60),
      isLong: true,
    });
  });
});
