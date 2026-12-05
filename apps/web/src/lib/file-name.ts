/**
 * 展示名单源（ADR-077）：目录树与文档列表的文件名统一隐藏 `.md` 后缀。
 * 仅用于展示层——`data-doc-path` 等数据属性、图谱出处行、证据行路径与 API
 * 载荷保留原全名；服务端 `extractDocumentTitle` 的 H1 / 去扩展名回退不受影响。
 */
export function displayFileName(name: string): string {
  return name.replace(/\.md$/i, "");
}
