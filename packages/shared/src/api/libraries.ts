import { z } from "zod";

/** 前端业务写请求附带的发起端预期知识库 ID 请求头（防多标签页跨库误写）。 */
export const CHEESES_LIBRARY_ID_HEADER = "x-cheeses-library-id" as const;
/** 服务端响应回传的当前激活知识库 ID 响应头。 */
export const CHEESES_ACTIVE_LIBRARY_HEADER = "x-cheeses-active-library-id" as const;

const MUTATING_HTTP_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * 判定请求是否属于需要校验当前激活库一致性的单库业务写操作：
 * 排除认证路由与多库清单管理路由本身。
 */
export function isLibraryScopedWriteRequest(method: string | undefined, rawUrl: string): boolean {
  const normalizedMethod = (method ?? "GET").toUpperCase();
  if (!MUTATING_HTTP_METHODS.has(normalizedMethod)) {
    return false;
  }
  const pathname = rawUrl.split("?")[0] ?? rawUrl;
  return (
    pathname.startsWith("/api/") &&
    !pathname.startsWith("/api/auth/") &&
    pathname !== "/api/libraries" &&
    !pathname.startsWith("/api/libraries/")
  );
}

export const LibraryEntrySchema = z.strictObject({
  id: z.string().min(1),
  display_name: z.string().min(1).max(80),
  root_path: z.string().min(1),
  last_opened_at: z.string().nullable(),
  is_demo: z.boolean().optional(),
});
export type LibraryEntry = z.infer<typeof LibraryEntrySchema>;

export const MountDemoLibraryResponseSchema = z.strictObject({
  active_library_id: z.string().min(1),
  library: LibraryEntrySchema,
});
export type MountDemoLibraryResponse = z.infer<typeof MountDemoLibraryResponseSchema>;

export const ListLibrariesResponseSchema = z.strictObject({
  active_library_id: z.string().nullable(),
  libraries: z.array(LibraryEntrySchema),
});
export type ListLibrariesResponse = z.infer<typeof ListLibrariesResponseSchema>;

export const RegisterLibraryRequestSchema = z.strictObject({
  root_path: z.string().trim().min(1, "知识库目录路径不能为空").max(1024),
  display_name: z.string().trim().min(1).max(80).optional(),
  activate: z.boolean().optional(),
});
export type RegisterLibraryRequest = z.infer<typeof RegisterLibraryRequestSchema>;

export const RegisterLibraryResponseSchema = z.strictObject({
  library: LibraryEntrySchema,
  active_library_id: z.string().nullable(),
});
export type RegisterLibraryResponse = z.infer<typeof RegisterLibraryResponseSchema>;

export const SwitchLibraryResponseSchema = z.strictObject({
  active_library_id: z.string().min(1),
  library: LibraryEntrySchema,
});
export type SwitchLibraryResponse = z.infer<typeof SwitchLibraryResponseSchema>;

export const UpdateLibraryRequestSchema = z.strictObject({
  display_name: z.string().trim().min(1, "显示名不能为空").max(80),
});
export type UpdateLibraryRequest = z.infer<typeof UpdateLibraryRequestSchema>;

export const UpdateLibraryResponseSchema = z.strictObject({
  library: LibraryEntrySchema,
});
export type UpdateLibraryResponse = z.infer<typeof UpdateLibraryResponseSchema>;

export const DeleteLibraryResponseSchema = z.strictObject({
  removed_id: z.string().min(1),
  active_library_id: z.string().nullable(),
});
export type DeleteLibraryResponse = z.infer<typeof DeleteLibraryResponseSchema>;
