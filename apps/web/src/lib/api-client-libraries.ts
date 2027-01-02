import {
  API_PATHS,
  type DeleteLibraryResponse,
  type ListLibrariesResponse,
  type MountDemoLibraryResponse,
  type RegisterLibraryRequest,
  type RegisterLibraryResponse,
  type SwitchLibraryResponse,
  type UpdateLibraryRequest,
  type UpdateLibraryResponse,
} from "@cheeses/shared";
import { requestJson } from "./api-client-core";

function libraryByIdPath(id: string): string {
  return API_PATHS.LIBRARY_BY_ID.replace(":id", encodeURIComponent(id));
}

function librarySwitchPath(id: string): string {
  return API_PATHS.LIBRARY_SWITCH.replace(":id", encodeURIComponent(id));
}

/**
 * 多知识库注册表与热切换 API 方法分组：
 * 由 api-client.ts 展开并入 apiClient，调用方统一走 `apiClient.<方法名>`。
 */
export const librariesApiClient = {
  /** GET /api/libraries — 列出所有已登记知识库及当前激活库 ID。 */
  listLibraries(): Promise<ListLibrariesResponse> {
    return requestJson<ListLibrariesResponse>(API_PATHS.LIBRARIES);
  },

  /** POST /api/libraries — 登记新知识库目录（可选立即激活）。 */
  registerLibrary(req: RegisterLibraryRequest): Promise<RegisterLibraryResponse> {
    return requestJson<RegisterLibraryResponse>(API_PATHS.LIBRARIES, {
      method: "POST",
      body: JSON.stringify(req),
    });
  },

  /** POST /api/libraries/:id/switch — 切换当前激活知识库。 */
  switchLibrary(id: string): Promise<SwitchLibraryResponse> {
    return requestJson<SwitchLibraryResponse>(librarySwitchPath(id), {
      method: "POST",
    });
  },

  /** PATCH /api/libraries/:id — 更新已登记知识库显示名。 */
  updateLibrary(id: string, req: UpdateLibraryRequest): Promise<UpdateLibraryResponse> {
    return requestJson<UpdateLibraryResponse>(libraryByIdPath(id), {
      method: "PATCH",
      body: JSON.stringify(req),
    });
  },

  /** DELETE /api/libraries/:id — 从注册表解绑知识库（不删除磁盘文件）。 */
  deleteLibrary(id: string): Promise<DeleteLibraryResponse> {
    return requestJson<DeleteLibraryResponse>(libraryByIdPath(id), {
      method: "DELETE",
    });
  },

  /** POST /api/libraries/demo — 挂载并切换至内置示例笔记知识库。 */
  mountDemoLibrary(): Promise<MountDemoLibraryResponse> {
    return requestJson<MountDemoLibraryResponse>(API_PATHS.LIBRARY_DEMO, {
      method: "POST",
    });
  },
};
